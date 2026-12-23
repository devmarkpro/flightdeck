// A small JSON Schema checker, enough for Flightdeck's own schemas: type,
// enum, const, required, properties, additionalProperties, items, minItems,
// minLength, minimum, maximum, pattern, oneOf and $ref (to a definition in the
// same file or to a sibling file). Standard library only, so tests and the
// CLI need no install step.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = new Map();

export function loadSchema(name) {
  if (!files.has(name)) files.set(name, JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
  return files.get(name);
}

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const matches = (v, t) => t === typeOf(v) || (t === "number" && typeof v === "number");

function resolve(ref, file) {
  const [target, pointer = ""] = ref.split("#");
  const name = target || file;
  let node = loadSchema(name);
  for (const part of pointer.split("/").filter(Boolean)) node = node?.[part];
  if (!node) throw new Error(`Unresolved $ref ${ref} in ${file}`);
  return { node, file: name };
}

function check(value, schema, file, at, errors) {
  if (schema.$ref) {
    const { node, file: f } = resolve(schema.$ref, file);
    return check(value, node, f, at, errors);
  }
  if (schema.oneOf) {
    const passing = schema.oneOf.filter((s) => {
      const e = [];
      check(value, s, file, at, e);
      return e.length === 0;
    });
    if (passing.length !== 1) errors.push(`${at}: matches ${passing.length} of oneOf`);
    return;
  }
  if ("const" in schema && value !== schema.const) errors.push(`${at}: expected ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matches(value, t))) {
      errors.push(`${at}: expected ${types.join(" or ")}, got ${typeOf(value)}`);
      return;
    }
  }
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${at}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
  }
  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) errors.push(`${at}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.items) value.forEach((v, i) => check(v, schema.items, file, `${at}[${i}]`, errors));
  }
  if (typeOf(value) === "object") {
    for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${at}: missing ${key}`);
    const props = schema.properties ?? {};
    for (const [key, v] of Object.entries(value)) {
      if (props[key]) check(v, props[key], file, `${at}.${key}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${at}: unexpected ${key}`);
      else if (typeof schema.additionalProperties === "object") check(v, schema.additionalProperties, file, `${at}.${key}`, errors);
    }
  }
}

// Returns the list of problems; empty means valid.
export function validate(value, name) {
  const errors = [];
  check(value, loadSchema(name), name, "$", errors);
  return errors;
}
