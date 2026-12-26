// Turns benchmark results into outcomes and a markdown report. No side effects, so it can be tested.

// pages: the last check of every page, [{ route, problem }]. fixes: self-healing attempts.
export function classify({ suite, providerFailed, pages, fixes, brokeFirst }) {
  const works = pages.length > 0 && pages.every((page) => !page.problem);
  if (!works) return providerFailed ? "provider_error" : "failed";
  if (suite === "bugs" && !fixes && !brokeFirst) return "not_triggered";
  return fixes ? "healed" : "first_try";
}

// 95% Wilson interval: with few runs, the true rate can be far from the measured one.
export function confidenceRange(successes, total) {
  if (!total) return [0, 0];
  const z = 1.96;
  const rate = successes / total;
  const centre = rate + (z * z) / (2 * total);
  const margin = z * Math.sqrt((rate * (1 - rate)) / total + (z * z) / (4 * total * total));
  const scale = 1 + (z * z) / total;
  return [Math.max(0, (centre - margin) / scale), Math.min(1, (centre + margin) / scale)];
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const percent = (value) => `${Math.round(value * 100)}%`;

function rateLine(label, successes, total) {
  const [low, high] = confidenceRange(successes, total);
  return `| ${label} | ${successes} of ${total} (${percent(total ? successes / total : 0)}) | ${percent(low)}-${percent(high)} |`;
}

// Runs the provider refused, and bugs that broke nothing, say nothing about the builder.
export const isCounted = (result) => !["provider_error", "not_triggered"].includes(result.outcome);

export function buildReport({ startedAt, models, results }) {
  const lines = ["# Idea2App benchmark", "", `Started ${startedAt.slice(0, 10)}. Models: ${models.join(", ") || "none"}.`];

  for (const [suite, title] of [["ideas", "App ideas"], ["bugs", "Planted bugs"]]) {
    const all = results.filter((result) => result.suite === suite);
    if (!all.length) continue;
    const counted = all.filter(isCounted);
    const count = (outcome) => counted.filter((result) => result.outcome === outcome).length;

    lines.push("", `## ${title}`, "", "| Result | Runs | 95% range |", "|---|---|---|");
    if (suite === "ideas") {
      lines.push(rateLine("Worked first time", count("first_try"), counted.length));
      lines.push(rateLine("Worked, including after self-healing", count("first_try") + count("healed"), counted.length));
    } else {
      lines.push(rateLine("Repaired by self-healing", count("healed"), counted.length));
    }
    lines.push(
      "",
      `Median per run: ${Math.round(median(counted.map((r) => r.seconds)))} seconds, ` +
        `${Math.round(median(counted.map((r) => r.inputTokens + r.outputTokens))).toLocaleString("en-US")} tokens.`
    );
    const layout = (state) => counted.filter((result) => result.layout === state).length;
    if (counted.some((result) => result.layout)) {
      lines.push("", `Layout check: ${layout("clean")} clean, ${layout("fixed")} fixed automatically, ${layout("found")} with problems left.`);
    }
    if (counted.length < all.length) lines.push("", `Not counted: ${all.length - counted.length}.`);

    lines.push("", "| Run | Outcome | Fixes | Seconds | Tokens | Problem |", "|---|---|---|---|---|---|");
    for (const r of all) {
      const problem = String(r.problem || "").replace(/\s+/g, " ").replace(/\|/g, "/").slice(0, 160);
      lines.push(`| ${r.id} | ${r.outcome} | ${r.fixes} | ${r.seconds} | ${r.inputTokens + r.outputTokens} | ${problem} |`);
    }
  }

  lines.push(
    "",
    "A run works when every page opens, shows content and throws no uncaught error. " +
      "This does not check that each feature behaves correctly. Pages with parameters, such as /post/:id, are not opened."
  );
  return `${lines.join("\n")}\n`;
}
