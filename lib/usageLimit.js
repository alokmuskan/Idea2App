// A daily limit of AI tokens per person, so visitors cannot use up the server's AI quota.
// It applies when GitHub login is on; without login there is only the owner of this computer.
import { getLoginMode } from "./auth.js";
import { databaseUsageStore, isSupabaseConfigured } from "./supabase.js";

const DEFAULT_TOKENS_PER_USER = 100000;
// Set aside for the answer, on top of the size of the request. Corrected when the answer is complete.
const ANSWER_TOKENS = 4000;
const CHARS_PER_TOKEN = 4;
const EVERYONE = "*";

// Used without Supabase: counts are lost on a restart and not shared between servers.
// Kept on globalThis because Next.js can load this module once per route.
const counts = (globalThis.__idea2appUsage ||= new Map());
const memoryUsageStore = {
  async reserve({ ownerId, day, tokens, limit, totalLimit }) {
    for (const key of counts.keys()) if (!key.startsWith(day)) counts.delete(key);
    const used = (owner) => counts.get(`${day} ${owner}`) || 0;
    if (used(ownerId) + tokens > limit) return "user";
    if (totalLimit !== null && used(EVERYONE) + tokens > totalLimit) return "total";
    for (const owner of [ownerId, EVERYONE]) counts.set(`${day} ${owner}`, used(owner) + tokens);
    return "ok";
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
  if (reason === "user") {
    const used = await getStore().read({ ownerId: user.id, day });
    const format = (count) => count.toLocaleString("en-US");
    error =
      `You have used ${format(used)} of your ${format(limits.perUser)} AI tokens for today, ` +
      `which leaves too few for this request. ${describeReset()}`;
  }
  return { rejected: Response.json({ error, code: "usage_limit" }, { status: 429 }) };
}

/**
 * Call before spending AI tokens. requestChars: the size of the request.
 * Returns { rejected: Response } or { finish }; call finish({ tokens, unknown }) once afterwards.
 */
export async function startUsage(user, requestChars) {
  const limits = getLimits();
  if (!limits) return { finish: async () => {} };
  const store = getStore();
  const day = today();
  const reserved = Math.ceil(requestChars / CHARS_PER_TOKEN) + ANSWER_TOKENS;
  try {
    const result = await store.reserve({
      ownerId: user.id,
      day,
      tokens: reserved,
      limit: limits.perUser,
      totalLimit: limits.total,
    });
    if (result !== "ok") return await refuse(user, day, result, limits);
  } catch (error) {
    // Without a working count there is no limit, so do not spend anything.
    console.error("Could not check the AI usage:", error.message);
    return {
      rejected: Response.json({ error: `Could not check your AI usage. ${error.message}` }, { status: 503 }),
    };
  }
  return {
    async finish({ tokens, unknown }) {
      const actual = unknown ? Math.max(tokens, reserved) : tokens;
      if (actual === reserved) return;
      try {
        await store.adjust({ ownerId: user.id, day, tokens: actual - reserved });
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
