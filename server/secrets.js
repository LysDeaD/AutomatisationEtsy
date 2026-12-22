import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function masterKey() {
  const raw = process.env.USER_SECRETS_ENCRYPTION_KEY;
  if (!raw) throw new Error("USER_SECRETS_ENCRYPTION_KEY is missing from Render");
  const key = Buffer.from(raw, "base64url");
  if (key.length !== 32) throw new Error("USER_SECRETS_ENCRYPTION_KEY must be 32 random bytes encoded as base64url");
  return key;
}
export function encryptSecret(value) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", masterKey(), iv);
  const body = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map(part => part.toString("base64url")).join(".");
}
export function decryptSecret(value) {
  const parts = String(value).split(".");
  if (parts.length !== 3) throw new Error("Encrypted credential has an invalid format");
  const [iv, tag, body] = parts.map(part => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", masterKey(), iv); decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}
