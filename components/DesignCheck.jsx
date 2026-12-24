"use client";

import { useState } from "react";
import { openableRoutes } from "../lib/layoutCheck.js";

const IMAGE_LABELS = ["Phone", "Desktop"];

// onCheck(route) resolves to { images, suggestions }. onFix(text) sends a change to the chat.
export default function DesignCheck({ routes, onCheck, onFix, disabled }) {
  const pages = openableRoutes(routes);
  const [chosen, setChosen] = useState("/");
  const route = pages.includes(chosen) ? chosen : "/";
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  // { route, images, suggestions } of the last check.
  const [result, setResult] = useState(null);
  // Suggestions that were sent to the chat.
  const [sent, setSent] = useState([]);

  async function handleCheck() {
    setChecking(true);
    setError("");
    setResult(null);
    setSent([]);
    try {
      setResult({ route, ...(await onCheck(route)) });
    } catch (problem) {
      setError(problem.message);
    } finally {
      setChecking(false);
    }
  }

  function handleFix(suggestion) {
    setSent((prev) => [...prev, suggestion]);
    onFix(`Improve the design of the page ${result.route}: ${suggestion.change}`);
  }

  return (
    <div className="panel">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div>
          <p className="pill">Design</p>
          <h3 className="mt-2 font-display text-2xl tracking-tight">Check design</h3>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Page to check"
            value={route}
            onChange={(event) => setChosen(event.target.value)}
            disabled={checking}
            className="max-w-40 rounded-xl border border-border bg-white/80 px-3 py-2 text-sm text-ink"
          >
            {pages.map((page) => (
              <option key={page}>{page}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleCheck}
            disabled={disabled || checking}
            className="rounded-full bg-accent px-4 py-2 text-xs font-semibold uppercase tracking-[0.2em] text-white disabled:opacity-60"
          >
            {checking ? "Looking..." : "Check design"}
          </button>
        </div>
      </div>
      <div className="grid gap-4 border-t border-border/70 px-5 py-4 text-sm" aria-live="polite">
        {error ? <p className="text-red-700">{error}</p> : null}
        {result ? (
          <>
            <div className="flex items-start gap-3">
              {result.images.map((image, index) => (
                <figure key={IMAGE_LABELS[index]} className="min-w-0 text-xs text-muted">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={image}
                    alt={`${IMAGE_LABELS[index]} screenshot of ${result.route}`}
                    className="max-h-48 rounded-lg border border-border"
                  />
                  <figcaption className="mt-1">{IMAGE_LABELS[index]}</figcaption>
                </figure>
              ))}
            </div>
            {result.suggestions.length ? (
              <ul className="grid gap-4">
                {result.suggestions.map((suggestion) => (
                  <li key={suggestion.change}>
                    <p className="font-medium text-ink">{suggestion.problem}</p>
                    <p className="mt-1 text-muted">{suggestion.change}</p>
                    <button
                      type="button"
                      onClick={() => handleFix(suggestion)}
                      disabled={disabled || sent.includes(suggestion)}
                      className="mt-1 text-xs font-semibold text-accent disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {sent.includes(suggestion) ? "Sent to chat" : "Fix this"}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-green-800">No design problems found on this page.</p>
            )}
          </>
        ) : error ? null : (
          <p className="text-muted">
            {checking
              ? "Taking screenshots and asking the AI. This takes about 15 seconds."
              : "The AI looks at one page on a phone and a desktop, and suggests improvements. It can be wrong, so you choose what to change."}
          </p>
        )}
      </div>
    </div>
  );
}
