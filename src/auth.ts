import type { MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { sign as jwtSign, verify as jwtVerify } from 'hono/jwt';
import { Uuid25 } from 'uuid25';
import { uuidv7obj } from 'uuidv7';

import { HTTPError } from './error';
import type { Context } from './hono';
import { queryBool } from './kv_query';

const JWT_ALG = 'HS256' as const;

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&') // 转义特殊字符
    .replace(/\*\*/g, '::DOUBLE_STAR::') // 先替换 **
    .replace(/\*/g, '[^/]*') // * 匹配单级
    .replace(/::DOUBLE_STAR::/g, '.*'); // ** 匹配多级

  return new RegExp(`^${escaped}$`);
}

async function checkRequest(c: Context) {
  const { masterKey, userToken, isAdmin, authorization, compiledAuthorization } = await getAuthInfo(c);

  if (!authorization) {
    throw userToken ? invalidAuthKeyError : noAuthKeyError;
  }

  const permissionDenied = (): never => {
    throw userToken || authorization ? permissionDeniedError : noAuthKeyError;
  };

  const assertAdmin = () => {
    if (isAdmin) return;

    permissionDenied();
  };

  const compiledRegex = {
    r: compiledAuthorization.r.map(globToRegExp),
    rw: compiledAuthorization.rw.map(globToRegExp)
  };
  const checkPath = (namespace: string, jsonpath: string, action: 'r' | 'rw') => {
    if (!authorization) return false;
    if (authorization === 'admin') return true;

    const fullPath = `${namespace}/${jsonpath}`;

    return compiledRegex[action].some((regex) => regex.test(fullPath));
  };
  const assertPath = (namespace: string, jsonpath: string, action: 'r' | 'rw') => {
    if (checkPath(namespace, jsonpath, action)) return;

    permissionDenied();
  };

  c.set('auth', {
    masterKey,
    userToken,
    isAdmin,
    authorization,
    assertAdmin,
    checkPath,
    assertPath
  });
}

type AuthorizationPairs = Record<string, 'r' | 'rw'>;
type Authorization = null | 'admin' | AuthorizationPairs;
type CompiledAuthorization = { r: string[]; rw: string[] };

async function getAuthInfo(c: Context) {
  const masterKey = c.env.APIKEY || '';
  const userToken = getUserToken(c);

  const defaultAuthorization = getDefaultAuthorization(c);
  let authorization: Authorization = !masterKey || masterKey == userToken ? 'admin' : defaultAuthorization;

  const compiledAuthorization: CompiledAuthorization = { r: [], rw: [] };
  if (authorization !== 'admin') {
    if (userToken) {
      // jwt
      const userAuthorization = (await tryJWTVerify(userToken, masterKey)) as Record<string, 'r' | 'rw'>;
      if (userAuthorization) {
        authorization = mergeAuthorization(authorization, userAuthorization);
      } else {
        // invalid token
        authorization = null;
      }
    }

    // compile
    if (authorization) {
      for (const key in authorization) {
        const action = authorization[key];

        const keys = [];
        if (key.indexOf('/') === -1) {
          // is namespace
          keys.push(key + '/');
          keys.push(key + '/*');
        } else {
          // is namespace + jsonpath
          keys.push(key);
          if (!key.endsWith('*')) {
            keys.push(key + '.*');
          }
        }

        switch (action) {
          case 'r':
            compiledAuthorization.r.push(...keys);
            break;
          case 'rw':
            compiledAuthorization.r.push(...keys);
            compiledAuthorization.rw.push(...keys);
        }
      }
    }
  }

  const isAdmin = authorization === 'admin';

  return { masterKey, userToken, isAdmin, authorization, compiledAuthorization };
}

function getDefaultAuthorization(c: Context) {
  const authorization = c.env.DEFAULT_AUTHORIZATION || '';
  if (!authorization) return null;

  const result: AuthorizationPairs = {};
  new URLSearchParams(authorization).forEach((action, key) => {
    switch (action) {
      case '':
      case 'r':
        result[key] = 'r';
        break;
      case 'rw':
        result[key] = 'rw';
        break;
    }
  });

  return result;
}

function mergeAuthorization(a: AuthorizationPairs | null, b: AuthorizationPairs): AuthorizationPairs {
  const result: AuthorizationPairs = Object.assign({}, a || {});

  function merge(a: string | undefined, b: string | undefined) {
    if (a === 'rw' || b === 'rw') return 'rw';
    return 'r';
  }

  for (const key in b) {
    result[key] = merge(result[key], b[key]);
  }

  return result;
}

function getUserToken(c: Context) {
  const req = c.req;

  // check url
  {
    const key = req.query('key');
    if (key) {
      return normalizeToken(key);
    }
  }

  // check header
  {
    const authorization = req.header('Authorization');
    if (authorization) {
      const token = extractBearerToken(authorization);
      if (token) return token;
    }
  }

  // check cookies
  {
    const key = getCookie(c, 'key');
    if (key) {
      return normalizeToken(key);
    }
  }

  return '';
}

async function tryJWTVerify(userToken: string, masterKey: string): Promise<Record<string, unknown> | null> {
  try {
    const data = await jwtVerify(userToken, masterKey, JWT_ALG);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

    if (!('jti' in data)) {
      return null; // reject old token (no id)
    }

    if (!('a' in data) || !data.a || typeof data.a !== 'object' || Array.isArray(data.a)) return null;

    return data.a as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log('[auth] jwt verify failed:', message);
    return null;
  }
}

function extractBearerToken(authorization: string): string {
  const trimmed = authorization.trim();
  const match = /^Bearer\s+(.+)$/i.exec(trimmed);
  if (!match) return '';
  return normalizeToken(match[1]);
}

function normalizeToken(token: string): string {
  let t = token.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    t = t.slice(1, -1).trim();
  }
  return t.replace(/[\r\n]/g, '');
}

const noAuthKeyError = new HTTPError('unauthorized', 'Authorization Key is Missing', 401);
const invalidAuthKeyError = new HTTPError('unauthorized', 'Authorization Key is Invalid', 401);
const permissionDeniedError = new HTTPError('forbidden', 'Permission Denied', 403);

export const middleware: MiddlewareHandler = async (c, next) => {
  await checkRequest(c);

  await next();
};

export async function handleCreateTokenRequest(c: Context) {
  c.var.auth.assertAdmin();

  const jti = newId();

  const iat = Math.round(Date.now() / 1000);

  let exp: number | undefined;
  if (c.req.query('ttl')) {
    const ttl = parseInt(c.req.query('ttl') || '');
    if (ttl >= 0) {
      exp = iat + ttl;
    } else {
      exp = undefined;
    }
  } else {
    exp = iat + 15 * 60; // 15 minutes
  }

  const svc = c.req.query('svc');

  const a: Authorization = {};
  (c.req.queries('r') || []).forEach((key: string) => {
    a[key] = 'r';
  });
  (c.req.queries('rw') || []).forEach((key: string) => {
    a[key] = 'rw';
  });

  if (Object.keys(a).length === 0) {
    a['test'] = 'r';
  }

  const payload = {
    jti,
    iat,
    exp,
    svc,
    a
  };

  const token = await jwtSign(payload, c.env.APIKEY || '', JWT_ALG);

  const raw = queryBool(c, 'raw');

  if (raw) {
    return c.text(token);
  } else {
    return c.json({
      id: jti,
      service: svc || null,
      createdAt: new Date(iat * 1000),
      expiresAt: exp ? new Date(exp * 1000) : null,
      authorization: a,
      token
    });
  }
}

function newId() {
  return Uuid25.fromBytes(uuidv7obj().bytes).value;
}

export async function handleSignInRequest(c: Context) {
  const token = c.var.auth.userToken;

  setCookie(c, 'key', token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    maxAge: 180 * 24 * 60 * 60, // 180 days
    path: '/'
  });

  return c.redirect('/', 302);
}
