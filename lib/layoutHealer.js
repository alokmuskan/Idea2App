// After a build, checks the layout and lets the AI try to fix it once.
// A fix that does not help, or breaks something, is undone.
import { describeProblems, groupProblems } from "./layoutCheck.js";

// A layout fix may only change source files that already exist. The request contains text shown in
// the app, so a reply must not be able to add files or packages or change the build setup.
export function allowedLayoutChanges(changes, files) {
  const existing = new Set(files.map((file) => file.path).filter((path) => path.startsWith("src/")));
  return changes.filter((file) => existing.has(file.path.replace(/^(\.?\/)+/, "")));
}

/**
 * measure(isCancelled): resolves to layout findings, or null if nothing could be measured.
 * requestFix({ trace, isCancelled }): get a fix from the AI and write the files.
 * applyChanges(): install and restart as needed. waitForHealer(): resolves to false if errors remain.
 * onStatus({ state, count }): "checking" | "clean" | "fixing" | "fixed" | "found" | "cancelled".
 */
export function createLayoutHealer({
  measure,
  requestFix,
  applyChanges,
  waitForHealer,
  getFiles,
  writeFiles,
  onStatus = () => {},
}) {
  let activeRun = null;
  // The run whose fix is being written and checked, if any.
  let fixingRun = null;
  // Problems the AI already tried to fix, so the next small edit does not pay for them again.
  const attempted = new Set();

  async function run() {
    const thisRun = {};
    activeRun = thisRun;
    const isCancelled = () => activeRun !== thisRun;
    const finish = (status) => {
      if (isCancelled()) return;
      activeRun = null;
      onStatus(status);
    };
    const check = async () => {
      const findings = await measure(isCancelled);
      return findings && groupProblems(findings, getFiles());
    };

    let before = null;
    let count = 0;
    try {
      onStatus({ state: "checking" });
      if (!(await waitForHealer()) || isCancelled()) return finish({ state: "clean" });
      const problems = await check();
      if (isCancelled()) return;
      count = problems?.length || 0;
      const fresh = (problems || []).filter((problem) => !attempted.has(problem.key));
      if (!fresh.length) return finish({ state: count ? "found" : "clean", count });

      onStatus({ state: "fixing", count });
      for (const problem of fresh) attempted.add(problem.key);
      before = getFiles();
      fixingRun = thisRun;
      await requestFix({ trace: describeProblems(fresh), isCancelled });
      if (isCancelled()) return;
      await applyChanges();
      const works = await waitForHealer();
      if (isCancelled()) return;
      const after = works ? await check() : null;
      if (isCancelled()) return;
      if (after && after.length < count) {
        return finish(after.length ? { state: "found", count: after.length } : { state: "fixed" });
      }
      await undo(before);
      finish({ state: "found", count });
    } catch {
      if (isCancelled()) return;
      if (before) await undo(before);
      finish({ state: count ? "found" : "clean", count });
    }
  }

  async function undo(before) {
    const old = new Map(before.map((file) => [file.path, file.content]));
    const changed = getFiles().filter((file) => old.has(file.path) && old.get(file.path) !== file.content);
    if (!changed.length) return;
    await writeFiles(changed.map((file) => ({ path: file.path, content: old.get(file.path) })));
    await applyChanges();
  }

  return {
    run,
    // Identifies the layout fix being written and checked, or null once it is kept, undone or cancelled.
    currentFix: () => (activeRun === fixingRun ? activeRun : null),
    cancel() {
      if (activeRun) onStatus({ state: "cancelled" });
      activeRun = null;
    },
  };
}
