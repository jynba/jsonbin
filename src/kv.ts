import jsonMergePatch from 'json-merge-patch';

import * as D from './data';
import { HTTP400, HTTP404, HTTP405, HTTPError } from './error';
import type { Context } from './hono';
import { applyQueryOn, queryBool, queryInt } from './kv_query';

async function handleKVRequest(c: Context, namespace: string, jsonpath: Array<string>): Promise<any> {
  const store = async () => {
    const data = await c.env.JSONBIN.get(namespace);
    if (!data) {
      return undefined;
    }
    return JSON.parse(data) as JsonValue;
  };

  const getBody = async () => {
    const contentType = c.req.header('Content-Type');

    if (contentType && contentType.includes('text/plain')) {
      return await c.req.text();
    }

    return (await c.req.json()) as JsonValue;
  };

  switch (c.req.method) {
    case 'GET':
      c.var.auth.assertPath(namespace, jsonpath.join('.'), 'r');
      return handleKVGet(c, await store(), jsonpath);
    case 'POST':
      c.var.auth.assertPath(namespace, jsonpath.join('.'), 'rw');
      return handleKVPost(c, await store(), namespace, jsonpath, await getBody());
    case 'PATCH':
      c.var.auth.assertPath(namespace, jsonpath.join('.'), 'rw');
      return handleKVPatch(c, await store(), namespace, jsonpath, await getBody());
    default:
      throw HTTP405;
  }
}

async function handleKVGet(c: Context, data: JsonValue | undefined, jsonpath: Array<string>): Promise<any> {
  let value = D.get(data, jsonpath);
  if (value === undefined) {
    throw HTTP404;
  }

  let v: any = applyQueryOn(value, rawQuery(c));
  if (typeof value === 'string') {
    v = {
      [RawBody]: value,
      [ContentType]: 'text/plain; charset=utf-8'
    };
  }

  return v;
}

async function handleKVPost(
  c: Context,
  data: JsonValue | undefined,
  namespace: string,
  jsonpath: Array<string>,
  value: any
) {
  return withUpdate(c, namespace, jsonpath, () => D.set(data, jsonpath, value));
}

async function handleKVPatch(
  c: Context,
  data: JsonValue | undefined,
  namespace: string,
  jsonpath: Array<string>,
  patch: JsonValue
) {
  const append = queryBool(c, 'append');
  const create = queryBool(c, 'create');

  let value = D.get(data, jsonpath);
  if (value === undefined) {
    if (create) {
      value = append ? [] : {};
    } else {
      throw HTTP404;
    }
  }

  if (Array.isArray(value)) {
    if (!append) {
      throw new HTTPError(
        'bad-request',
        'Patch Request body cannot be applied to an array without append query parameter',
        400,
        'Bad Request'
      );
    }
  } else {
    if (append) {
      throw new HTTPError(
        'bad-request',
        'Patch Request body cannot be applied to an object with append query parameter',
        400,
        'Bad Request'
      );
    }
  }

  if (typeof value !== 'object') {
    throw new HTTPError('bad-request', 'Patch Request body cannot be applied to a primitive value', 400, 'Bad Request');
  }

  if (typeof patch !== 'object') {
    throw new HTTPError('bad-request', 'Patch Request body must be a JSON object', 400, 'Bad Request');
  }

  return withUpdate(c, namespace, jsonpath, () => {
    let patchedValue = value;

    if (append) {
      let arr = patchedValue as JsonArray;
      arr.push(patch);

      const max = queryInt(c, 'max');
      if (max && arr.length > max) {
        arr = arr.slice(arr.length - max);
      }

      patchedValue = arr;
    } else {
      jsonMergePatch.apply(patchedValue, patch);
    }

    return D.set(data, jsonpath, patchedValue!);
  });
}

async function withUpdate(
  c: Context,
  namespace: string,
  jsonpath: Array<string>,
  getValue: () => JsonValue
): Promise<unknown> {
  const newValue = getValue();

  await c.env.JSONBIN.put(namespace, JSON.stringify(newValue));

  return D.get(newValue, jsonpath);
}

export async function handle(c: Context): Promise<Response> {
  const responseBody = await handleRequest(c);
  let rawResponseBody;
  let statusCode = 200;
  let contentType = 'application/json; charset=utf-8';
  if (typeof responseBody === 'object' && (Body in responseBody || RawBody in responseBody)) {
    if (StatusCode in responseBody) {
      statusCode = responseBody[StatusCode] as number;
    }
    if (ContentType in responseBody) {
      contentType = responseBody[ContentType] as string;
    }

    if (RawBody in responseBody) {
      rawResponseBody = responseBody[RawBody];
    } else {
      rawResponseBody = JSON.stringify(responseBody[Body]);
    }
  } else {
    rawResponseBody = JSON.stringify(responseBody);
  }

  return new Response(rawResponseBody, {
    status: statusCode,
    headers: {
      'Content-Type': contentType
    }
  });
}

function handleRequest(c: Context) {
  const url = new URL(c.req.url);
  const pathParts = url.pathname.split('/').filter((part) => part !== '');
  if (pathParts.length === 0) {
    throw HTTP400;
  }
  if (pathParts[0] === '_') {
    throw HTTP404;
  }

  const namespace = pathParts[0];
  const jsonpath = pathParts.slice(1).filter(Boolean);

  return handleKVRequest(c, namespace, jsonpath);
}

// utils
function rawQuery(c: Context) {
  const url = new URL(c.req.url);
  return url.searchParams;
}

// Symbols
export const Body = Symbol();
export const RawBody = Symbol();
export const StatusCode = Symbol();
export const ContentType = Symbol();
