// Saves generated files in localStorage, because a page refresh wipes the WebContainer.
const STORAGE_KEY = "builder:files";

// Returns false when the browser refuses the write (usually the storage quota).
export function saveFiles(files) {
  if (typeof window === "undefined") return true;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(files));
    return true;
  } catch {
    return false;
  }
}

export function loadFiles() {
  if (typeof window === "undefined") return [];
  try {
    const files = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(files)) return [];
    return files.filter((f) => typeof f?.path === "string" && typeof f.content === "string");
  } catch {
    return [];
  }
}
