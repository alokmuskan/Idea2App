// Saves a version of the project after every change. Automatic repairs belong to the change that
// needed them, so they update its version instead of adding one.
const MAX_LABEL_CHARS = 120;
const RESTORED = "Restored: ";

function sameFiles(a, b) {
  if (a.length !== b.length) return false;
  const contents = new Map(a.map((file) => [file.path, file.content]));
  return b.every((file) => contents.get(file.path) === file.content);
}

export const restoredLabel = (label) => (label.startsWith(RESTORED) ? label : `${RESTORED}${label}`);

/**
 * store: see versionStore.js. onChange({ versions, error }): versions are oldest first.
 * getProjectId(): the project open in this browser, or null. ensureProjectId() creates an id if needed.
 * A failed save never stops the builder; it is reported through onChange.
 */
export function createVersionHistory({ store, getProjectId, ensureProjectId, getFiles, onChange = () => {} }) {
  let versions = [];
  // The project this history belongs to. Set by bind(), never while saving.
  let projectId = null;
  // One step at a time, so a repair cannot be saved before the change it belongs to.
  let queue = Promise.resolve();

  function enqueue(step) {
    queue = queue.then(async () => {
      try {
        if (await step()) onChange({ versions: [...versions] });
      } catch (error) {
        onChange({ versions: [...versions], error });
      }
    });
    return queue;
  }

  // Signing out or opening another project, also in another tab, ends this history. Saving more
  // would put this project's files into the other one, or bring them back after signing out.
  function assertStillOpen() {
    if (!projectId || getProjectId() !== projectId) throw new Error("another project was opened in this browser");
  }

  async function add(label, files) {
    assertStillOpen();
    const version = {
      projectId,
      label: label.trim().slice(0, MAX_LABEL_CHARS) || "Change",
      createdAt: Date.now(),
      files,
    };
    await store.add(version);
    versions = await store.list(projectId);
    return true;
  }

  // Files are read when a method is called, because they may change while earlier steps are saved.
  return {
    // Call this before any slow work, so the history cannot end up with a project opened meanwhile.
    bind() {
      projectId ||= ensureProjectId();
    },
    // Loads the saved versions, and saves the project as it is now if no version matches it.
    open() {
      const files = getFiles();
      return enqueue(async () => {
        if (!files.length) return false;
        assertStillOpen();
        versions = await store.list(projectId);
        const latest = versions.at(-1);
        return latest && sameFiles(latest.files, files) ? true : add("Project as opened", files);
      });
    },
    record(label) {
      const files = getFiles();
      return enqueue(async () => {
        const latest = versions.at(-1);
        if (!files.length || (latest && sameFiles(latest.files, files))) return false;
        return add(label, files);
      });
    },
    // Updates the latest version after an automatic repair.
    amend() {
      const files = getFiles();
      return enqueue(async () => {
        const latest = versions.at(-1);
        if (!files.length || !latest || sameFiles(latest.files, files)) return false;
        assertStillOpen();
        const updated = { ...latest, projectId, files };
        await store.put(updated);
        versions = [...versions.slice(0, -1), updated];
        return true;
      });
    },
    // The project continues under a new id, together with its saved versions.
    moved({ from, to }) {
      if (projectId !== from) return;
      projectId = to;
      versions = versions.map((version) => ({ ...version, projectId: to }));
    },
    get: (id) => versions.find((version) => version.id === id) || null,
    list: () => [...versions],
  };
}
