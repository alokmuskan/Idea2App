export const BUILDER_EVENTS = {
  FILE_WRITTEN: "builder:file-written",
  SHELL_OUTPUT: "builder:shell-output",
  ERROR: "builder:error",
  PROJECT_STATE: "builder:project-state",
  PREVIEW_URL: "builder:preview-url",
  PREVIEW_RELOAD: "builder:preview-reload",
  PREVIEW_LOADED: "builder:preview-loaded",
  PREVIEW_BLANK: "builder:preview-blank",
  MEASURE_LAYOUT: "builder:measure-layout",
  LAYOUT_MEASURED: "builder:layout-measured",
  LAYOUT: "builder:layout",
  HEALING: "builder:healing",
  PROJECT_MOVED: "builder:project-moved",
  VERSIONS: "builder:versions",
  DATA_MODEL: "builder:data-model",
  FILES_CHANGED: "builder:files-changed",
};

export function emitBuilderEvent(eventName, detail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(eventName, { detail }));
}
