// Watches the running app for compile and runtime errors, asks the AI for a fix,
// and reports success only after the reloaded preview stays clean.
const MAX_FIXES_PER_TURN = 3;
const MAX_ERRORS_PER_FIX = 5;
const MAX_TRACE_CHARS = 4000;

const COMPILE_ERROR = /\[vite\].*?(Internal server error|Pre-transform error): *(.*)/;
// Browser noise, network failures, a database that is missing or not set up (see lib/backendClient.js) and
// follow-on errors that a code change won't fix.
const IGNORED_RUNTIME_ERROR =
  /ResizeObserver loop|Failed to fetch|NetworkError|Load failed|AbortError|WebSocket|Script error|The database (is not set up|could not be reached)/i;

// Drop container paths, preview hosts, cache-busting queries, library stack frames
// and blank lines: they cost tokens without helping the fix.
function cleanTrace(text) {
  return String(text || "")
    .replace(/(file:\/\/)?\/home\/[^/\s]+\//g, "")
    .replace(/https?:\/\/[^/\s)]+\//g, "")
    .replace(/\?[tv]=[\w-]+/g, "")
    .split("\n")
    .filter((line) => line.trim() && !/^\s*at .*node_modules\//.test(line))
    .join("\n")
    .slice(0, MAX_TRACE_CHARS);
}

/**
 * requestFix({ trace, isCancelled }): get a fix from the AI and write the files.
 * restartApp(): install and restart as needed; resolves false if the server is not up.
 * reloadPreview(route): resolves true once the preview page has loaded.
 * onStatus({ state, message }): "fixing" | "fixed" | "failed" | "cancelled".
 */
export function createAppHealer({
  requestFix,
  restartApp,
  reloadPreview,
  onStatus = () => {},
  debounceMs = 1500,
  settleMs = 2500,
}) {
  let errors = [];
  let captureOutput = null;
  let timer = null;
  let activeRun = null;
  let turnActive = false;
  let fixesLeft = MAX_FIXES_PER_TURN;
  let gaveUp = false;

  function clearErrors() {
    errors = [];
    captureOutput = null;
  }

  function schedule() {
    if (turnActive || activeRun) return;
    clearTimeout(timer);
    timer = setTimeout(run, debounceMs);
  }

  function addError(error) {
    const known = errors.some((e) => e.message === error.message);
    if (!known && errors.length < MAX_ERRORS_PER_FIX) errors.push(error);
    schedule();
    return errors.find((e) => e.message === error.message) || null;
  }

  // Dev server output: a marker line starts an error, the lines after it are its details.
  function addServerOutput(text) {
    for (const line of text.split("\n")) {
      const match = line.match(COMPILE_ERROR);
      if (match) {
        captureOutput = addError({ kind: "compile", message: cleanTrace(match[2]), trace: line });
      } else if (/^\d{1,2}:\d{2}:\d{2}/.test(line.trim())) {
        captureOutput = null; // A new timestamped entry ends the previous error.
      } else if (captureOutput && captureOutput.trace.length < MAX_TRACE_CHARS) {
        captureOutput.trace += `\n${line}`;
      }
    }
  }

  function addRuntimeError({ message, stack, route }) {
    if (!message || IGNORED_RUNTIME_ERROR.test(message)) return;
    addError({ kind: "runtime", message, trace: stack?.includes(message) ? stack : `${message}\n${stack || ""}`, route });
  }

  // The page rendered nothing and reported no error, so point at the files that decide what shows.
  function addBlankPage({ route = "/" } = {}) {
    addError({
      kind: "blank",
      message: "The page is blank",
      trace:
        "The page renders nothing and reports no error. Check that index.html loads src/main.jsx, " +
        "that src/main.jsx renders the app, and that src/App.jsx has a route for this page whose component returns content.",
      route,
    });
  }

  function addServerCrash(trace) {
    addError({ kind: "crash", message: "The dev server crashed", trace });
  }

  function describe(batch) {
    return batch
      .map((e) => {
        const page = (e.route || "/").split(/[?#]/)[0];
        const where = {
          runtime: `Runtime error on page ${page}`,
          blank: `Blank page ${page}`,
          crash: "Dev server crash",
          compile: "Vite compile error",
        }[e.kind];
        return `${where}:\n${cleanTrace(e.trace)}`;
      })
      .join("\n\n");
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function run() {
    if (turnActive || activeRun || !errors.length) return;
    if (gaveUp) {
      clearErrors();
      return;
    }
    const thisRun = {};
    activeRun = thisRun;
    const isCancelled = () => activeRun !== thisRun;

    // Reload and give the page time to surface errors. Returns whether it loaded.
    const check = async (route) => {
      clearErrors();
      const loaded = await reloadPreview(route);
      if (!isCancelled()) await wait(settleMs);
      return loaded;
    };

    try {
      // Compile errors can be momentary while several files are being written.
      if (errors.every((e) => e.kind === "compile")) {
        await check();
        if (isCancelled()) return;
      }

      let fixed = false;
      while (errors.length) {
        if (fixesLeft <= 0) {
          gaveUp = true;
          onStatus({ state: "failed", message: `Couldn't fix this automatically: ${errors[0].message}` });
          return;
        }
        fixesLeft -= 1;
        const trace = describe(errors);
        const route = errors.find((e) => e.route)?.route;
        onStatus({ state: "fixing", message: errors[0].message });

        await requestFix({ trace, isCancelled });
        if (isCancelled()) return;

        clearErrors();
        const running = await restartApp();
        if (isCancelled()) return;
        if (running) {
          const loaded = await check(route);
          if (isCancelled()) return;
          if (!loaded && !errors.length) throw new Error("the preview did not reload");
        } else if (!errors.length) {
          throw new Error("the dev server did not start");
        }
        fixed = true;
      }
      if (fixed) onStatus({ state: "fixed" });
    } catch (error) {
      if (isCancelled()) return;
      clearErrors();
      onStatus({ state: "failed", message: `Auto-fix failed: ${error?.message || "unknown error"}` });
    } finally {
      if (!isCancelled()) activeRun = null;
    }
  }

  // Resolves once no error is waiting or being fixed: true if the app is fine, false if it gave up.
  async function whenIdle() {
    let quietSince = Date.now();
    while (true) {
      if (gaveUp && !activeRun) return false;
      if (activeRun || errors.length) quietSince = Date.now();
      if (Date.now() - quietSince >= debounceMs + settleMs) return true;
      await wait(100);
    }
  }

  return {
    whenIdle,
    addServerOutput,
    addRuntimeError,
    addBlankPage,
    addServerCrash,
    // Code or dependencies just changed, so earlier errors may no longer apply.
    clearErrors,
    // A user turn owns the project: cancel any fix and hold new errors until it ends.
    beginTurn() {
      clearTimeout(timer);
      if (activeRun) onStatus({ state: "cancelled" });
      activeRun = null;
      turnActive = true;
      fixesLeft = MAX_FIXES_PER_TURN;
      gaveUp = false;
      clearErrors();
    },
    endTurn() {
      turnActive = false;
      if (errors.length) schedule();
    },
  };
}
