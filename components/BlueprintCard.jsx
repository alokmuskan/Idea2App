"use client";

import { useEffect, useMemo, useState } from "react";
import BrandLogo from "./BrandLogo.jsx";

function extractSteps(planText) {
  if (!planText) return [];
  const match = planText.match(/<plan>([\s\S]*?)<\/plan>/i);
  const raw = match ? match[1] : planText;
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/<[^>]+>/g, "").trim())
    .filter(Boolean);
  return lines.map((line) => line.replace(/^\d+\.?\s*/, ""));
}

// needsApproval: the plan is waiting for the user, so show the action buttons.
export default function BlueprintCard({
  plan,
  brand,
  onRename,
  onConfirm,
  onRegenerate,
  autoCollapse,
  needsApproval,
  isLoading,
}) {
  const [collapsed, setCollapsed] = useState(false);
  const steps = useMemo(() => extractSteps(plan), [plan]);

  useEffect(() => {
    if (autoCollapse) setCollapsed(true);
  }, [autoCollapse]);

  if (!plan && !needsApproval) return null;

  return (
    <div className="panel overflow-hidden">
      <div className="flex items-center justify-between border-b border-border/70 px-5 py-4">
        <div>
          <p className="pill">Blueprint</p>
          <h3 className="mt-2 font-display text-2xl tracking-tight">Plan before build</h3>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          className="text-xs font-semibold uppercase tracking-[0.2em] text-accent"
        >
          {collapsed ? "View plan" : "Collapse"}
        </button>
      </div>

      {!collapsed ? (
        <div className="px-5 py-4">
          {brand && needsApproval ? (
            <div className="mb-5 flex items-center gap-4">
              <BrandLogo brand={brand} size={52} />
              <label className="grid flex-1 gap-1 text-xs text-muted">
                App name
                <input
                  type="text"
                  value={brand.name}
                  maxLength={30}
                  onChange={(event) => onRename(event.target.value)}
                  disabled={isLoading}
                  className="w-full rounded-xl border border-border bg-white/80 px-3 py-2 text-base font-semibold text-ink outline-none transition focus:border-accent"
                />
              </label>
            </div>
          ) : null}
          {steps.length === 0 ? (
            <p className="text-sm text-muted">
              {isLoading ? "Drafting a plan from your brief..." : "No plan yet. Generate one to continue."}
            </p>
          ) : null}
          <ol className="grid gap-3 text-sm">
            {steps.map((step, index) => (
              <li key={`${step}-${index}`} className="flex gap-3">
                <span className="grid h-7 w-7 place-items-center rounded-full border border-border bg-white text-xs font-semibold">
                  {index + 1}
                </span>
                <p className="flex-1 text-muted">{step}</p>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {needsApproval ? (
        <div className="flex flex-wrap gap-3 border-t border-border/70 px-5 py-4">
          <button
            type="button"
            onClick={onConfirm}
            disabled={isLoading || !plan || Boolean(brand && !brand.name.trim())}
            className="rounded-full bg-ink px-4 py-2 text-xs font-semibold uppercase tracking-[0.2em] text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            Confirm and build
          </button>
          <button
            type="button"
            onClick={onRegenerate}
            disabled={isLoading}
            className="rounded-full border border-border bg-white/70 px-4 py-2 text-xs font-semibold uppercase tracking-[0.2em] text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            {plan ? "Regenerate plan" : "Generate plan"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
