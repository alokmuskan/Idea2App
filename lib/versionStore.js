// Keeps project versions in IndexedDB, because localStorage is too small for many copies of an app.
const DB_NAME = "idea2app";
const STORE = "versions";
const MAX_PER_PROJECT = 30;
const MAX_TOTAL = 200;

let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true }).createIndex("projectId", "projectId");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

const result = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

// Runs work(store) in one transaction and resolves once it is really saved.
async function transaction(mode, work) {
  const tx = (await openDb()).transaction(STORE, mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("The browser did not save the version"));
  });
  const [value] = await Promise.all([work(tx.objectStore(STORE)), done]);
  return value;
}

// A version is { id, projectId, label, createdAt, files }. Ids count up, so they give the order.
export const versionStore = {
  list: (projectId) => transaction("readonly", (store) => result(store.index("projectId").getAll(projectId))),

  // Adds a version and drops the oldest ones above the limits. Resolves to the new id.
  add: (version) =>
    transaction("readwrite", async (store) => {
      const id = await result(store.add(version));
      const own = await result(store.index("projectId").getAllKeys(version.projectId));
      const all = await result(store.getAllKeys());
      for (const key of [...own.slice(0, -MAX_PER_PROJECT), ...all.slice(0, -MAX_TOTAL)]) store.delete(key);
      return id;
    }),

  clear: () => transaction("readwrite", (store) => result(store.clear())),

  put: (version) => transaction("readwrite", (store) => result(store.put(version))),

  // For a project that continues under a new id.
  move: (fromProjectId, toProjectId) =>
    transaction("readwrite", async (store) => {
      const versions = await result(store.index("projectId").getAll(fromProjectId));
      for (const version of versions) store.put({ ...version, projectId: toProjectId });
    }),
};
