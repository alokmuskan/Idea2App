// A daily limit of AI tokens per person, so visitors cannot use up the server's AI quota.
// It applies when GitHub login is on; without login there is only the owner of this computer.
import { getLoginMode } from "./auth.js";
import { databaseUsageStore, isSupabaseConfigured } from "./supabase.js";
import { estimateImages, estimateTokens } from "./usageLog.js";

const DEFAULT_TOKENS_PER_USER = 100000;
// The instructions the server adds to a request.
const INSTRUCTION_TOKENS = 2000;
// A request needs room for at least a small answer. It gets room for a full app and a plan if that
// much is left, and the AI may not write more than it got. The rest is given back afterwards.
const MIN_ANSWER_TOKENS = 4000;
const MAX_ANSWER_TOKENS = 40000;
const EVERYONE = "*";

// Used without Supabase: counts are lost on a restart and not shared between servers.
// Kept on globalThis because Next.js can load this module once per route.
const counts = (globalThis.__idea2appUsage ||= new Map());
const memoryUsageStore = {
  async reserve({ ownerId, day, min, max, limit, totalLimit }) {
    for (const key of counts.keys()) if (!key.startsWith(day)) counts.delete(key);
    const used = (owner) => counts.get(`${day} ${owner}`) || 0;
    const userLeft = limit - used(ownerId);
    const totalLeft = totalLimit === null ? Infinity : totalLimit - used(EVERYONE);
    if (userLeft < min) return -1;
    if (totalLeft < min) return -2;
    const granted = Math.min(max, userLeft, totalLeft);
    for (const owner of [ownerId, EVERYONE]) counts.set(`${day} ${owner}`, used(owner) + granted);
    return granted;
  },
  async adjust({ ownerId, day, tokens }) {
    for (const key of [`${day} ${ownerId}`, `${day} ${EVERYONE}`]) {
      if (counts.has(key)) counts.set(key, Math.max(0, counts.get(key) + tokens));
    }
  },
  read: async ({ ownerId, day }) => counts.get(`${day} ${ownerId}`) || 0,
};

const getStore = () => (isSupabaseConfigured() ? databaseUsageStore : memoryUsageStore);

// Anything that is not a whole number counts as not set, so a typing mistake cannot lift the limit.
function readLimit(name, fallback) {
  const value = (process.env[name] || "").trim();
  return /^\d+$/.test(value) ? Number(value) : fallback;
}

// null when there is no limit. 0 turns the limit per person off.
function getLimits() {
  if (getLoginMode() === "off") return null;
  const perUser = readLimit("AI_DAILY_TOKENS_PER_USER", DEFAULT_TOKENS_PER_USER);
  const total = readLimit("AI_DAILY_TOKENS_TOTAL", 0);
  if (!perUser && !total) return null;
  return { perUser: perUser || Number.MAX_SAFE_INTEGER, total: total || null };
}

const today = () => new Date().toISOString().slice(0, 10);

function nextReset() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

function describeReset() {
  const minutes = Math.ceil((nextReset() - Date.now()) / 60000);
  const [count, unit] = minutes < 90 ? [minutes, "minute"] : [Math.round(minutes / 60), "hour"];
  return `Try again in ${count} ${unit}${count === 1 ? "" : "s"}.`;
}

async function refuse(user, day, reason, limits) {
  let error = `This site has reached its AI limit for today. ${describeReset()}`;
  if (reason === -1) {
    const used = await getStore().read({ ownerId: user.id, day });
    const format = (count) => count.toLocaleString("en-US");
    error =
      `You have used ${format(used)} of your ${format(limits.perUser)} AI tokens for today, ` +
      `which leaves too few for this request. ${describeReset()}`;
  }
  return { rejected: Response.json({ error, code: "usage_limit" }, { status: 429 }) };
}

/**
 * Call before spending AI tokens. requestText: the body of the request. images: how many it contains, which
 * must not be part of requestText.
 * Returns { rejected: Response } or { budget, finish }: the most tokens the request may use, or null
 * without a limit, and finish(tokens) to call with what it really used.
 */
export async function startUsage(user, requestText, { images = 0 } = {}) {
  const limits = getLimits();
  if (!limits) return { budget: null, finish: async () => {} };
  const store = getStore();
  const day = today();
  const requestTokens = estimateTokens(requestText) + estimateImages(images) + INSTRUCTION_TOKENS;
  let budget = 0;
  try {
    budget = await store.reserve({
      ownerId: user.id,
      day,
      min: requestTokens + MIN_ANSWER_TOKENS,
      // Planning sends the request a second time.
      max: 2 * requestTokens + MAX_ANSWER_TOKENS,
      limit: limits.perUser,
      totalLimit: limits.total,
    });
    if (budget < 0) return await refuse(user, day, budget, limits);
  } catch (error) {
    // Without a working count there is no limit, so do not spend anything.
    console.error("Could not check the AI usage:", error.message);
    return {
      rejected: Response.json({ error: `Could not check your AI usage. ${error.message}` }, { status: 503 }),
    };
  }
  let finished = false;
  return {
    budget,
    async finish(tokens) {
      // A second refund would lift the limit.
      if (finished) return;
      finished = true;
      if (tokens === budget) return;
      try {
        await store.adjust({ ownerId: user.id, day, tokens: tokens - budget });
      } catch (error) {
        console.error("Could not record the AI usage:", error.message);
      }
    },
  };
}

// For the display in the builder: { limit: null } or { limit, used, resetsAt }.
export async function getUsage(user) {
  const limits = getLimits();
  if (!limits || limits.perUser === Number.MAX_SAFE_INTEGER) return { limit: null };
  const used = await getStore().read({ ownerId: user.id, day: today() });
  return { limit: limits.perUser, used, resetsAt: nextReset().toISOString() };
}
