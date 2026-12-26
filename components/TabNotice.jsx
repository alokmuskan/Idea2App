"use client";

import { takeOverTab } from "../lib/activeTab.js";

// Shown instead of the builder while another tab is using it. status: "checking" | "elsewhere" | "lost".
export default function TabNotice({ status }) {
  if (status === "checking") {
    return <main className="grid min-h-screen place-items-center px-6 text-sm text-muted">Opening the builder...</main>;
  }
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="panel max-w-md p-6" role="alert">
        <h1 className="font-display text-2xl tracking-tight">
          {status === "lost" ? "The builder was closed in this tab" : "The builder is open in another tab"}
        </h1>
        <p className="mt-3 text-sm text-muted">
          {status === "lost"
            ? "You signed out, opened a project or continued in another tab. Close this one, or continue here with the latest saved project."
            : "Only one tab can work on your project at a time. If you continue here, a build that is still running in the other tab is lost."}
        </p>
        <button
          type="button"
          onClick={takeOverTab}
          className="mt-5 inline-flex items-center justify-center rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-white transition hover:-translate-y-0.5"
        >
          Continue here
        </button>
      </div>
    </main>
  );
}
