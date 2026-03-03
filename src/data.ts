import _ from 'lodash-es';

export function get(data: JsonValue | undefined, jsonpath: Array<string>) {
  if (jsonpath && jsonpath.length > 0) {
    if (data && typeof data === 'object') {
      return _.get(data, jsonpath) as JsonValue | undefined;
    } else {
      return undefined;
    }
  }

  return data;
}

export function set(data: JsonValue | undefined, jsonpath: Array<string>, newValue: JsonValue): JsonValue {
  if (jsonpath && jsonpath.length > 0) {
    if (data && typeof data === 'object') {
      return _.set(data || {}, jsonpath, newValue);
    } else {
      return _.set({}, jsonpath, newValue);
    }
  }

  return newValue;
}
