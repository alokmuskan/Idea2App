"use client";

import { useMemo, useState } from "react";
import { compareFiles, diffLines, shortenDiff } from "../lib/compareFiles.js";

const LINE_STYLES = {
  added: "bg-green-100 text-green-900",
  removed: "bg-red-100 text-red-900",
  same: "text-muted",
};
const LINE_SIGNS = { added: "+", removed: "-", same: " " };

function FileChange({ change }) {
  const lines = useMemo(() => shortenDiff(diffLines(change.before, change.after)), [change]);
  const count = (type) => lines.filter((line) => line.type === type).length;
  return (
    <details className="min-w-0 rounded-xl border border-border bg-white/70">
      <summary className="cursor-pointer px-3 py-2 text-xs">
        <span className="font-medium text-ink">{change.path}</span>
        <span className="text-muted">
          {" "}
          {change.status} (+{count("added")} -{count("removed")})
        </span>
      </summary>
      <pre className="max-h-64 overflow-auto border-t border-border py-2 text-xs leading-relaxed">
        {lines.map((line, index) =>
          line.type === "skipped" ? (
            <div key={index} className="px-3 text-muted">
              ... {line.count} unchanged {line.count === 1 ? "line" : "lines"}
            </div>
          ) : (
            <div key={index} className={`w-max min-w-full px-3 ${LINE_STYLES[line.type]}`}>
              {LINE_SIGNS[line.type]} {line.text}
            </div>
          )
        )}
      </pre>
    </details>
  );
}

function Changes({ before, after }) {
  const changes = useMemo(() => compareFiles(before, after), [before, after]);
  return (
    <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2">
      {changes.length ? (
        changes.map((change) => <FileChange key={change.path} change={change} />)
      ) : (
        <p className="text-xs text-muted">No files differ.</p>
      )}
    </div>
  );
}

// versions: oldest first; the last one is the project as it is now.
// hasDatabase: the app keeps its data in a real database, which versions do not contain.
export default function VersionHistory({ versions = [], onRestore, disabled, hasDatabase }) {
  // { id, mode }: the version whose changes are shown, compared to the one before it or to now.
  const [shown, setShown] = useState(null);
  if (!versions.length) return null;

  const current = versions.at(-1);
  const toggle = (id, mode) => setShown(shown?.id === id && shown.mode === mode ? null : { id, mode });
  const buttonClass = "text-xs font-semibold text-accent disabled:cursor-not-allowed disabled:opacity-60";

  return (
    <div className="panel">
      <div className="border-b border-border/70 px-5 py-4">
        <p className="pill">History</p>
        <h3 className="mt-2 font-display text-2xl tracking-tight">Versions</h3>
        {hasDatabase ? (
          <p className="mt-2 text-xs text-muted">Restoring brings back the code. The data in your database does not change.</p>
        ) : null}
      </div>
      <ul className="grid grid-cols-[minmax(0,1fr)] max-h-[28rem] gap-4 overflow-y-auto px-5 py-4 text-sm">
        {versions
          .map((version, index) => ({ version, previous: versions[index - 1] }))
          .reverse()
          .map(({ version, previous }) => {
            const isOpen = shown?.id === version.id;
            return (
              <li key={version.id} className="min-w-0">
                <p className="truncate font-medium text-ink" title={version.label}>
                  {version.label}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="text-xs text-muted">
                    {new Date(version.createdAt).toLocaleString()}
                    {version === current ? " (current)" : ""}
                  </span>
                  {previous ? (
                    <button type="button" onClick={() => toggle(version.id, "changes")} className={buttonClass}>
                      What changed
                    </button>
                  ) : null}
                  {version !== current ? (
                    <>
                      <button type="button" onClick={() => toggle(version.id, "current")} className={buttonClass}>
                        Compare with now
                      </button>
                      <button
                        type="button"
                        onClick={() => onRestore(version)}
                        disabled={disabled}
                        className={buttonClass}
                      >
                        Restore
                      </button>
                    </>
                  ) : null}
                </div>
                {isOpen && shown.mode === "changes" && previous ? (
                  <Changes before={previous.files} after={version.files} />
                ) : null}
                {isOpen && shown.mode === "current" ? <Changes before={version.files} after={current.files} /> : null}
              </li>
            );
          })}
      </ul>
    </div>
  );
}
