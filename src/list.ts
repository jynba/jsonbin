import { HTTPError } from './error';
import type { Context } from './hono';

export async function handle(c: Context<'/_/list' | '/_/list/:prefix'>): Promise<Response> {
  c.var.auth.assertAdmin();

  let prefix: string | null = null;
  {
    const prefixParam = c.req.param('prefix');
    if (prefixParam) {
      if (prefixParam.endsWith('*')) {
        prefix = prefixParam.slice(0, -1);
      } else {
        prefix = prefixParam;
      }
    }
  }

  let limit: number | undefined = 50;
  {
    const limitParam = c.req.query('limit');
    if (limitParam) {
      const l = parseInt(limitParam);
      if (isNaN(l)) {
        throw new HTTPError('Bad Request', 'Bad Request (limit must be a int number)', 400);
      }
      limit = l <= 0 ? undefined : l;
    }
  }

  const cursor = c.req.query('cursor');

  const result = await c.env.JSONBIN.list({
    limit,
    prefix,
    cursor
  });

  let nextCursor: string | null = null;
  if (!result.list_complete) {
    nextCursor = result.cursor;
  }

  const keys = result.keys.map((k) => k.name);

  return c.json({ keys, next: nextCursor });
}
