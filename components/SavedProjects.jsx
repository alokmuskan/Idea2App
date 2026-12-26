"use client";

import { useEffect, useState } from "react";
import { fetchSavedProjects, openSavedProject } from "../lib/currentProject.js";

export default function SavedProjects() {
  const [projects, setProjects] = useState([]);
  const [openingId, setOpeningId] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    fetchSavedProjects()
      .then((data) => alive && setProjects(data.projects))
      .catch((err) => {
        // Signed out: the sign-in button is enough.
        if (alive && err.status !== 401) setError(`Could not load your saved projects: ${err.message}`);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function handleOpen(id) {
    setOpeningId(id);
    setError("");
    try {
      // Full page load, so the old project's WebContainer is torn down too.
      if (await openSavedProject(id)) window.location.assign("/builder");
      else setOpeningId(null);
    } catch (err) {
      setError(`Could not open the project: ${err.message}`);
      setOpeningId(null);
    }
  }

  // Nothing to show when Supabase is not set up or nothing is saved yet.
  if (!projects.length && !error) return null;

  return (
    <div className="panel p-6">
      <p className="pill">Saved projects</p>
      <h3 className="mt-2 font-display text-2xl tracking-tight">Pick up an earlier project</h3>
      {error ? <p className="mt-3 text-sm text-muted">{error}</p> : null}
      <ul className="mt-5 grid gap-3">
        {projects.map((project) => (
          <li key={project.id}>
            <button
              type="button"
              onClick={() => handleOpen(project.id)}
              disabled={Boolean(openingId)}
              className="flex w-full items-center justify-between gap-4 rounded-2xl border border-border bg-white/70 px-5 py-4 text-left text-sm transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="min-w-0 truncate font-medium">{project.name}</span>
              <span className="whitespace-nowrap text-xs text-muted">
                {openingId === project.id ? "Opening..." : new Date(project.updated_at).toLocaleString()}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
