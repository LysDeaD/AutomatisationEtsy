import { createHmac, timingSafeEqual } from "node:crypto";

const COOKIE_NAME = "dc_session";
const SESSION_SECONDS = 60 * 60 * 8;

function signature(value) {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must contain at least 32 characters");
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function getCookie(req, name) {
  const raw = req.headers.cookie || "";
  const entry = raw.split(";").map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : "";
}

export function isAuthenticated(req) {
  try {
    const token = getCookie(req, COOKIE_NAME);
    const [payload, suppliedSignature] = token.split(".");
    if (!payload || !suppliedSignature) return false;
    const expected = signature(payload);
    const a = Buffer.from(suppliedSignature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function login(req, res) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password || !process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32) {
    return res.status(503).json({ error: "Admin authentication is not configured" });
  }
  const supplied = Buffer.from(String(req.body?.password || ""));
  const expected = Buffer.from(password);
  const valid = supplied.length === expected.length && timingSafeEqual(supplied, expected);
  if (!valid) return res.status(401).json({ error: "Mot de passe incorrect" });

  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS })).toString("base64url");
  const token = `${payload}.${signature(payload)}`;
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: req.secure,
    sameSite: "strict",
    maxAge: SESSION_SECONDS * 1000,
    path: "/",
  });
  return res.json({ ok: true });
}

export function logout(_req, res) {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: "strict", path: "/" });
  return res.json({ ok: true });
}

export function requireAuth(req, res, next) {
  if (isAuthenticated(req)) return next();
  return res.status(401).json({ error: "Authentication required" });
}

