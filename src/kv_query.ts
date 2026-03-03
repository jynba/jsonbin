import jp from 'jsonpath';

import { HTTP404, HTTPError } from './error';
import type { Context } from './hono';

export function queryBool(c: Context, name: string): boolean;
export function queryBool(query: URLSearchParams, name: string): boolean;
export function queryBool(cOrQuery: Context | URLSearchParams, name: string): boolean {
  let v: string | null | undefined;
  if ('req' in cOrQuery) {
    // Context
    v = cOrQuery.req.query(name);
  } else {
    // URLSearchParams
    v = cOrQuery.get(name);
  }

  if (v === undefined || v === null || v === 'false' || v === '0') return false;

  return true;
}

export function queryInt(c: Context, name: string): number | undefined {
  const s = c.req.query(name);

  if (!s) {
    return undefined;
  }

  try {
    return parseInt(s);
  } catch (e) {
    return undefined;
  }
}

function applyShapeOn(value: JsonValue, shape: JsonValue): JsonValue {
  if (!shape || typeof shape !== 'object') {
    // primitive shape
    if (typeof shape === 'string') {
      return evalInShape(shape, value);
    }

    return shape;
  }

  if (Array.isArray(shape)) {
    const newValue = [];
    for (const item of shape) {
      newValue.push(applyShapeOn(value, item));
    }
    return newValue;
  }

  const newValue: JsonObject = {};
  for (const k in shape) {
    newValue[k] = applyShapeOn(value, shape[k]);
  }
  return newValue;
}

function evalInShape(expr: string, value: JsonValue): JsonValue {
  if (!expr.startsWith('//')) {
    return expr;
  }

  expr = expr.substring(2);
  const lastSlashIndex = expr.lastIndexOf('/');

  const query = new URLSearchParams(expr.substring(lastSlashIndex + 2));
  expr = expr.substring(0, lastSlashIndex);

  if (expr) {
    value = jp.query(value, expr);
  }

  return applyQueryOn(value, query);
}

export function applyQueryOn(value: JsonValue, query: URLSearchParams): JsonValue {
  const shape = query.get('shape');
  const q = query.get('q');
  const first = queryBool(query, 'first');
  if (q) {
    value = jp.query(value, q, first ? 1 : undefined);
  }
  if (shape) {
    let theShape;
    try {
      theShape = JSON.parse(shape);
    } catch (e) {
      throw new HTTPError('InvalidArguments', 'shape must be json object', 400, 'Bad Request');
    }

    if (typeof theShape !== 'object') {
      throw new HTTPError('InvalidArguments', 'shape must be json object', 400, 'Bad Request');
    }
    if (theShape === null) {
      throw new HTTPError('InvalidArguments', 'shape cannot be null', 400, 'Bad Request');
    }

    value = applyShapeOn(value, theShape);
  }

  if (first) {
    if (!Array.isArray(value)) {
      throw new HTTPError('InvalidArgument', 'non-array value not support first', 400, 'Bad Request');
    }

    if (value.length == 0) {
      throw HTTP404;
    }

    value = value[0];
  }

  if (queryBool(query, 'count')) {
    if (value === null) {
      throw new HTTPError('InvalidArgument', 'value `null` not support count', 400, 'Bad Request');
    }
    if (['number', 'boolean'].includes(typeof value)) {
      throw new HTTPError('InvalidArgument', 'value type `' + typeof value + '` not support count', 400, 'Bad Request');
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
      value = Object.keys(value).length;
    } else {
      // must be array
      value = (value as unknown[]).length;
    }
  }

  return value;
}
