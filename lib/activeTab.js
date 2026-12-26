// Lets one tab at a time use the builder. All tabs share one project in localStorage, so a second
// tab, or one left open after signing out, would overwrite it with its own copy.
const KEY = "builder:activeTab";
const TAKE_OVER_KEY = "builder:takeOver";
const LOCK = "idea2app-builder";
// After a reload, the lock of the previous page can take a moment to be released.
const LOCK_WAIT_MS = 1000;

const tabId = globalThis.crypto.randomUUID();
let claim = null;
let lost = false;
let releaseLock = () => {};
const lostListeners = new Set();

function lose() {
  if (lost) return;
  lost = true;
  releaseLock();
  for (const listener of lostListeners) listener();
}

// Check this right before writing the project to the browser.
export function isActiveTab() {
  return !lost && window.localStorage.getItem(KEY) === tabId;
}

// The browser frees the lock when a tab closes or crashes. Resolves to whether this tab got it.
function acquireLock(takeOver) {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    const options = takeOver ? { steal: true } : { signal: AbortSignal.timeout(LOCK_WAIT_MS) };
    navigator.locks
      .request(LOCK, options, () => {
        resolve(true);
        return new Promise((release) => {
          releaseLock = release;
        });
      })
      .catch(() => {
        // Another tab has the lock, or just took it over.
        resolve(false);
        lose();
      });
  });
}

async function acquire() {
  const takeOver = sessionStorage.getItem(TAKE_OVER_KEY) === "1";
  sessionStorage.removeItem(TAKE_OVER_KEY);
  if (!(await acquireLock(takeOver))) return false;
  localStorage.setItem(KEY, tabId);
  const check = () => isActiveTab() || lose();
  window.addEventListener("storage", check);
  // Browsers can bring back a page without telling it what changed meanwhile.
  window.addEventListener("pageshow", check);
  return true;
}

// Call before reading the project. Resolves to false if another tab is using the builder.
export async function claimTab() {
  claim ||= acquire();
  return (await claim) && isActiveTab();
}

// Reloads, so this tab starts from the latest saved project instead of its old copy.
export function takeOverTab() {
  sessionStorage.setItem(TAKE_OVER_KEY, "1");
  window.location.reload();
}

// Part of closing a project: whichever tab had it open must stop saving it.
export function endActiveTab() {
  localStorage.removeItem(KEY);
}

export function onTabLost(listener) {
  lostListeners.add(listener);
  return () => lostListeners.delete(listener);
}
