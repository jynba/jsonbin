import type { Context as HonoContext } from 'hono';

export type Variables = {
  auth: {
    masterKey: string;
    userToken: string;
    isAdmin: boolean;
    authorization: unknown;
    assertAdmin: () => void;
    checkPath: (namespace: string, jsonpath: string, action: 'r' | 'rw') => boolean;
    assertPath: (namespace: string, jsonpath: string, action: 'r' | 'rw') => void;
  };
};

export type Bindings = {
  APIKEY?: string;
  DEFAULT_AUTHORIZATION?: string;
  JSONBIN: KVNamespace;
};

export type Env = { Bindings: Bindings; Variables: Variables };

export type Context<P extends string = any> = HonoContext<Env, P>;
