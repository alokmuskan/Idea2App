"use client";

import { useEffect, useState } from "react";
import { canLeaveCurrentProject, clearCurrentProject } from "../lib/currentProject.js";
import { versionStore } from "../lib/versionStore.js";

const LOGIN_ERRORS = {
  expired: "That sign-in expired. Please try again.",
  cancelled: "Sign-in was cancelled.",
  not_allowed: "This GitHub account is not on the allowed list.",
  failed: "GitHub sign-in failed. Please try again.",
};

export default function AccountMenu({ next = "/", disabled = false }) {
  const [account, setAccount] = useState(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let alive = true;
    setMessage(LOGIN_ERRORS[new URLSearchParams(window.location.search).get("login_error")] || "");
    fetch("/api/auth/me")
      .then((res) => res.json())
      .then((data) => alive && setAccount(data))
      .catch(() => alive && setMessage("Could not check whether you are signed in."));
    return () => {
      alive = false;
    };
  }, []);

  async function handleSignOut() {
    if (!(await canLeaveCurrentProject())) return;
    const res = await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    if (!res?.ok) {
      setMessage("Could not sign out. Please try again.");
      return;
    }
    // The next person to use this browser must not see or save this project.
    clearCurrentProject();
    try {
      await versionStore.clear();
    } catch {
      window.alert(
        "You are signed out, but the saved versions of your projects could not be deleted. " +
          "On a shared computer, clear this site's data in the browser settings."
      );
    }
    window.location.assign("/");
  }

  const buttonClass =
    "rounded-full border border-border bg-white/70 px-4 py-2 text-sm font-semibold shadow-soft transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-60";

  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {message ? <span className="text-muted">{message}</span> : null}
      {account?.status === "broken" ? <span className="text-muted">Login is only partly set up</span> : null}
      {account?.status === "signed-out" ? (
        <a href={`/api/auth/login?next=${encodeURIComponent(next)}`} className={buttonClass}>
          Sign in with GitHub
        </a>
      ) : null}
      {account?.status === "signed-in" ? (
        <>
          <span className="font-medium">{account.login}</span>
          <button type="button" onClick={handleSignOut} disabled={disabled} className={buttonClass}>
            Sign out
          </button>
        </>
      ) : null}
    </div>
  );
}
