import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { prettyJSON } from 'hono/pretty-json';

import { middleware as authMiddleware, handleCreateTokenRequest, handleSignInRequest } from './auth';
import { errorToResponse, HTTP404 } from './error';
import type { Env } from './hono';
import { handle as handleKV } from './kv';
import { handle as handleListKeys } from './list';

const app = new Hono<Env>();

app.onError((error, _c) => {
  if (error instanceof HTTPException) {
    return error.getResponse();
  }

  return errorToResponse(error);
});
app.notFound(() => {
  throw HTTP404;
});

app.use('*', cors());
app.use('*', prettyJSON());
app.use('*', authMiddleware);

app.get('/', (c) => c.json({ ok: true, authorization: c.var.auth.authorization }));
app.get('/_', () => {
  throw HTTP404;
});
app.get('/_/signin', handleSignInRequest);
app.get('/_/token', handleCreateTokenRequest);
app.get('/_/list', handleListKeys);
app.get('/_/list/:prefix', handleListKeys);
app.get('/_/*', () => {
  throw HTTP404;
});

app.get('/*', (c) => handleKV(c));
app.post('/*', (c) => handleKV(c));
app.patch('/*', (c) => handleKV(c));
app.delete('/*', (c) => handleKV(c));

export default app;
