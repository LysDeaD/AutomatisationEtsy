import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { pool } from "./db/index.js";

const scrypt = promisify(scryptCallback);
const COOKIE_NAME = "dc_session";
const SESSION_SECONDS = 60 * 60 * 8;
async function audit(userId, action) { try { await pool.query("INSERT INTO user_audit_log(user_account_id,action) VALUES($1,$2)",[userId,action]); } catch(error) { console.error("Audit write failed:",error.message); } }

function signature(value) {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must contain at least 32 characters");
  return createHmac("sha256", secret).update(value).digest("base64url");
}
function getCookie(req) {
  const entry = (req.headers.cookie || "").split(";").map(part => part.trim()).find(part => part.startsWith(`${COOKIE_NAME}=`));
  return entry ? decodeURIComponent(entry.slice(COOKIE_NAME.length + 1)) : "";
}
export function getSession(req) {
  try {
    const [payload, supplied] = getCookie(req).split(".");
    if (!payload || !supplied) return null;
    const expected = signature(payload), a = Buffer.from(supplied), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.exp > Math.floor(Date.now() / 1000) ? data : null;
  } catch { return null; }
}
export function isAuthenticated(req) { return Boolean(getSession(req)); }
function setSession(req, res, userId) {
  const payload = Buffer.from(JSON.stringify({ userId: Number(userId), exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS })).toString("base64url");
  res.cookie(COOKIE_NAME, `${payload}.${signature(payload)}`, { httpOnly: true, secure: req.secure, sameSite: "strict", maxAge: SESSION_SECONDS * 1000, path: "/" });
}
async function hashPassword(password) {
  const salt = randomBytes(16).toString("base64url");
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${Buffer.from(key).toString("base64url")}`;
}
async function verifyPassword(password, stored) {
  const [scheme, salt, encoded] = String(stored).split("$");
  if (scheme !== "scrypt" || !salt || !encoded) return false;
  const expected = Buffer.from(encoded, "base64url"), actual = Buffer.from(await scrypt(password, salt, expected.length));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export async function authStatus(_req, res) {
  try { const result = await pool.query("SELECT EXISTS(SELECT 1 FROM user_accounts) AS has_users"); res.json({ authenticated: false, setupRequired: !result.rows[0].has_users }); }
  catch (error) { console.error("Auth status failed:", error.message); res.status(503).json({ authenticated: false, setupRequired: false, error: "Database unavailable" }); }
}
export async function createFirstAccount(req, res) {
  const name = String(req.body?.name || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 256)
    return res.status(400).json({ error: "Indique un nom, un courriel valide et un mot de passe de 12 caractères minimum." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE user_accounts IN EXCLUSIVE MODE");
    const count = await client.query("SELECT COUNT(*)::int AS count FROM user_accounts");
    if (count.rows[0].count) { await client.query("ROLLBACK"); return res.status(409).json({ error: "Le compte initial existe déjà. Connecte-toi." }); }
    const result = await client.query("INSERT INTO user_accounts(email,display_name,password_hash,is_site_admin) VALUES($1,$2,$3,TRUE) RETURNING id", [email, name, await hashPassword(password)]);
    await client.query("COMMIT"); await audit(result.rows[0].id,"Compte créé"); setSession(req, res, result.rows[0].id); return res.status(201).json({ ok: true });
  } catch (error) { await client.query("ROLLBACK"); console.error("Initial account setup failed:", error.message); return res.status(500).json({ error: "Création du compte impossible" }); }
  finally { client.release(); }
}
export async function login(req, res) {
  const email = String(req.body?.email || "").trim().toLowerCase(), password = String(req.body?.password || "");
  try {
    const result = await pool.query("SELECT id,password_hash FROM user_accounts WHERE email=$1 AND active=TRUE", [email]);
    if (!result.rowCount || !(await verifyPassword(password, result.rows[0].password_hash))) return res.status(401).json({ error: "Courriel ou mot de passe incorrect" });
    await audit(result.rows[0].id,"Connexion réussie"); setSession(req, res, result.rows[0].id); return res.json({ ok: true });
  } catch (error) { console.error("Login failed:", error.message); return res.status(503).json({ error: "Connexion indisponible" }); }
}
export async function registerAccount(req, res) {
  const name=String(req.body?.name||"").trim(), email=String(req.body?.email||"").trim().toLowerCase(), password=String(req.body?.password||"");
  if(!name||name.length>120||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||password.length<12||password.length>256) return res.status(400).json({error:"Indique un nom, un courriel valide et un mot de passe de 12 caractères minimum."});
  try { const result=await pool.query("INSERT INTO user_accounts(email,display_name,password_hash) VALUES($1,$2,$3) RETURNING id",[email,name,await hashPassword(password)]); await audit(result.rows[0].id,"Compte créé"); setSession(req,res,result.rows[0].id); return res.status(201).json({ok:true}); }
  catch(error){ if(error.code==="23505")return res.status(409).json({error:"Un compte utilise déjà ce courriel."}); console.error("Account registration failed:",error.message); return res.status(503).json({error:"Création du compte impossible"}); }
}
export async function logout(req, res) { const session=getSession(req); if(session) await audit(session.userId,"Déconnexion"); res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: "strict", path: "/" }); return res.json({ ok: true }); }
export async function requireAuth(req, res, next) {
  const session = getSession(req);
  if (!session) return res.status(401).json({ error: "Authentication required" });
  try {
    const result = await pool.query("SELECT is_site_admin FROM user_accounts WHERE id=$1 AND active=TRUE", [session.userId]);
    if (!result.rowCount) return res.status(401).json({ error: "Ce compte est désactivé." });
    req.user = { id: Number(session.userId), isSiteAdmin: result.rows[0].is_site_admin };
    return next();
  } catch (error) {
    console.error("Authentication account check failed:", error.message);
    return res.status(503).json({ error: error.code === "42703" ? "Applique la migration 016_site_administrator.sql dans Neon." : "Vérification du compte indisponible." });
  }
}
export function requireSiteAdmin(req, res, next) {
  if (req.user?.isSiteAdmin) return next();
  return res.status(403).json({ error: "Accès réservé à l’administrateur du site." });
}
export async function requireApiActive(req, res, next) {
  try {
    const result = await pool.query("SELECT api_paused FROM user_accounts WHERE id=$1 AND active=TRUE", [req.user.id]);
    if (!result.rowCount) return res.status(401).json({ error: "Compte indisponible." });
    if (result.rows[0].api_paused) return res.status(423).json({ error: "Les connexions Etsy et AliExpress sont en pause pour ce compte.", paused: true });
    next();
  } catch (error) {
    console.error("API pause check failed:", error.message);
    res.status(503).json({ error: error.code === "42703" ? "Applique la migration 014_user_api_pause.sql dans Neon pour activer le contrôle des API." : "Impossible de vérifier l’état des connexions API." });
  }
}
