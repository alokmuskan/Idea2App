// Loaded into the app's server by the browser tests. Answers instead of Groq, so they need no key.
// The words a test sends decide the answer; see answer() at the end.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const realFetch = globalThis.fetch;
const FIXTURE = join(__dirname, "../../bench/fixture");
const NAVBAR = "src/components/Navbar.jsx";
const EVENT_CHARS = 37;

const file = (path, content) => `<file path="${path}">${content}</file>\n`;
const packageJson = (extra = {}) =>
  JSON.stringify({
    name: "mock-app",
    scripts: { dev: "vite --host" },
    dependencies: { react: "^18.3.1", "react-dom": "^18.3.1", "react-router-dom": "^6.26.0", ...extra },
  });

const BASE_FILES =
  file("package.json", packageJson()) +
  file(
    "vite.config.js",
    'import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\nexport default defineConfig({ plugins: [react()] });'
  ) +
  file(
    "index.html",
    '<!DOCTYPE html><html lang="en"><head></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>'
  ) +
  file("tailwind.config.js", 'export default { content: ["./index.html", "./src/**/*.jsx"], theme: { extend: {} }, plugins: [] };') +
  file("postcss.config.js", "export default { plugins: { tailwindcss: {}, autoprefixer: {} } };") +
  file("src/index.css", "@tailwind base;@tailwind components;@tailwind utilities;") +
  file(
    "src/main.jsx",
    'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\nimport "./index.css";\ncreateRoot(document.getElementById("root")).render(<App />);'
  );

const SIMPLE_APP = file("src/App.jsx", 'export default function App() { return <h1 className="text-3xl">Home</h1>; }');

const DATA_MODEL = {
  tables: [
    {
      name: "notes",
      access: "private",
      fields: [
        { name: "body", type: "text", required: true },
        { name: "due", type: "datetime" },
      ],
    },
    { name: "posts", access: "public_read", fields: [{ name: "title", type: "text", required: true }] },
  ],
};

const DATABASE_APP =
  // The builder has to ignore this one.
  file("src/lib/db.js", 'export const db = "rogue";') +
  file(
    "src/App.jsx",
    `import { useEffect, useState } from "react";
import { db, signUp, logIn, logOut, onUserChange } from "./lib/db.js";

function Login() {
  const [error, setError] = useState("");
  const submit = (action) => (event) => {
    event.preventDefault();
    const form = new FormData(event.target.form);
    action(form.get("email"), form.get("password")).catch((e) => setError(e.message));
  };
  return (
    <form className="grid gap-2 p-4">
      <input name="email" type="email" className="border" />
      <input name="password" type="password" className="border" />
      <button onClick={submit(signUp)}>Sign up</button>
      <button onClick={submit(logIn)}>Log in</button>
      <p>{error}</p>
    </form>
  );
}

function List({ table, field, user }) {
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const showError = (e) => setError(e.message);
  const load = () => table.list().then(setRows, showError);
  useEffect(() => { load(); }, []);
  return (
    <section className="p-4">
      <button onClick={() => table.add({ [field]: field + " of " + user.email }).then(load, showError)}>Add {field}</button>
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            {row[field]} <button onClick={() => table.remove(row.id).then(load, showError)}>Delete {row[field]}</button>
          </li>
        ))}
      </ul>
      <p>{error}</p>
    </section>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined);
  useEffect(() => onUserChange(setUser), []);
  if (user === undefined) return <p>Loading</p>;
  if (!user) return <Login />;
  return (
    <main>
      <h1>Hello {user.email}</h1>
      <button onClick={logOut}>Log out</button>
      <List table={db.notes} field="body" user={user} />
      <List table={db.posts} field="title" user={user} />
    </main>
  );
}`
  );

// "add tags" needs a new table and a new field.
const NEW_DATA = {
  tables: [
    { name: "tags", access: "private", fields: [{ name: "label", type: "text", required: true }] },
    { name: "notes", fields: [{ name: "place", type: "text", required: true }] },
  ],
};
const TAGS_CHANGE = file(
  "src/App.jsx",
  /path="src\/App.jsx">([\s\S]*)<\/file>/
    .exec(DATABASE_APP)[1]
    .replace("    </main>", `      <List table={db.tags} field="label" user={user} />
      <List table={{ ...db.notes, add: (values) => db.notes.add({ body: "x", ...values }) }} field="place" user={user} />
    </main>`)
);

const CHART_CHANGE =
  file("src/Extra.jsx", "export default () => null;") +
  file("package.json", packageJson({ clsx: "^2.1.1" })) +
  file(
    "src/App.jsx",
    'import clsx from "clsx";\nexport default function App() { return <h1 className={clsx("text-3xl")}>Refined with clsx</h1>; }'
  );

const crash = file(
  "src/App.jsx",
  "export default function App() { const missing = undefined; return <h1>{missing.name}</h1>; }"
);
const healed = file("src/App.jsx", "export default function App() { return <h1>App healed</h1>; }");

function plan(prompt) {
  const steps = "<plan>\n1. First mock step\n2. Second mock step\n</plan>\n";
  const data = prompt.includes("<data>") ? `<data>${JSON.stringify(prompt.includes("add tags") ? NEW_DATA : DATA_MODEL)}</data>\n` : "";
  return `${steps}${data}<brand name="Notely" symbol="book" from="#0f766e" to="#0e7490" />`;
}

// "Make the title red" for the element that was clicked. The second file has to be ignored.
function editElement(system, path) {
  const content = system.split(`--- ${path} ---\n`)[1].split("\n\n--- ")[0];
  const changed = content.replace('font-semibold">{book.title}', 'font-semibold text-red-600">Edited {book.title}');
  return file(path, changed) + file("src/App.jsx", 'export default () => "rogue"');
}

// The sample app's navbar as it was before layout.mjs broke it.
const originalNavbar = () => file(NAVBAR, readFileSync(join(FIXTURE, NAVBAR), "utf8").replaceAll("\r\n", "\n"));

function answer(system, prompt) {
  if (system.startsWith("You are a planning")) return plan(prompt);
  if (!system.startsWith("You are an expert")) return "refine";

  const element = /This is about one element, rendered by (\S+)\. /.exec(prompt);
  if (element) return `<project>${editElement(system, element[1])}</project>`;
  if (system.includes("MODE: DEBUG")) {
    return `<fix>${prompt.includes("its layout has the mistakes") ? originalNavbar() : healed}</fix>`;
  }
  if (system.includes("MODE: CREATE")) {
    return `<project>${BASE_FILES}${system.includes("\nDATABASE:") ? DATABASE_APP : SIMPLE_APP}<shell>npm install</shell></project>`;
  }
  if (prompt.includes("break")) return `<project>${crash}</project>`;
  if (prompt.includes("add tags")) return `<project>${TAGS_CHANGE}</project>`;
  if (prompt.includes("rogue database")) {
    return `<project>${file("src/lib/db.js", "rogue")}${file("package.json", packageJson())}</project>`;
  }
  return `<project>${CHART_CHANGE}</project>`;
}

// Suggests one change, which the word "break" is not part of. Refuses anything but two real images.
function reviewDesign(content) {
  const images = content.filter((part) => part.image_url?.url.startsWith("data:image/jpeg;base64,"));
  const suggestions = images.length === 2 ? [{ problem: "The title is plain.", change: "chart: use a better title." }] : [];
  return { choices: [{ message: { content: JSON.stringify({ suggestions }) }, finish_reason: "stop" }] };
}

globalThis.fetch = async (url, options = {}) => {
  if (!String(url?.url || url).startsWith("https://api.groq.com/")) return realFetch(url, options);
  const { messages, stream } = JSON.parse(options.body);
  const lastContent = messages.at(-1).content;
  if (Array.isArray(lastContent)) return Response.json(reviewDesign(lastContent));
  const prompt = lastContent;
  const text = answer(messages[0].content, prompt);
  if (!stream) return Response.json({ choices: [{ message: { content: text }, finish_reason: "stop" }] });

  // "toolong" stops after the first file, as an answer does at the output limit.
  const cutOff = prompt.includes("toolong") && !prompt.includes("was cut off");
  const sent = cutOff ? text.slice(0, text.indexOf("</file>") + 20) : text;
  const events = [];
  for (let i = 0; i < sent.length; i += EVENT_CHARS) {
    events.push({ choices: [{ delta: { content: sent.slice(i, i + EVENT_CHARS) } }] });
  }
  events.push({ choices: [{ delta: {}, finish_reason: cutOff ? "length" : "stop" }] });
  const encoder = new TextEncoder();
  let next = 0;
  const body = new ReadableStream({
    pull(controller) {
      const event = events[next];
      next += 1;
      controller.enqueue(encoder.encode(`data: ${event ? JSON.stringify(event) : "[DONE]"}\n\n`));
      if (!event) controller.close();
    },
  });
  return new Response(body);
};
