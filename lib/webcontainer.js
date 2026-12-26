import { buildPreviewScript } from "./previewBridge.js";

let webcontainerInstance = null;
let bootPromise = null;

async function loadWebContainer() {
  const mod = await import("@webcontainer/api");
  return mod.WebContainer;
}

async function ensureDir(webcontainer, path) {
  const segments = path.split("/").slice(0, -1);
  let current = "";

  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    try {
      await webcontainer.fs.mkdir(current);
    } catch {
      // Directory already exists.
    }
  }
}

// Only one WebContainer may boot per page, so concurrent callers share one boot.
export function initWebContainer(options = {}) {
  if (!bootPromise) {
    bootPromise = bootWebContainer(options).catch((error) => {
      bootPromise = null;
      throw error;
    });
  }
  return bootPromise;
}

async function bootWebContainer(options) {
  const WebContainer = await loadWebContainer();
  webcontainerInstance = await WebContainer.boot({ forwardPreviewErrors: "exceptions-only" });

  await webcontainerInstance.setPreviewScript(buildPreviewScript(window.location.origin));

  if (typeof options.onServerReady === "function") {
    webcontainerInstance.on("server-ready", (port, url) => {
      options.onServerReady({ port, url });
    });
  }

  if (typeof options.onPreviewError === "function") {
    webcontainerInstance.on("preview-message", (message) => {
      options.onPreviewError({
        message: message.message,
        stack: message.stack,
        route: `${message.pathname}${message.search}${message.hash}`,
      });
    });
  }

  return webcontainerInstance;
}

export async function getWebContainer() {
  if (!webcontainerInstance) {
    throw new Error("WebContainer is not initialized. Call initWebContainer() first.");
  }
  return webcontainerInstance;
}

export async function writeFiles(files, options = {}) {
  const container = await getWebContainer();

  const writes = files.map(async (file) => {
    await ensureDir(container, file.path);
    await container.fs.writeFile(file.path, file.content);

    if (typeof options.onFileWritten === "function") {
      options.onFileWritten(file.path, file.content);
    }
  });

  await Promise.all(writes);
}

export async function removeFiles(paths) {
  const container = await getWebContainer();
  await Promise.all(paths.map((path) => container.fs.rm(path, { force: true })));
}

export async function mountFiles(tree) {
  const container = await getWebContainer();
  await container.mount(tree);
}

export async function teardownWebContainer() {
  if (!webcontainerInstance) return;
  webcontainerInstance.teardown();
  webcontainerInstance = null;
  bootPromise = null;
}