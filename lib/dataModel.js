// The data a generated app stores, as described by the AI. Everything is checked against fixed lists,
// because lib/backendSql.js turns it into SQL that runs in the user's own database.

export const FIELD_TYPES = ["text", "number", "integer", "boolean", "date", "datetime", "reference"];
// private: only the person who added a row can see it. public_read: everyone can.
// In both cases only that person can change or delete it.
export const ACCESS_LEVELS = ["private", "public_read"];

const MAX_TABLES = 12;
const MAX_FIELDS = 30;
// Short enough for the names of indexes and rules built from two of them (Postgres allows 63).
const NAME = /^[a-z][a-z0-9_]{0,27}$/;
// Every table gets these, so a model that lists them is not wrong.
const AUTOMATIC_FIELDS = ["id", "user_id", "created_at"];

const show = (value) => JSON.stringify(value)?.slice(0, 60) ?? "nothing";

function readName(value, what) {
  if (typeof value === "string" && NAME.test(value)) return value;
  throw new Error(`${show(value)} is not a valid ${what} name. Use up to 28 lowercase letters, digits and underscores.`);
}

function readList(value, what, max) {
  if (!Array.isArray(value) || !value.length) throw new Error(`${what} must be a list with at least one entry.`);
  if (value.length > max) throw new Error(`${what} has ${value.length} entries; at most ${max} are allowed.`);
  return value;
}

function assertUnique(items, what) {
  const names = items.map((item) => item.name);
  const double = names.find((name, index) => names.indexOf(name) !== index);
  if (double) throw new Error(`${what} "${double}" is listed twice.`);
}

function readField(field, table) {
  const name = readName(field?.name, "field");
  const where = `Field "${name}" of "${table}"`;
  if (!FIELD_TYPES.includes(field.type)) {
    throw new Error(`${where} has the type ${show(field.type)}. Use one of: ${FIELD_TYPES.join(", ")}.`);
  }
  if (field.required !== undefined && typeof field.required !== "boolean") {
    throw new Error(`${where}: "required" must be true or false.`);
  }
  const result = { name, type: field.type, required: field.required === true };
  if (field.type === "reference") result.table = readName(field.table, "table");
  return result;
}

function readTable(table) {
  const name = readName(table?.name, "table");
  if (!ACCESS_LEVELS.includes(table.access)) {
    throw new Error(`Table "${name}" has the access ${show(table.access)}. Use one of: ${ACCESS_LEVELS.join(", ")}.`);
  }
  const fields = readList(table.fields, `"fields" of "${name}"`, MAX_FIELDS)
    .filter((field) => !AUTOMATIC_FIELDS.includes(field?.name))
    .map((field) => readField(field, name));
  if (!fields.length) throw new Error(`Table "${name}" needs a field besides ${AUTOMATIC_FIELDS.join(", ")}.`);
  assertUnique(fields, `In "${name}", the field`);
  return { name, access: table.access, fields };
}

function parseModel(data) {
  if (typeof data !== "string") return data;
  try {
    return JSON.parse(data);
  } catch {
    throw new Error("The data model is not valid JSON.");
  }
}

// data: JSON text or an object. Returns { tables: [{ name, access, fields }] } with only known values,
// or throws an error that tells the AI, or a person, what to correct.
export function readDataModel(data) {
  const tables = readList(parseModel(data)?.tables, '"tables"', MAX_TABLES).map(readTable);
  assertUnique(tables, "The table");
  const access = new Map(tables.map((table) => [table.name, table.access]));
  for (const { name, fields, access: ownAccess } of tables) {
    const missing = fields.find((field) => field.type === "reference" && !access.has(field.table));
    if (missing) throw new Error(`"${name}.${missing.name}" refers to the table "${missing.table}", which does not exist.`);
    const hidden = fields.find((field) => ownAccess === "public_read" && access.get(field.table) === "private");
    if (hidden) {
      throw new Error(
        `"${name}" is public_read but refers to the private table "${hidden.table}", which its readers cannot see. ` +
          `Make "${hidden.table}" public_read or "${name}" private.`
      );
    }
  }
  return { tables };
}

function newFields(table, change) {
  if (change.access !== undefined && change.access !== table.access) {
    throw new Error(`The access of the existing table "${table.name}" is ${table.access} and cannot change.`);
  }
  if (change.fields === undefined) return [];
  return readList(change.fields, `"fields" of "${table.name}"`, MAX_FIELDS)
    .filter((field) => {
      const existing = table.fields.find(({ name }) => name === field?.name);
      if (!existing) return true;
      if (existing.type !== field.type || (existing.type === "reference" && existing.table !== field.table)) {
        throw new Error(`"${table.name}.${field.name}" already exists and cannot change its type. Use another name.`);
      }
      return false;
    })
    // Rows that exist already have no value for it.
    .map((field) => ({ ...field, required: false }));
}

// Adds new tables, and new fields of existing tables, to the model of an app that is already in use.
// data: like readDataModel(), but only the additions are needed. Existing parts never change, because
// people's data is stored in them.
export function extendDataModel(model, data) {
  const additions = readList(parseModel(data)?.tables, '"tables"', MAX_TABLES);
  const existing = new Set(model.tables.map((table) => table.name));
  const extended = model.tables.map((table) => {
    const changes = additions.filter((addition) => addition?.name === table.name);
    return { ...table, fields: [...table.fields, ...changes.flatMap((change) => newFields(table, change))] };
  });
  return readDataModel({ tables: [...extended, ...additions.filter((addition) => !existing.has(addition?.name))] });
}

// The names of what an extended model has and the earlier one does not, like ["tags", "notes.due"].
export function listAdditions(before, after) {
  return after.tables.flatMap(({ name, fields }) => {
    const known = before.tables.find((table) => table.name === name);
    if (!known) return [name];
    return fields
      .filter((field) => !known.fields.some((other) => other.name === field.name))
      .map((field) => `${name}.${field.name}`);
  });
}
