import { DATABASE_FILE, isDatabaseFile } from "./backendClient.js";
import { createErrorRecovery } from "./errorRecovery.js";
import { loadFiles, saveFiles } from "./fileStore.js";
import { addEntryScript, addMissingPackages } from "./projectRepairs.js";
import { createProjectState } from "./projectState.js";
import { createShellQueue } from "./shellQueue.js";
import {
  getWebContainer,
  initWebContainer as bootWebContainer,
  removeFiles,
  writeFiles as writeFilesToContainer,
} from "./webcontainer.js";

function createEventBus() {
  const listeners = {
    fileWritten: new Set(),
    shellOutput: new Set(),
    error: new Set(),
  };

  function emit(event, ...args) {
    for (const listener of listeners[event]) {
      listener(...args);
    }
  }

  function subscribe(event, callback) {
    listeners[event].add(callback);
    return () => listeners[event].delete(callback);
  }

  return {
    emit,
    onFileWritten: (cb) => subscribe("fileWritten", cb),
    onShellOutput: (cb) => subscribe("shellOutput", cb),
    onError: (cb) => subscribe("error", cb),
  };
}

// One spelling per file: "/src//App.jsx" and "./src/App.jsx" are both "src/App.jsx".
function normalizePath(path) {
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function splitCommand(command) {
  const input = String(command || "").trim();
  if (!input) return [];

  const args = [];
  let current = "";
  let quote = null;
  let escaping = false;

  for (const ch of input) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }

    if (ch === "\\") {
      escaping = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }

    current += ch;
  }

  if (escaping) {
    current += "\\";
  }
  if (current) {
    args.push(current);
  }

  return args;
}

// Remove terminal colors, cursor moves and npm's spinner frames from output.
function cleanTerminalOutput(text) {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .split(/\r?\n|\r/)
    .filter((line) => !/^\s*[|/\\\-\u2800-\u28ff]\s*$/.test(line))
    .join("\n");
}

async function runContainerCommand(command, { onOutput } = {}) {
  const container = await getWebContainer();
  const [cmd, ...args] = splitCommand(command);
  const process = await container.spawn(cmd, args);

  let output = "";
  await process.output.pipeTo(
    new WritableStream({
      write(data) {
        const text = String(data);
        output += text;
        if (typeof onOutput === "function") {
          onOutput(text);
        }
      },
    })
  );

  const exitCode = await process.exit;
  return { command, exitCode, output };
}

async function startContainerCommand(command, { onOutput } = {}) {
  const container = await getWebContainer();
  const [cmd, ...args] = splitCommand(command);
  const process = await container.spawn(cmd, args);

  void process.output.pipeTo(
    new WritableStream({
      write(data) {
        if (typeof onOutput === "function") {
          onOutput(String(data));
        }
      },
    })
  );

  return { command, process };
}

async function runDryCommand(command, { onOutput } = {}) {
  const line = `[dry-run] ${command}`;
  if (typeof onOutput === "function") {
    onOutput(`${line}\n`);
  }
  return { command, exitCode: 0, output: line };
}

async function startDryCommand(command, { onOutput } = {}) {
  const line = `[dry-run-start] ${command}`;
  if (typeof onOutput === "function") {
    onOutput(`${line}\n`);
  }
  return {
    command,
    process: {
      kill() {
        return true;
      },
    },
  };
}

export function createEngine(options = {}) {
  const mode = options.mode || "webcontainer";
  const events = createEventBus();
  const projectState = createProjectState(options.initialState || {});
  let devServerProcess = null;
  let dependenciesInstalled = false;
  let devServerNeedsRestart = false;
  // Goes up when a server is replaced, to tell its last output from that of the new one.
  let devServerRun = 0;
  let installedSignature = null;
  // Latest content of every generated file, keyed by path.
  const projectFiles = new Map();

  function sanitizePackageJson(content) {
    if (!content || typeof content !== "string") return content;
    try {
      const pkg = JSON.parse(content);
      if (!pkg.scripts) pkg.scripts = {};
      if (!pkg.scripts.dev) {
        pkg.scripts.dev = "vite --host";
      } else if (typeof pkg.scripts.dev === "string") {
        pkg.scripts.dev = pkg.scripts.dev
          .replace(/vite--host/g, "vite --host")
          .replace(/\bvite\s+--host(?:\s+--host)+/g, "vite --host");
        if (pkg.scripts.dev.trim() === "vite") {
          pkg.scripts.dev = "vite --host";
        }
      }
      if (!pkg.dependencies) pkg.dependencies = {};
      if (!pkg.devDependencies) pkg.devDependencies = {};

      const ensureDep = (name, version, isDev = false) => {
        const target = isDev ? pkg.devDependencies : pkg.dependencies;
        if (!pkg.dependencies[name] && !pkg.devDependencies[name]) {
          target[name] = version;
        }
      };

      // Critical React dependencies
      ensureDep("react", "^18.3.1");
      ensureDep("react-dom", "^18.3.1");

      // Critical build/styling dependencies - ALWAYS enforce compatible versions
      // Vite 5 requires @vitejs/plugin-react ^4.x
      // Tailwind 4 needs a different PostCSS setup than the one we prompt for.
      const enforced = {
        vite: "^5.4.2",
        "@vitejs/plugin-react": "^4.3.1",
        tailwindcss: "^3.4.10",
        postcss: "^8.4.45",
        autoprefixer: "^10.4.20",
      };
      for (const [name, version] of Object.entries(enforced)) {
        // A second entry in "dependencies" could pull in a conflicting version.
        delete pkg.dependencies[name];
        pkg.devDependencies[name] = version;
      }
      return JSON.stringify(pkg, null, 2);
    } catch {
      return content;
    }
  }
  function sanitizeViteConfig(content) {
    if (!content || typeof content !== "string") return content;
    let next = content;
    next = next.replace(/import\{/g, "import {");
    next = next.replace(/}\s*from/g, "} from");
    next = next.replace(/import([A-Za-z_$][\w$]*)from/g, "import $1 from");
    next = next.replace(/exportdefault/g, "export default");
    next = next.replace(/defaultdefineConfig/g, "default defineConfig");
    next = next.replace(/defineConfig\(/g, "defineConfig(");
    next = next.replace(/from'([^']+)'/g, "from '$1'");
    next = next.replace(/from\"([^\"]+)\"/g, 'from "$1"');
    return next;
  }

  function sanitizeHtml(content) {
    if (!content || typeof content !== "string") return content;
    let next = content;
    // Fix missing spaces in common tags using a more robust regex
    next = next.replace(/<!DOCTYPE\s*html/gi, "<!DOCTYPE html");
    next = next.replace(/<html\s*lang=/gi, "<html lang=");
    next = next.replace(/<meta\s*charset=/gi, "<meta charset=");
    next = next.replace(/<meta\s*name=/gi, "<meta name=");
    next = next.replace(/<meta\s*content=/gi, "<meta content=");
    next = next.replace(/<meta\s*property=/gi, "<meta property=");
    next = next.replace(/<link\s*rel=/gi, "<link rel=");
    next = next.replace(/<link\s*href=/gi, "<link href=");
    next = next.replace(/<script\s*src=/gi, "<script src=");
    next = next.replace(/<script\s*type=/gi, "<script type=");
    next = next.replace(/<img\s*src=/gi, "<img src=");
    next = next.replace(/<img\s*alt=/gi, "<img alt=");
    
    // Fix missing whitespace between attributes (e.g., name="viewport"content="...")
    // This regex looks for an attribute ending in a quote followed by another attribute name
    next = next.replace(/([a-zA-Z0-9_-]+=["'][^"']*?["'])(?=[a-zA-Z0-9_-]+=)/gi, '$1 ');
    
    return next;
  }

  function hasMalformedViteConfig(content) {
    return /importreactfrom|exportdefaultdefineConfig|defaultdefineConfig/i.test(content || "");
  }

  function defaultViteConfig() {
    return (
      "import { defineConfig } from \"vite\";\n" +
      "import react from \"@vitejs/plugin-react\";\n\n" +
      "export default defineConfig({\n" +
      "  plugins: [react()],\n" +
      "});\n"
    );
  }

  async function readPackageJson() {
    if (mode === "dry-run") return null;
    try {
      const container = await getWebContainer();
      const raw = await container.fs.readFile("package.json", "utf-8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  const errorRecovery = createErrorRecovery({
    requestFix: options.requestFix,
    onFixed: options.onFixed,
  });

  function handleOutput(rawText) {
    const text = cleanTerminalOutput(rawText);
    if (!text.trim()) return;
    events.emit("shellOutput", text);
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((line) => errorRecovery.addOutputLine(line));
  }

  const runner = mode === "dry-run" ? runDryCommand : runContainerCommand;
  const starter = mode === "dry-run" ? startDryCommand : startContainerCommand;

  const shellQueue = createShellQueue(runner, {
    onOutput: handleOutput,
  });

  async function initWebContainer() {
    if (mode === "dry-run") {
      return { mode: "dry-run" };
    }

    return bootWebContainer({
      onServerReady: options.onServerReady,
      onPreviewError: options.onPreviewError,
    });
  }

  function sanitizeFile({ path, content }) {
    if (path === "package.json" || path.endsWith("/package.json")) {
      return sanitizePackageJson(content);
    }
    if (path === "vite.config.js" || path.endsWith("/vite.config.js")) {
      const config = sanitizeViteConfig(content);
      return hasMalformedViteConfig(config) ? defaultViteConfig() : config;
    }
    if (path === "index.html" || path.endsWith("/index.html")) {
      return sanitizeHtml(content);
    }
    return content;
  }

  function dependencySignature(pkg) {
    const all = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies });
    return JSON.stringify(all.sort(([a], [b]) => a.localeCompare(b)));
  }

  function recordFile(path, content) {
    projectFiles.set(path, content);
    if (path === "package.json") {
      try {
        // New dependencies need another install before the app can import them.
        if (dependencySignature(JSON.parse(content)) !== installedSignature) {
          dependenciesInstalled = false;
        }
      } catch {
        dependenciesInstalled = false;
      }
    }
    const nextState = projectState.updateFromFile(path, content);
    projectState.saveToLocalStorage();
    events.emit("fileWritten", path, content, nextState);
  }

  function getFiles() {
    return Array.from(projectFiles, ([path, content]) => ({ path, content }));
  }

  function persistFiles() {
    if (saveFiles(getFiles())) return;
    events.emit(
      "error",
      new Error("This project is too large to save in the browser, so a refresh will lose recent changes.")
    );
  }

  // keepDatabaseFile: ignore changes to the database file, which only our own code may write.
  async function writeProjectFiles(files, { keepDatabaseFile }) {
    options.onCodeChange?.();
    // Keep only the last version of each path so parallel writes cannot race.
    const latest = new Map();
    for (const file of files) {
      const path = normalizePath(file.path);
      if (keepDatabaseFile && path === DATABASE_FILE && isDatabaseFile(projectFiles.get(path))) continue;
      latest.set(path, { path, content: sanitizeFile({ path, content: file.content }) });
    }
    const wholeProject = [...new Map([...getFiles().map((file) => [file.path, file]), ...latest]).values()];
    for (const repair of [addMissingPackages(wholeProject), addEntryScript(wholeProject)]) {
      if (repair) latest.set(repair.path, repair);
    }
    const sanitizedFiles = [...latest.values()];

    if (mode === "dry-run") {
      sanitizedFiles.forEach((file) => recordFile(file.path, file.content));
    } else {
      await writeFilesToContainer(sanitizedFiles, { onFileWritten: recordFile });
    }
    persistFiles();
  }

  const writeFiles = (files) => writeProjectFiles(files, { keepDatabaseFile: true });
  // file: from buildDatabaseFile().
  const writeDatabaseFile = (file) => writeProjectFiles([file], { keepDatabaseFile: false });

  // Make the project exactly these files, removing any others.
  async function replaceFiles(files) {
    const kept = new Set(files.map((file) => file.path));
    const extra = [...projectFiles.keys()].filter((path) => !kept.has(path));
    // Forget them first, or their routes and packages would end up in the new project.
    for (const path of extra) projectFiles.delete(path);
    projectState.setState({ name: projectState.getState().name });
    await writeProjectFiles(files, { keepDatabaseFile: false });
    if (mode !== "dry-run") await removeFiles(extra);
  }

  // Rebuild the container from saved files after a refresh. Returns false if none exist.
  async function restoreProject() {
    const saved = loadFiles();
    if (!saved.length) return false;
    projectState.restoreFromLocalStorage();
    await writeFiles(saved);
    const install = await ensureDependencies();
    if (install?.exitCode === 0) await ensureDevServer();
    return true;
  }

  async function runShell(commands) {
    // Start clean so an auto-fix only sees errors from these commands.
    errorRecovery.clear();
    const result = await shellQueue.runMany(commands);
    const firstFailure = result.find((step) => step.exitCode !== 0);

    if (firstFailure) {
      const fix = await errorRecovery.tryAutoFix({
        command: firstFailure.command,
        projectState: projectState.getState(),
        fallbackTrace: cleanTerminalOutput(firstFailure.output || "").slice(-4000),
        // The fix only counts if the failed command now succeeds.
        verify: async () => {
          const retry = await shellQueue.enqueue(firstFailure.command);
          result[result.indexOf(firstFailure)] = retry;
          return retry.exitCode === 0;
        },
      });

      if (!fix.fixed) {
        const reason = fix.error?.message ? ` Auto-fix failed: ${fix.error.message}` : "";
        events.emit(
          "error",
          new Error(`"${firstFailure.command}" exited with code ${firstFailure.exitCode}.${reason}`)
        );
      }
    }

    return result;
  }

  async function startShell(command) {
    const run = devServerRun;
    return starter(command, {
      onOutput(text) {
        // A server that was stopped on purpose can still print a crash report.
        if (run !== devServerRun) return;
        handleOutput(text);
        options.onServerOutput?.(cleanTerminalOutput(text));
      },
    });
  }

  async function ensureDevServer(command = "npm run dev -- --host") {
    if (mode === "dry-run") {
      return startDryCommand(command, { onOutput: handleOutput });
    }

    if (devServerProcess && !devServerNeedsRestart) {
      return { command, process: devServerProcess, reused: true };
    }
    if (devServerProcess) {
      const previous = devServerProcess;
      devServerProcess = null;
      devServerRun += 1;
      previous.kill();
      await previous.exit;
    }
    options.onServerStart?.();
    devServerNeedsRestart = false;
    errorRecovery.clear();

    // Local binaries are not on PATH for direct spawns, so go through npx.
    let resolvedCommand = /^vite\b/.test(command) ? `npx ${command}` : command;
    const pkg = await readPackageJson();
    if (pkg) {
      const devScript = pkg.scripts?.dev;
      const needsDevFix =
        !devScript || (typeof devScript === "string" && devScript.includes("vite--host"));
      if (needsDevFix) {
        const nextContent = sanitizePackageJson(JSON.stringify(pkg));
        try {
          const container = await getWebContainer();
          await container.fs.writeFile("package.json", nextContent);
        } catch {
          // Ignore write failure, fall back to running vite directly.
        }
        resolvedCommand = "npx vite --host";
      }
    }

    const started = await startShell(resolvedCommand);
    const current = started.process;
    devServerProcess = current;

    if (current?.exit) {
      current.exit
        .then((code) => {
          // Ignore exits of a server we replaced on purpose.
          if (devServerProcess !== current) return;
          if (typeof code === "number" && code !== 0) {
            const trace = errorRecovery.getErrorTrace();
            if (options.onServerCrash) options.onServerCrash(`Exit code ${code}\n${trace}`);
            else events.emit("error", new Error(`Dev server exited with code ${code}`));
          }
        })
        .catch(() => null)
        .finally(() => {
          if (devServerProcess === current) devServerProcess = null;
        });
    }

    return { ...started, reused: false };
  }

  async function ensureDependencies(command = "npm install") {
    // "npm install recharts" must run even when the base install is done.
    const isPlainInstall = /^(npm|pnpm|yarn)\s+(install|i)$/i.test(command.trim());
    if (dependenciesInstalled && isPlainInstall) {
      return { skipped: true };
    }

    if (mode === "dry-run") {
      dependenciesInstalled = true;
      return runDryCommand(command, { onOutput: handleOutput });
    }

    const pkg = await readPackageJson();
    if (!pkg) {
      events.emit("error", new Error("package.json not found in WebContainer"));
      return { skipped: true, reason: "missing_package_json" };
    }

    // Ensure safe Tailwind toolchain versions inside the container.
    const needsAutoprefixerFix =
      pkg.devDependencies &&
      pkg.devDependencies.autoprefixer &&
      /^(\^)?11(\.|$)/.test(String(pkg.devDependencies.autoprefixer));
    const needsDevScriptFix =
      typeof pkg.scripts?.dev === "string" && pkg.scripts.dev.includes("vite--host");

    if (needsAutoprefixerFix || !pkg.devDependencies?.autoprefixer || needsDevScriptFix) {
      const nextContent = sanitizePackageJson(JSON.stringify(pkg));
      try {
        const container = await getWebContainer();
        await container.fs.writeFile("package.json", nextContent);
      } catch {
        // Ignore write failure; npm install will surface if it still breaks.
      }
    }

    const result = await runShell([command]);
    const ok = result?.[0]?.exitCode === 0;
    if (ok) {
      dependenciesInstalled = true;
      options.onCodeChange?.();
      // Read back from disk: "npm install <pkg>" edits package.json itself.
      const installed = await readPackageJson();
      if (installed) {
        installedSignature = dependencySignature(installed);
        const content = JSON.stringify(installed, null, 2);
        if (content !== projectFiles.get("package.json")) {
          recordFile("package.json", content);
          persistFiles();
        }
      }
      if (devServerProcess) devServerNeedsRestart = true;
    }
    return result?.[0] || { command, exitCode: ok ? 0 : 1 };
  }

  return {
    initWebContainer,
    writeFiles,
    writeDatabaseFile,
    replaceFiles,
    runShell,
    startShell,
    ensureDevServer,
    ensureDependencies,
    getProjectState: projectState.getState,
    getFiles,
    restoreProject,
    onFileWritten: events.onFileWritten,
    onShellOutput: events.onShellOutput,
    onError: events.onError,
    getMode: () => mode,
  };
}
