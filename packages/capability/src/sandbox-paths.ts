export const guestPaths = String.raw`
const inputPrototype = Object.getPrototypeOf;
const inputDescriptor = Object.getOwnPropertyDescriptor;
const inputKeys = Reflect.ownKeys;
const inputArray = Array.isArray;
const inputIsFinite = Number.isFinite;
const objectPrototype = Object.prototype;
const arrayPrototype = Array.prototype;
const encodeCall = (input) => {
  const invalid = () => { throw new ContextError("Tool input must be JSON"); };
  let remaining = 65536;
  const visit = (value, depth) => {
    if (--remaining < 0) throw new ContextError("Tool input is too large");
    if (typeof value === "string") {
      remaining -= value.length;
      if (remaining < 0) throw new ContextError("Tool input is too large");
      return;
    }
    if (value === null || typeof value === "boolean" || inputIsFinite(value)) return;
    if (typeof value !== "object" || depth >= 64 || "toJSON" in value) invalid();
    const array = inputArray(value);
    const prototype = inputPrototype(value);
    if (array ? prototype !== arrayPrototype : prototype !== objectPrototype && prototype !== null) invalid();
    const keys = inputKeys(value);
    if (array && keys.length !== value.length + 1) invalid();
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      if (array && key === "length") continue;
      if (typeof key !== "string" || key === "__proto__" || key === "constructor" || key === "prototype") invalid();
      const field = inputDescriptor(value, key);
      if (!field?.enumerable || !("value" in field)) invalid();
      visit(field.value, depth + 1);
    }
  };
  visit(input, 0);
  return stringify(input);
};
const bindPaths = (names, tools) => {
  const paths = create(null);
  const branch = (prefix) => new ContextProxy(create(null), {
    __proto__: null,
    get: (target, key) => {
      if (typeof key !== "string" || key === "then") return undefined;
      return target[key] ?? tools[prefix + "." + key];
    }
  });
  for (const name of names) {
    const parts = name.split(".");
    if (parts.length < 2 || includes(names, parts[0])) continue;
    let parent = paths;
    let path = "";
    for (const part of parts) {
      path = path === "" ? part : path + "." + part;
      if (!Object.hasOwn(parent, part)) {
        const value = includes(names, path) ? tools[path] : branch(path);
        Object.defineProperty(parent, part, { __proto__: null, enumerable: true, value });
      }
      parent = parent[part];
    }
  }
  return paths;
};
`;
