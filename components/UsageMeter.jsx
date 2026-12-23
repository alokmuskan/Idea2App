"use client";

import { useEffect, useState } from "react";

// How much of today's AI limit is used. Shows nothing when there is no limit.
// refreshKey: any value that changes when AI may have been used. paused: AI is working right now,
// so the count still includes tokens that were only set aside.
export default function UsageMeter({ refreshKey, paused }) {
  const [usage, setUsage] = useState(null);

  useEffect(() => {
    if (paused) return;
    let alive = true;
    fetch("/api/usage")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => alive && setUsage(data))
      // Only information; a request over the limit explains itself.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [refreshKey, paused]);

  if (!usage?.limit) return null;
  const percent = Math.min(100, Math.round((usage.used / usage.limit) * 100));
  const details =
    `${usage.used.toLocaleString()} of ${usage.limit.toLocaleString()} tokens. ` +
    `Resets at ${new Date(usage.resetsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;
  return (
    <span className={`chip ${percent >= 90 ? "text-red-600" : "text-muted"}`} title={details}>
      AI today: {percent}%
    </span>
  );
}
