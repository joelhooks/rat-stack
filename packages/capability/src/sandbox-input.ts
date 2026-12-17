import { Option, Predicate, Schema } from "effect";

const maxBytes = 65_536;

const encoder = new TextEncoder();

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

type Part = string | { readonly value: unknown; readonly depth: number };

const containerKeys = (item: Exclude<Part, string>) => {
  const { value, depth } = item;

  if (!Predicate.isObject(value) && !Array.isArray(value)) {
    return null;
  }

  const array = Array.isArray(value);
  const proto: unknown = Object.getPrototypeOf(value);

  if (
    depth >= 64 ||
    "toJSON" in value ||
    (array
      ? proto !== Array.prototype
      : proto !== null && proto !== Object.prototype)
  ) {
    return null;
  }

  const keys = Reflect.ownKeys(value);

  if (array && (keys.pop() !== "length" || keys.length !== value.length)) {
    return null;
  }

  return { keys, array, value };
};

const pushChildren = (
  stack: Part[],
  item: Exclude<Part, string>,
  remaining: number
) => {
  const container = containerKeys(item);

  if (container === null) {
    return false;
  }

  const { keys, array, value } = container;
  const { depth } = item;

  if (keys.length * 2 + stack.length > remaining + 1) {
    return false;
  }

  stack.push(array ? "]" : "}");
  let keyBudget = remaining;

  for (let index = keys.length - 1; index >= 0; index -= 1) {
    const key = keys[index];

    if (
      !Predicate.isString(key) ||
      key.length > keyBudget ||
      ["__proto__", "prototype", "constructor"].includes(key) ||
      (array && key !== String(index))
    ) {
      return false;
    }

    const field = Object.getOwnPropertyDescriptor(value, key);

    if (field?.enumerable !== true || !Object.hasOwn(field, "value")) {
      return false;
    }

    stack.push({ value: field.value, depth: depth + 1 });

    if (!array) {
      stack.push(`${JSON.stringify(key)}:`);
      keyBudget -= key.length;
    }

    if (index !== 0) {
      stack.push(",");
    }
  }

  return true;
};

const textOf = (stack: Part[], item: Part, remaining: number) => {
  if (Predicate.isString(item)) {
    return item;
  }

  const { value } = item;

  if (Predicate.isObject(value) || Array.isArray(value)) {
    if (!pushChildren(stack, item, remaining)) {
      return null;
    }

    return Array.isArray(value) ? "[" : "{";
  }

  if (
    value === null ||
    Predicate.isBoolean(value) ||
    (Predicate.isNumber(value) && Number.isFinite(value)) ||
    (Predicate.isString(value) && value.length <= remaining)
  ) {
    return JSON.stringify(value);
  }

  return null;
};

const encode = (input: Schema.Json) => {
  const stack: Part[] = [{ value: input, depth: 0 }];
  const parts: string[] = [];
  let bytes = 0;

  while (stack.length > 0) {
    const item = stack.pop();

    if (item === undefined) {
      return null;
    }

    const text = textOf(stack, item, maxBytes - bytes);

    if (text === null) {
      return null;
    }

    bytes += encoder.encode(text).length;

    if (bytes > maxBytes) {
      return null;
    }

    parts.push(text);
  }

  const serialized = parts.join("");

  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|Bearer [A-Za-z0-9._~-]{16,}/iu.test(
      serialized
    )
  ) {
    return null;
  }

  const value = decode(serialized);

  return Option.isSome(value)
    ? { serialized, bytes, value: value.value }
    : null;
};

export const snapshotInput = (input: Schema.Json) =>
  Option.getOrNull(Option.liftThrowable(encode)(input));
