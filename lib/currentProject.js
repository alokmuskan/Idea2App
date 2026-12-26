// The project being worked on lives in localStorage; this keeps a copy of it in the database.
import { endActiveTab } from "./activeTab.js";
import { BUILDER_EVENTS, emitBuilderEvent } from "./builderEvents.js";
import { loadFiles } from "./fileStore.js";
import { versionStore } from "./versionStore.js";

const CONTENT_KEYS = [
  "builder:brief",
  "builder:plan",
  "builder:brand",
  "builder:backend",
  "builder:messages",
  "builder:files",
  "builder:projectState",
];
const ID_KEY = "builder:projectId";
// { version, hash } of the last save or load, used to skip saves when nothing changed.
const SAVED_KEY = "builder:saved";

let saveQueue = Promise.resolve();

function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function readContent() {
  return {
    brief: read("builder:brief", null),
    plan: read("builder:plan", ""),
    brand: read("builder:brand", null),
    backend: read("builder:backend", null),
    messages: read("builder:messages", []),
    files: loadFiles().sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}

// Lists instead of objects, because the database does not keep the order of keys.
function describeBackend({ appId, connection, model }) {
  return [
    appId,
    connection ? [connection.url, connection.key] : null,
    (model?.tables ?? []).map((t) => [t.name, t.access, t.fields.map((f) => [f.name, f.type, f.required, f.table])]),
  ];
}

async function hashContent({ brief, plan, brand, backend, messages, files }) {
  const text = JSON.stringify([
    brief ? Object.entries(brief).sort(([a], [b]) => (a < b ? -1 : 1)) : null,
    plan,
    brand ? [brand.name, brand.symbol, brand.from, brand.to] : null,
    messages.map((m) => [m.role, m.content]),
    files.map((f) => [f.path, f.content]),
    // Left out when there is none, so that projects saved before this existed count as unchanged.
    ...(backend ? [describeBackend(backend)] : []),
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function getProjectId() {
  return localStorage.getItem(ID_KEY);
}

export function ensureProjectId() {
  const id = getProjectId() || crypto.randomUUID();
  localStorage.setItem(ID_KEY, id);
  return id;
}

export function clearCurrentProject() {
  endActiveTab();
  for (const key of [...CONTENT_KEYS, ID_KEY, SAVED_KEY]) localStorage.removeItem(key);
}

async function readJson(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.conflict) {
    const error = new Error(data.error || `Request failed: ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return data;
}

async function save() {
  const content = readContent();
  if (!content.plan && !content.messages.length && !content.files.length) return "empty";

  const hash = await hashContent(content);
  const saved = read(SAVED_KEY, null);
  if (saved?.hash === hash) return "saved";

  const projectState = read("builder:projectState", {});
  const name = content.brand?.name || content.brief?.problem || projectState.name;
  const put = async (id, baseVersion) =>
    readJson(
      await fetch(`/api/projects/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...content, projectState, name, baseVersion }),
      })
    );

  let id = ensureProjectId();
  let data = await put(id, saved?.version || 0);
  let status = "saved";
  const startedWith = id;
  if (data.conflict) {
    // The saved project has changes this browser never saw. Keep both versions.
    id = crypto.randomUUID();
    data = await put(id, 0);
    if (data.conflict) throw new Error("Could not save a copy of this project");
    status = "copied";
  }
  if (data.configured === false) return "off";
  // Another project may have been opened while this was saving.
  if (getProjectId() === startedWith) {
    localStorage.setItem(ID_KEY, id);
    localStorage.setItem(SAVED_KEY, JSON.stringify({ version: data.version, hash }));
    if (id !== startedWith) {
      emitBuilderEvent(BUILDER_EVENTS.PROJECT_MOVED, { from: startedWith, to: id });
      // The history belongs to the copy now. Losing it must not make the save look failed.
      await versionStore.move(startedWith, id).catch((error) => console.error("Could not move the versions:", error));
    }
  }
  return status;
}

// Resolves to "saved", "copied" (after a conflict), "empty" or "off" (no Supabase); rejects on failure.
export function saveCurrentProject() {
  // One save at a time, or two saves from the same version would conflict.
  const result = saveQueue.then(save);
  saveQueue = result.catch(() => {});
  return result;
}

// Save before another project takes over this browser. Returns false if the user wants to stay.
export async function canLeaveCurrentProject() {
  try {
    await saveCurrentProject();
    return true;
  } catch (error) {
    return window.confirm(
      `Your current project could not be saved: ${error.message}\n\nContinue anyway and lose it?`
    );
  }
}

export async function fetchSavedProjects() {
  return readJson(await fetch("/api/projects"));
}

// Replace the project in this browser with a saved one.
export async function openSavedProject(id) {
  const { project } = await readJson(await fetch(`/api/projects/${id}`));
  if (!(await canLeaveCurrentProject())) return false;
  clearCurrentProject();
  const content = {
    brief: project.brief,
    plan: project.plan,
    brand: project.brand,
    backend: project.backend ?? null,
    messages: project.messages,
    files: project.files,
    projectState: project.project_state,
  };
  try {
    for (const [key, value] of Object.entries(content)) {
      localStorage.setItem(`builder:${key}`, JSON.stringify(value));
    }
    localStorage.setItem(ID_KEY, project.id);
    localStorage.setItem(
      SAVED_KEY,
      JSON.stringify({ version: project.version, hash: await hashContent(readContent()) })
    );
  } catch (error) {
    // Never leave half a project behind: it could later be saved over the complete one.
    clearCurrentProject();
    throw error;
  }
  return true;
}
