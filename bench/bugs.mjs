// Bugs planted one at a time in bench/fixture. Each breaks `route`; after a repair that page
// must show `expect` again, so deleting the broken feature does not count as a fix.
export const bugs = [
  {
    id: "missing-file",
    file: "src/App.jsx",
    find: 'from "./pages/Stats.jsx"',
    replace: 'from "./pages/Statistics.jsx"',
    route: "/stats",
    expect: "Pages read",
  },
  {
    id: "syntax-error",
    file: "src/pages/Library.jsx",
    find: "        ))}\n      </div>",
    replace: "        )}\n      </div>",
    route: "/",
    expect: "Educated",
  },
  {
    id: "duplicate-declaration",
    file: "src/pages/AddBook.jsx",
    find: "  const navigate = useNavigate();",
    replace: "  const navigate = useNavigate();\n  const form = emptyForm;",
    route: "/add",
    expect: "Save book",
  },
  {
    id: "missing-package",
    file: "src/components/StatCard.jsx",
    find: "export default function StatCard",
    replace: 'import pluralize from "pluralize";\n\nexport default function StatCard',
    route: "/stats",
    expect: "Pages read",
  },
  {
    id: "wrong-named-export",
    file: "src/data/books.js",
    find: "export const initialBooks",
    replace: "export const defaultBooks",
    route: "/",
    expect: "Educated",
  },
  {
    id: "missing-import",
    file: "src/pages/Stats.jsx",
    find: 'import StatCard from "../components/StatCard.jsx";\n',
    replace: "",
    route: "/stats",
    expect: "Pages read",
  },
  {
    id: "undefined-list",
    file: "src/data/books.js",
    find: 'finished: false, tags: ["memoir"] }',
    replace: "finished: false }",
    route: "/",
    expect: "Educated",
  },
  {
    id: "wrong-context-key",
    file: "src/pages/Stats.jsx",
    find: "const { books } = useBooks();",
    replace: "const { items: books } = useBooks();",
    route: "/stats",
    expect: "Pages read",
  },
  {
    id: "missing-provider",
    file: "src/main.jsx",
    find: "    <BooksProvider>\n      <App />\n    </BooksProvider>",
    replace: "    <App />",
    route: "/",
    expect: "Educated",
  },
  {
    id: "render-loop",
    file: "src/pages/AddBook.jsx",
    find: "  const navigate = useNavigate();",
    replace: "  const navigate = useNavigate();\n  setForm({ ...form });",
    route: "/add",
    expect: "Save book",
  },
  {
    id: "object-as-child",
    file: "src/pages/Stats.jsx",
    find: "value={finished.length}",
    replace: "value={{ count: finished.length }}",
    route: "/stats",
    expect: "Pages read",
  },
  {
    id: "bad-json",
    file: "src/context/BooksContext.jsx",
    find: "saved ? JSON.parse(saved) : initialBooks",
    replace: 'JSON.parse(saved || "{books: []}")',
    route: "/",
    expect: "Your library",
  },
  {
    id: "blank-page",
    file: "src/context/BooksContext.jsx",
    find: ">{children}</BooksContext.Provider>",
    replace: " />",
    route: "/",
    expect: "Educated",
  },
];

// Returns a copy of the files with one bug planted.
export function plantBug(files, bug) {
  let found = 0;
  const broken = files.map((file) => {
    if (file.path !== bug.file) return file;
    found = file.content.split(bug.find).length - 1;
    return { ...file, content: file.content.replace(bug.find, () => bug.replace) };
  });
  if (found !== 1) throw new Error(`${bug.id}: expected one match in ${bug.file}, found ${found}`);
  return broken;
}
