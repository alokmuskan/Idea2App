// Encrypted cookies: readable and changeable only by this server.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const encryptionKey = () => createHash("sha256").update(process.env.SESSION_SECRET).digest();

// The cookie name is authenticated too, so one kind of cookie cannot stand in for another.
export function sealCookie(name, data, { maxAge, path = "/", secure }) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv).setAAD(Buffer.from(name));
  const payload = JSON.stringify({ ...data, expiresAt: Date.now() + maxAge * 1000 });
  const body = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
  const value = Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
  return serializeCookie(name, value, { maxAge, path, secure });
}

export function clearCookie(name, { path = "/", secure }) {
  return serializeCookie(name, "", { maxAge: 0, path, secure });
}

function serializeCookie(name, value, { maxAge, path, secure }) {
  const flags = `Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
  return `${name}=${value}; ${flags}`;
}

// Returns null when the cookie is missing, expired or has been tampered with.
export function openCookie(req, name) {
  const value = (req.headers.get("cookie") || "")
    .split(/;\s*/)
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  if (!value) return null;
  try {
    const raw = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), raw.subarray(0, 12), {
      authTagLength: 16,
    })
      .setAAD(Buffer.from(name))
      .setAuthTag(raw.subarray(12, 28));
    const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    const data = JSON.parse(text);
    return data.expiresAt > Date.now() ? data : null;
  } catch {
    return null;
  }
}
