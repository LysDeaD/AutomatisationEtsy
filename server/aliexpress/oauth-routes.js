import { Router } from "express";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { pool } from "../db/index.js";
import { encryptSecret, decryptSecret } from "../secrets.js";
import { requireAuth, requireApiActive } from "../auth.js";
import { logUserAction } from "../audit.js";
import { describeAliOAuthStartError } from "./oauth-diagnostics.js";
import { getAliExpressAppConfig, userAliExpressTokens, sanitizeAliExpressRecord } from "./app-config.js";

const router = Router();
const hashState = (state, appKey) => createHash("sha256").update(state + ":" + appKey).digest("hex");
const safeText = value => typeof value === "string" ? value.trim() : "";

async function tokenRequest(apiMethod, credentials, values) {
  const params = { app_key: credentials.appKey, timestamp: String(Date.now()), sign_method: "sha256", ...values };
  const source = "/" + apiMethod + Object.keys(params).sort().map(key => key + params[key]).join("");
  params.sign = createHmac("sha256", credentials.appSecret).update(source, "utf8").digest("hex").toUpperCase();
  const url = new URL("https://api-sg.aliexpress.com/rest/" + apiMethod);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15000) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("AliExpress token endpoint HTTP " + response.status);
  const data = payload?.aliexpress_top_auth_token_create_response?.token_result || payload?.aliexpress_top_auth_token_refresh_response?.token_result || payload?.data || payload?.result || payload;
  if (String(data?.code ?? "0") !== "0" || !data?.access_token) throw new Error(data?.msg || data?.message || data?.sub_msg || "AliExpress n’a pas retourné de jeton d’accès.");
  return data;
}

async function persistTokens(userId, appKey, tokens) {
  // Never store the shared application secret in the user integration.
  const record = { appKey, ...userAliExpressTokens({ ...tokens, appKey }, { appKey }) };
  await pool.query("INSERT INTO user_integrations(user_account_id,provider,credentials_encrypted) VALUES($1,'aliexpress',$2) ON CONFLICT(user_account_id,provider) DO UPDATE SET credentials_encrypted=EXCLUDED.credentials_encrypted,updated_at=NOW()",
    [userId, encryptSecret(JSON.stringify(record))]);
}
async function readTokens(userId, app) {
  if (!app) return null;
  const result = await pool.query("SELECT credentials_encrypted FROM user_integrations WHERE user_account_id=$1 AND provider='aliexpress'", [userId]);
  if (!result.rowCount) return null;
  let record;
  try { record = JSON.parse(decryptSecret(result.rows[0].credentials_encrypted)); }
  catch { throw new Error("La connexion AliExpress enregistrée est illisible. Déconnecte puis autorise ton compte."); }
  if (record?.appSecret) {
    // Remove the old per-user application secret without overwriting a concurrent reconnect.
    await pool.query("UPDATE user_integrations SET credentials_encrypted=$1,updated_at=NOW() WHERE user_account_id=$2 AND provider='aliexpress' AND credentials_encrypted=$3",
      [encryptSecret(JSON.stringify(sanitizeAliExpressRecord(record))), userId, result.rows[0].credentials_encrypted]);
  }
  // Existing per-user records are usable only if they belong to the shared app.
  return userAliExpressTokens(record, app);
}
export async function getAliExpressCredentials(userId) {
  const app = getAliExpressAppConfig();
  const tokens = await readTokens(userId, app);
  if (!app || !tokens) return null;
  if (tokens.expiresAt && tokens.expiresAt < Date.now() + 1800000 &&
      tokens.refreshToken && (!tokens.refreshExpiresAt || tokens.refreshExpiresAt > Date.now())) {
    const refreshed = await tokenRequest("auth/token/refresh", app, { refresh_token: tokens.refreshToken });
    tokens.accessToken = refreshed.access_token;
    tokens.refreshToken = refreshed.refresh_token || tokens.refreshToken;
    tokens.expiresAt = refreshed.expires_in ? Date.now() + Number(refreshed.expires_in) * 1000 : null;
    tokens.refreshExpiresAt = refreshed.refresh_expires_in ? Date.now() + Number(refreshed.refresh_expires_in) * 1000 : tokens.refreshExpiresAt;
    await persistTokens(userId, app.appKey, tokens);
  } else if (tokens.expiresAt && tokens.expiresAt <= Date.now()) {
    throw new Error("Autorise à nouveau ton compte AliExpress, son jeton a expiré.");
  }
  return { ...app, ...tokens };
}

// The OAuth state is single-use, tied to the user and the current application.
router.get("/callback", async (req, res) => {
  const app = getAliExpressAppConfig();
  const code = safeText(req.query.code), state = safeText(req.query.state);
  if (!app || !state || state.length > 500) return res.redirect("/?aliexpress=oauth-error");
  try {
    const consumed = await pool.query("DELETE FROM aliexpress_oauth_states WHERE state_hash=$1 AND expires_at>NOW() RETURNING user_account_id", [hashState(state, app.appKey)]);
    if (!consumed.rowCount) return res.redirect("/?aliexpress=state-error");
    if (!code || code.length > 4096 || req.query.error) return res.redirect("/?aliexpress=denied");
    const userId = consumed.rows[0].user_account_id;
    const token = await tokenRequest("auth/token/create", app, { code });
    await persistTokens(userId, app.appKey, {
      accessToken: token.access_token, refreshToken: token.refresh_token || null,
      expiresAt: token.expires_in ? Date.now() + Number(token.expires_in) * 1000 : null,
      refreshExpiresAt: token.refresh_expires_in ? Date.now() + Number(token.refresh_expires_in) * 1000 : null,
      sellerId: token.seller_id || token.user_id || null, account: token.account || null
    });
    await logUserAction(userId, "Compte AliExpress autorisé via OAuth.");
    return res.redirect("/?aliexpress=connected");
  } catch {
    console.error("AliExpress OAuth callback failed.");
    return res.redirect("/?aliexpress=oauth-error");
  }
});

router.use(requireAuth);
router.get("/", async (req, res) => {
  try {
    const app = getAliExpressAppConfig(), tokens = await readTokens(req.user.id, app);
    const expired = tokens?.expiresAt && tokens.expiresAt <= Date.now() &&
      (!tokens.refreshToken || (tokens.refreshExpiresAt && tokens.refreshExpiresAt <= Date.now()));
    res.json({ configured: Boolean(app), authorized: Boolean(tokens && !expired),
      account: tokens?.account || null, redirectUri: app?.redirectUri || null, expiresAt: tokens?.expiresAt || null });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

router.post("/oauth/start", requireApiActive, async (req, res) => {
  const app = getAliExpressAppConfig();
  if (!app) return res.status(503).json({ error: "Configure ALIEXPRESS_APP_KEY, ALIEXPRESS_APP_SECRET et ALIEXPRESS_REDIRECT_URI sur Render." });
  try {
    const state = randomBytes(32).toString("base64url");
    await pool.query("DELETE FROM aliexpress_oauth_states WHERE expires_at<NOW()");
    await pool.query("INSERT INTO aliexpress_oauth_states(state_hash,user_account_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '10 minutes')", [hashState(state, app.appKey), req.user.id]);
    const url = new URL("https://api-sg.aliexpress.com/oauth/authorize");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", app.appKey);
    url.searchParams.set("redirect_uri", app.redirectUri);
    url.searchParams.set("state", state);
    url.searchParams.set("force_auth", "true");
    res.json({ authorizationUrl: url.toString() });
  } catch (error) {
    console.error("AliExpress OAuth start failed:", String(error?.code || "unknown"));
    res.status(503).json(describeAliOAuthStartError(error));
  }
});

router.delete("/", async (req, res) => {
  try {
    await pool.query("DELETE FROM user_integrations WHERE user_account_id=$1 AND provider='aliexpress'", [req.user.id]);
    await pool.query("DELETE FROM aliexpress_oauth_states WHERE user_account_id=$1", [req.user.id]);
    await logUserAction(req.user.id, "Compte AliExpress déconnecté.");
    res.json({ ok: true });
  } catch { res.status(503).json({ error: "Déconnexion AliExpress impossible." }); }
});

export default router;
