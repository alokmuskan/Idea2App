"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { readPreviewMessage } from "../lib/previewBridge.js";

// reload: { version, route } - a new version reloads the iframe, optionally on another route.
// selecting: the user is picking an element; onSelect gets { file, components, tag, text, classes }.
export default function Preview({
  url,
  routes = [],
  title,
  reload,
  onLoaded,
  selecting,
  canSelect,
  onSelectingChange,
  onSelect,
  onBlank,
}) {
  const iframeRef = useRef(null);
  const [activeRoute, setActiveRoute] = useState(routes[0] || "/");

  useEffect(() => {
    if (reload?.route) setActiveRoute(reload.route);
  }, [reload]);

  // Patterns such as "/post/:id" or "*" are not URLs the preview can open.
  const linkableRoutes = routes.filter((route) => !/[:*]/.test(route));

  const iframeSrc = useMemo(() => {
    if (!url) return "";
    if (!activeRoute.startsWith("/")) return `${url}/${activeRoute}`;
    return `${url}${activeRoute}`;
  }, [url, activeRoute]);

  function sendSelecting(on) {
    if (url) iframeRef.current?.contentWindow?.postMessage({ type: "select", on }, new URL(url).origin);
  }

  useEffect(() => {
    sendSelecting(selecting);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selecting]);

  useEffect(() => {
    const handleMessage = (event) => {
      if (!url || event.source !== iframeRef.current?.contentWindow || event.origin !== new URL(url).origin) return;
      const message = readPreviewMessage(event.data);
      if (message?.type === "blank") onBlank(message.route);
      if (message?.type === "select-cancelled") onSelectingChange(false);
      // Generated code could send this at any time, so it only counts while the user is picking.
      if (message?.type === "selected" && selecting) onSelect(message.element);
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [url, selecting, onSelect, onSelectingChange, onBlank]);

  // The preview handles Escape itself, but only while it has the keyboard focus.
  useEffect(() => {
    if (!selecting) return;
    const handleKey = (event) => event.key === "Escape" && onSelectingChange(false);
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [selecting, onSelectingChange]);

  function handleLoad() {
    // A reloaded page starts without the selection mode.
    if (selecting) sendSelecting(true);
    onLoaded?.();
  }

  return (
    <div className="panel flex h-[75vh] min-h-[480px] flex-col">
      <div className="flex items-center justify-between border-b border-border/70 px-5 py-4">
        <div>
          <p className="pill">Live Preview</p>
          <h2 className="mt-2 font-display text-2xl tracking-tight">{title || "Generated app"}</h2>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-pressed={selecting}
            disabled={!url || !canSelect}
            onClick={() => onSelectingChange(!selecting)}
            className={`rounded-full border px-4 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
              selecting ? "border-accent bg-accent text-white" : "border-border bg-white/70 text-ink"
            }`}
          >
            {selecting ? "Click an element" : "Select"}
          </button>
          <span className="chip text-muted">{url ? "Running" : "Idle"}</span>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="border-b border-border/70 bg-white/70 p-4 lg:w-36 lg:border-b-0 lg:border-r">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Routes</p>
          <div className="mt-4 flex flex-wrap gap-2 lg:flex-col">
            {linkableRoutes.length === 0 ? (
              <div className="text-sm text-muted">No routes yet</div>
            ) : (
              linkableRoutes.map((route) => (
                <button
                  key={route}
                  type="button"
                  onClick={() => setActiveRoute(route)}
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                    route === activeRoute
                      ? "border-accent bg-accent text-white"
                      : "border-border bg-white/60 text-ink"
                  }`}
                >
                  {route}
                </button>
              ))
            )}
          </div>
        </aside>

        <div className="flex-1 bg-white/40 p-4">
          {url ? (
            <div className="h-full overflow-hidden rounded-2xl border border-border bg-white">
              <iframe
                key={reload?.version}
                ref={iframeRef}
                title="Live preview"
                src={iframeSrc}
                className="h-full w-full"
                onLoad={handleLoad}
              />
            </div>
          ) : (
            <div className="grid h-full place-items-center rounded-2xl border border-dashed border-border bg-white/70 p-6 text-sm text-muted">
              Preview will appear once the WebContainer starts and files are generated.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
