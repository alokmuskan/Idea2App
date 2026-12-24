// What the AI is told about an app's database. It describes the data and calls src/lib/db.js;
// tables, access rules and that file are written by our own code.
import { DATABASE_FILE } from "./backendClient.js";
import { extendDataModel, FIELD_TYPES, listAdditions, readDataModel } from "./dataModel.js";

function describeTables({ tables }) {
  return tables
    .map(({ name, access, fields }) => {
      const list = fields.map((field) => {
        const type = field.type === "reference" ? `id of a row in ${field.table}` : field.type;
        return `${field.name} (${type}${field.required ? ", required" : ""})`;
      });
      const readers = access === "private" ? "each user sees only their own rows" : "everyone sees all rows, even logged out";
      return `- ${name} [${readers}]: ${list.join(", ")}`;
    })
    .join("\n");
}

// For the planner. dataModel: the tables of an app that exists already, or null for a new one.
// mayExtend: whether the plan may add to them; see EXTENSION_INSTRUCTIONS.
export function plannerDatabaseRules(dataModel, mayExtend = false) {
  const tables = mayExtend
    ? "These are its tables now. Use them where they fit"
    : "These are all its tables; plan no others";
  return (
    "The app has a ready-made database and login with email and password, which are set up automatically. Plan only the pages that use them, " +
    "including one page to sign up and log in. Users can only change rows they added themselves, and nobody can see a private row of someone else, " +
    "not even in a list of requests, orders or messages sent to them. The app only knows the name or email of other people if a table stores it. Leave out features that would need that. " +
    "Never plan server code, database setup, other ways to log in, emails, file uploads, payments, " +
    "admin roles, or rows shared with selected people." +
    (dataModel ? ` ${tables}:\n${describeTables(dataModel)}` : "")
  );
}

const DATA_RULES =
  "names: lowercase letters, digits and underscores, at most 28 characters. As few tables as possible, at most 12.\n" +
  'access: "private" if only the person who added a row may see it, "public_read" if everyone may. When unsure, use "private". ' +
  'A "public_read" table must not refer to a "private" one, because readers could not see that row.\n' +
  `type: one of ${FIELD_TYPES.join(", ")}. A reference also needs "table", the name of another table in the app.\n` +
  "Every table automatically has id, user_id (who added the row) and created_at. Do not list them, and add no table " +
  "for users or passwords.";

export const DATA_INSTRUCTIONS =
  "\n\nAfter the <plan> block, describe everything the app stores as JSON in a <data> block, like this:\n" +
  '<data>{"tables":[{"name":"recipes","access":"public_read","fields":[{"name":"title","type":"text","required":true}]},' +
  '{"name":"favorites","access":"private","fields":[{"name":"recipe","type":"reference","table":"recipes","required":true}]}]}</data>\n' +
  DATA_RULES;

export const EXTENSION_INSTRUCTIONS =
  "\n\nMost requests need no new data. Only if this one has to store something that no existing table or field can hold, " +
  "add a <data> block after the <plan> block with just the additions as JSON, like this:\n" +
  '<data>{"tables":[{"name":"recipes","fields":[{"name":"minutes","type":"integer"}]},' +
  '{"name":"notes","access":"private","fields":[{"name":"body","type":"text","required":true}]}]}</data>\n' +
  "Here recipes exists already and gets a new field, and notes is a new table. Existing tables and fields cannot be " +
  "changed or removed. If something has exactly one value per row of an existing table of the same person, add a field there, not a table.\n" +
  DATA_RULES;

function readDataBlock(text) {
  const json = String(text || "").match(/<data>([\s\S]*?)<\/data>/i)?.[1];
  return json?.replace(/^\s*```(?:json)?|```\s*$/g, "").trim();
}

// Reads the <data> block from the planner's reply. Throws an error that says what is wrong with it.
export function parseDataModel(text) {
  const json = readDataBlock(text);
  if (!json) throw new Error("The plan came without a description of the data.");
  return readDataModel(json);
}

// The same for an app that exists already. Returns the whole model, or null if nothing is new.
export function parseDataExtension(text, dataModel) {
  const json = readDataBlock(text);
  if (!json) return null;
  const extended = extendDataModel(dataModel, json);
  return listAdditions(dataModel, extended).length ? extended : null;
}

// For the model that writes the app.
export function databaseInstructions(dataModel) {
  return `DATABASE:
The app keeps its data in a real database and has login. ${DATABASE_FILE} exists already. Import from it, but never
output it, and do not use any other backend or database client.
  import { db, signUp, logIn, logOut, onUserChange } from "./lib/db.js"; // adjust the relative path
  onUserChange(callback): calls callback(user) at the start and after every login or logout; user is { id, email } or
    null. Returns a function that stops it, so it fits in useEffect. Show a loading state until the first call.
  await signUp(email, password): returns { user, needsConfirmation }. If needsConfirmation is true, tell the person to
    open the link in their email and then log in. Otherwise they are logged in already, so go on to the app.
  await logIn(email, password): returns { user }
  await logOut()
  await db.TABLE.list({ where: { field: value }, orderBy: "field", ascending: true, limit: 20 }): returns an array, newest
    first by default. Every option is optional; without where it returns all rows. where only compares for
    equality. A list matches any of its values: { where: { id: rows.map((row) => row.recipe) } }.
  await db.TABLE.get(id): returns the row or null
  await db.TABLE.add(values), await db.TABLE.update(id, changes): return the saved row
  await db.TABLE.remove(id)
All of them throw an Error with a message that can be shown to the user.
Every id is a text (UUID), also in the URL and in references. Never convert one to a number.
Tables, which are all there are. Each row also has id, user_id and created_at, which are set automatically.
Fields that are not required can be null:
${describeTables(dataModel)}
Rules:
  - Keep the user in one React context. Have a /login page to sign up and log in, and a log out button in the navbar.
  - Pages that show private tables or add rows need a logged-in user; send others to /login.
  - Never keep this data in localStorage, and never show made-up sample rows. Show loading and empty states.
  - Catch errors from every call and show their message.
  - Only offer to edit or delete a row when row.user_id === user.id.
  - datetime values are ISO strings; show them with new Date(value).toLocaleString().`;
}
