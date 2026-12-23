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
 * A failed save never stops the builder; it is reported through onChange.
 */
export function createVersionHistory({ store, getProjectId, getFiles, onChange = () => {} }) {
  let versions = [];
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

  async function add(label, files) {
    const version = {
      projectId: getProjectId(),
      label: label.trim().slice(0, MAX_LABEL_CHARS) || "Change",
      createdAt: Date.now(),
      files,
    };
    await store.add(version);
    versions = await store.list(version.projectId);
    return true;
  }

  // Files are read when a method is called, because they may change while earlier steps are saved.
  return {
    // Loads the saved versions, and saves the project as it is now if no version matches it.
    open() {
      const files = getFiles();
      return enqueue(async () => {
        if (!files.length) return false;
        versions = await store.list(getProjectId());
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
        const updated = { ...latest, projectId: getProjectId(), files };
        await store.put(updated);
        versions = [...versions.slice(0, -1), updated];
        return true;
      });
    },
    get: (id) => versions.find((version) => version.id === id) || null,
    list: () => [...versions],
  };
}
