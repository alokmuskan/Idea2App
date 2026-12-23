"use client";

import { useMemo, useState } from "react";
import { checkBackend } from "../lib/backendCheck.js";
import { readConnection } from "../lib/backendClient.js";
import { buildBackendSql } from "../lib/backendSql.js";

const DASHBOARD = "https://supabase.com/dashboard";
const linkClass = "text-xs font-semibold text-accent disabled:cursor-not-allowed disabled:opacity-60";
const buttonClass =
  "rounded-full bg-accent px-4 py-2 text-xs font-semibold uppercase tracking-[0.2em] text-white disabled:opacity-60";
const inputClass = "mt-1 w-full rounded-xl border border-border bg-white/80 px-3 py-2 text-sm text-ink";

function ConnectForm({ onConnect, disabled }) {
  const [error, setError] = useState("");

  function handleSubmit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      onConnect(readConnection({ url: form.get("url"), key: form.get("key") }));
    } catch (problem) {
      setError(problem.message);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-3" autoComplete="off">
      <p className="text-muted">
        Connect your own{" "}
        <a href={`${DASHBOARD}/projects`} target="_blank" rel="noreferrer" className="text-accent">
          Supabase project
        </a>{" "}
        to give the app a real database and login. Use a new, empty project. Both values are in Supabase under Project
        Settings.
      </p>
      <label className="text-xs text-muted">
        Project URL
        <input name="url" placeholder="https://abcdefghijklmnopqrst.supabase.co" className={inputClass} />
      </label>
      <label className="text-xs text-muted">
        Publishable key
        <input name="key" placeholder="sb_publishable_..." className={inputClass} />
      </label>
      {error ? (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      ) : null}
      <div>
        <button type="submit" disabled={disabled} className={buttonClass}>
          Connect
        </button>
      </div>
    </form>
  );
}

function SetupSql({ sql, projectRef }) {
  const [copyLabel, setCopyLabel] = useState("Copy SQL");

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(sql);
      setCopyLabel("Copied");
    } catch {
      setCopyLabel("Copy failed: open the SQL and copy it by hand");
    }
    setTimeout(() => setCopyLabel("Copy SQL"), 3000);
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <p className="text-muted">Copy the setup SQL, paste it into the SQL Editor and press Run. Then check it here.</p>
      <div className="flex flex-wrap gap-4">
        <button type="button" onClick={handleCopy} className={linkClass}>
          {copyLabel}
        </button>
        <a href={`${DASHBOARD}/project/${projectRef}/sql/new`} target="_blank" rel="noreferrer" className={linkClass}>
          Open SQL Editor
        </a>
      </div>
      <details className="min-w-0 rounded-xl border border-border bg-white/70">
        <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-ink">Show SQL</summary>
        <pre className="max-h-64 overflow-auto border-t border-border px-3 py-2 text-xs leading-relaxed">{sql}</pre>
      </details>
    </div>
  );
}

function CheckResult({ result, hasTables }) {
  if (result.error) {
    return (
      <p role="alert" className="text-red-700">
        {result.error}
      </p>
    );
  }
  return (
    <ul className="grid gap-2" role="status">
      {result.problems.map((text) => (
        <li key={text} className="text-red-700">
          {text}
        </li>
      ))}
      {result.problems.length ? null : (
        <li className="text-green-800">
          {hasTables ? "Everything is set up, and visitors cannot reach private data." : "The connection works."}
        </li>
      )}
      {result.notes.map((text) => (
        <li key={text} className="text-muted">
          {text}
        </li>
      ))}
    </ul>
  );
}

// backend: { appId, connection, model } or null; see lib/projectBackend.js.
// onConnect(connection) is called with null to disconnect.
export default function BackendPanel({ backend, onConnect, disabled }) {
  const connection = backend?.connection ?? null;
  const model = backend?.model ?? null;
  const sql = useMemo(() => (model ? buildBackendSql(model, backend.appId) : ""), [model, backend]);
  const [checking, setChecking] = useState(false);
  // The last result and what it was about, so it disappears when that changes.
  const [checked, setChecked] = useState(null);
  const result = checked && checked.connection === connection && checked.sql === sql ? checked : null;

  async function handleCheck() {
    setChecking(true);
    try {
      setChecked({ connection, sql, ...(await checkBackend(connection, model)) });
    } catch (error) {
      setChecked({ connection, sql, error: error.message });
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="panel">
      <div className="border-b border-border/70 px-5 py-4">
        <p className="pill">Database</p>
        <h3 className="mt-2 font-display text-2xl tracking-tight">Real data and login</h3>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 px-5 py-4 text-sm">
        {connection ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-all font-medium text-ink">{connection.url}</span>
              <button type="button" onClick={() => onConnect(null)} disabled={disabled} className={linkClass}>
                Disconnect
              </button>
            </div>
            {sql ? (
              <SetupSql sql={sql} projectRef={new URL(connection.url).hostname.split(".")[0]} />
            ) : (
              <p className="text-muted">The setup SQL appears here once the app has a list of what it stores.</p>
            )}
            <div>
              <button type="button" onClick={handleCheck} disabled={checking} className={buttonClass}>
                {checking ? "Checking..." : "Check"}
              </button>
            </div>
            {result ? <CheckResult result={result} hasTables={Boolean(sql)} /> : null}
          </>
        ) : (
          <ConnectForm onConnect={onConnect} disabled={disabled} />
        )}
      </div>
    </div>
  );
}
