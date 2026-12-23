// Connects the builder with the generated app, which runs in an iframe on another origin.
// A small script inside the preview reports the element the user picked and blank pages.

// Runs inside the preview, so it cannot use anything from outside this function.
function previewScript(builderOrigin) {
  if (window.parent === window) return;
  const send = (message) => window.parent.postMessage({ idea2app: true, ...message }, builderOrigin);
  let selecting = false;
  let highlight = null;

  const fiberOf = (element) => {
    const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
    return key ? element[key] : null;
  };

  // React 18 development builds record the file; React 19 only leaves component names.
  function describe(element) {
    let file = "";
    const components = [];
    for (let fiber = fiberOf(element); fiber; fiber = fiber.return) {
      const path = fiber._debugSource?.fileName || "";
      if (!file && /\/src\//.test(path)) file = path.slice(path.indexOf("/src/") + 1);
      const name = typeof fiber.type === "function" ? fiber.type.displayName || fiber.type.name : "";
      if (name && components.length < 5) components.push(name);
    }
    return {
      file,
      components,
      tag: element.tagName.toLowerCase(),
      text: (element.innerText || element.getAttribute("placeholder") || element.getAttribute("alt") || "").trim().slice(0, 120),
      classes: (element.getAttribute("class") || "").slice(0, 300),
    };
  }

  // The closest element that React rendered, for clicks on injected or plain HTML.
  function pickable(target) {
    let element = target instanceof Element ? target : null;
    while (element && !fiberOf(element)) element = element.parentElement;
    return element;
  }

  function showHighlight(element) {
    if (!highlight) {
      highlight = document.createElement("div");
      highlight.style.cssText =
        "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #0f766e;background:rgba(15,118,110,.12);border-radius:4px";
      document.documentElement.append(highlight);
    }
    const box = element.getBoundingClientRect();
    Object.assign(highlight.style, {
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
  }

  function setSelecting(on) {
    selecting = on;
    document.documentElement.style.cursor = on ? "crosshair" : "";
    if (!on) {
      highlight?.remove();
      highlight = null;
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== builderOrigin) return;
    if (event.data?.type === "select") setSelecting(Boolean(event.data.on));
  });

  window.addEventListener(
    "mousemove",
    (event) => {
      const element = selecting && pickable(event.target);
      if (element) showHighlight(element);
    },
    true
  );

  // While selecting, the app itself must not react to the click.
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "submit"]) {
    window.addEventListener(
      type,
      (event) => {
        if (!selecting) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type !== "click") return;
        const element = pickable(event.target);
        if (!element) return;
        setSelecting(false);
        send({ type: "selected", element: describe(element) });
      },
      true
    );
  }

  window.addEventListener(
    "keydown",
    (event) => {
      if (!selecting || event.key !== "Escape") return;
      setSelecting(false);
      send({ type: "select-cancelled" });
    },
    true
  );

  // Blank pages throw no error, so nothing else would notice them.
  let failed = false;
  window.addEventListener("error", () => (failed = true));
  window.addEventListener("unhandledrejection", () => (failed = true));
  const isBlank = () =>
    !document.body.innerText.trim() &&
    !document.body.querySelector("img, svg, canvas, video, input, button, iframe, vite-error-overlay");
  const hasStarted = () => {
    const root = document.querySelector("#root");
    return Boolean(root) && Object.keys(root).some((name) => name.startsWith("__reactContainer$"));
  };
  let blankSeconds = 0;
  let seconds = 0;
  const watch = setInterval(() => {
    seconds += 1;
    if (failed || !isBlank()) return clearInterval(watch);
    if (hasStarted()) blankSeconds += 1;
    // An app that has not started may still be loading its packages.
    if (blankSeconds >= 3 || seconds >= 60) {
      clearInterval(watch);
      send({ type: "blank", route: window.location.pathname });
    }
  }, 1000);
}

export function buildPreviewScript(builderOrigin) {
  return `(${previewScript})(${JSON.stringify(builderOrigin)});`;
}

const clip = (value, length) => (typeof value === "string" ? value.slice(0, length) : "");

// The preview runs generated code, so its messages are checked before use. Returns null if unusable.
export function readPreviewMessage(data) {
  if (!data || data.idea2app !== true) return null;
  if (data.type === "select-cancelled") return { type: data.type };
  if (data.type === "blank") {
    return { type: data.type, route: typeof data.route === "string" && /^\/[^\s]*$/.test(data.route) ? clip(data.route, 200) : "/" };
  }
  if (data.type !== "selected" || typeof data.element?.tag !== "string" || !/^[a-z][a-z0-9-]*$/.test(data.element.tag)) return null;
  const { file, components, tag, text, classes } = data.element;
  return {
    type: data.type,
    element: {
      file: clip(file, 300),
      components: (Array.isArray(components) ? components : []).slice(0, 5).map((name) => clip(name, 100)),
      tag: clip(tag, 40),
      text: clip(text, 120),
      classes: clip(classes, 300),
    },
  };
}

const isSourceFile = (path) => /^src\/.*\.[jt]sx?$/.test(path);

// The project file that renders a picked element, or "" if that cannot be told for certain.
export function findElementFile(element, files) {
  if (isSourceFile(element.file) && files.some((file) => file.path === element.file)) return element.file;
  for (const name of element.components) {
    if (!/^[A-Z]\w*$/.test(name)) continue;
    const defines = new RegExp(`\\b(function|const|let|var|class)\\s+${name}\\b`);
    const matches = files.filter((file) => isSourceFile(file.path) && defines.test(file.content));
    if (matches.length === 1) return matches[0].path;
  }
  return "";
}
