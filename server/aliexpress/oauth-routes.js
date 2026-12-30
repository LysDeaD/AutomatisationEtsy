import { Router } from "express";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { pool } from "../db/index.js";
import { encryptSecret, decryptSecret } from "../secrets.js";
import { requireAuth } from "../auth.js";
import { logUserAction } from "../audit.js";

const router = Router();
const callbackUrl = req => process.env.ALIEXPRESS_REDIRECT_URI || `${req.protocol}://${req.get("host")}/api/integrations/aliexpress/callback`;
const hashState = value => createHash("sha256").update(value).digest("hex");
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
async function persistCredentials(userId, credentials) {
  await pool.query("INSERT INTO user_integrations(user_account_id,provider,credentials_encrypted) VALUES($1,$2,$3) ON CONFLICT(user_account_id,provider) DO UPDATE SET credentials_encrypted=EXCLUDED.credentials_encrypted,updated_at=NOW()", [userId, "aliexpress", encryptSecret(JSON.stringify(credentials))]);
}
export async function getAliExpressCredentials(userId) {
  const result = await pool.query("SELECT credentials_encrypted FROM user_integrations WHERE user_account_id=$1 AND provider='aliexpress'", [userId]);
  if (!result.rowCount) return null;
  let credentials;
  try { credentials = JSON.parse(decryptSecret(result.rows[0].credentials_encrypted)); }
  catch { throw new Error("La configuration AliExpress enregistrée est illisible. Enregistre à nouveau tes identifiants."); }
  if (credentials.accessToken && credentials.refreshToken && credentials.expiresAt && credentials.expiresAt < Date.now() + 1800000 && (!credentials.refreshExpiresAt || credentials.refreshExpiresAt > Date.now())) {
    const refreshed = await tokenRequest("auth/token/refresh", credentials, { refresh_token: credentials.refreshToken });
    credentials.accessToken = refreshed.access_token;
    credentials.refreshToken = refreshed.refresh_token || credentials.refreshToken;
    credentials.expiresAt = refreshed.expires_in ? Date.now() + Number(refreshed.expires_in) * 1000 : null;
    credentials.refreshExpiresAt = refreshed.refresh_expires_in ? Date.now() + Number(refreshed.refresh_expires_in) * 1000 : credentials.refreshExpiresAt;
    await persistCredentials(userId, credentials);
  }
  return credentials;
}

// OAuth callback: state is short-lived, single-use and bound to the account that initiated it.
router.get("/callback", async (req, res) => {
  const code = safeText(req.query.code);
  const state = safeText(req.query.state);
  if (!state || state.length > 500) return res.redirect("/?aliexpress=oauth-error");
  try {
    const consumed = await pool.query(
      "DELETE FROM aliexpress_oauth_states WHERE state_hash=$1 AND expires_at>NOW() RETURNING user_account_id",
      [hashState(state)]
    );
    if (!consumed.rowCount) return res.redirect("/?aliexpress=state-error");
    if (!code || code.length > 4096 || req.query.error) return res.redirect("/?aliexpress=denied");
    const userId = consumed.rows[0].user_account_id;
    const credentials = await getAliExpressCredentials(userId);
    if (!credentials?.appKey || !credentials?.appSecret) return res.redirect("/?aliexpress=config-error");
    const redirectUri = credentials.redirectUri || callbackUrl(req);
    let token;
    try { token = await tokenRequest("auth/token/create", credentials, { code }); }
    catch (error) { console.error("AliExpress OAuth token exchange failed:", error.message); return res.redirect("/?aliexpress=token-error"); }
    const saved = {
      ...credentials,
      accessToken: token.access_token,
      refreshToken: token.refresh_token || credentials.refreshToken || null,
      expiresAt: token.expires_in ? Date.now() + Number(token.expires_in) * 1000 : null,
      refreshExpiresAt: token.refresh_expires_in ? Date.now() + Number(token.refresh_expires_in) * 1000 : null,
      sellerId: token.seller_id || token.user_id || null,
      account: token.account || null
    };
    await persistCredentials(userId, saved);
    await logUserAction(userId, "Compte AliExpress autorisé via OAuth.");
    return res.redirect("/?aliexpress=connected");
  } catch (error) {
    console.error("AliExpress OAuth callback failed:", error.message);
    return res.redirect("/?aliexpress=oauth-error");
  }
});

router.use(requireAuth);
router.get("/", async (req, res) => {
  try {
    const credentials = await readIntegration(req.user.id);
    res.json({
      configured: Boolean(credentials?.appKey && credentials?.appSecret),
      authorized: Boolean(credentials?.accessToken),
      account: credentials?.account || null,
      sellerId: credentials?.sellerId || null,
      redirectUri: credentials?.redirectUri || callbackUrl(req),
      expiresAt: credentials?.expiresAt || null
    });
  } catch (error) { res.status(500).json({ error: error.message || "Configuration AliExpress indisponible." }); }
});

router.put("/", async (req, res) => {
  const appKey = safeText(req.body?.appKey);
  const appSecret = safeText(req.body?.appSecret);
  const redirectUri = safeText(req.body?.redirectUri) || callbackUrl(req);
  if (!appKey || !appSecret || appKey.length > 500 || appSecret.length > 2000) {
    return res.status(400).json({ error: "Renseigne l’App Key et l’App Secret AliExpress." });
  }
  let parsed;
  try { parsed = new URL(redirectUri); } catch { return res.status(400).json({ error: "URL de callback invalide." }); }
  if (parsed.protocol !== "https:" || parsed.href !== redirectUri) return res.status(400).json({ error: "L’URL de callback doit être une URL HTTPS valide." });
  try {
    const previous = await readIntegration(req.user.id);
    const sameApp = previous?.appKey === appKey && previous?.appSecret === appSecret;
    const saved = {
      appKey, appSecret, redirectUri,
      ...(sameApp ? { accessToken: previous.accessToken, refreshToken: previous.refreshToken, expiresAt: previous.expiresAt, refreshExpiresAt: previous.refreshExpiresAt, sellerId: previous.sellerId, account: previous.account } : {})
    };
    await pool.query(
      "INSERT INTO user_integrations(user_account_id,provider,credentials_encrypted) VALUES($1,'aliexpress',$2) ON CONFLICT(user_account_id,provider) DO UPDATE SET credentials_encrypted=EXCLUDED.credentials_encrypted,updated_at=NOW()",
      [req.user.id, encryptSecret(JSON.stringify(saved))]
    );
    await logUserAction(req.user.id, "Configuration de l’application AliExpress enregistrée.");
    res.json({ ok: true, redirectUri });
  } catch (error) {
    console.error("AliExpress OAuth config save failed:", error.message);
    res.status(500).json({ error: "Impossible d’enregistrer la configuration AliExpress chiffrée." });
  }
});

router.post("/oauth/start", async (req, res) => {
  try {
    const credentials = await readIntegration(req.user.id);
    if (!credentials?.appKey || !credentials?.appSecret) return res.status(400).json({ error: "Enregistre d’abord ton App Key et ton App Secret." });
    const state = randomBytes(32).toString("base64url");
    await pool.query("DELETE FROM aliexpress_oauth_states WHERE expires_at<NOW()");
    await pool.query(
      "INSERT INTO aliexpress_oauth_states(state_hash,user_account_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '10 minutes')",
      [hashState(state), req.user.id]
    );
    const url = new URL("https://api-sg.aliexpress.com/oauth/authorize");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", credentials.appKey);
    url.searchParams.set("redirect_uri", credentials.redirectUri || callbackUrl(req));
    url.searchParams.set("state", state);
    url.searchParams.set("force_auth", "true");
    res.json({ authorizationUrl: url.toString() });
  } catch (error) {
    console.error("AliExpress OAuth start failed:", error.message);
    res.status(500).json({ error: "Impossible de démarrer l’autorisation AliExpress." });
  }
});

router.delete("/", async (req, res) => {
  try {
    await pool.query("DELETE FROM user_integrations WHERE user_account_id=$1 AND provider='aliexpress'", [req.user.id]);
    await pool.query("DELETE FROM aliexpress_oauth_states WHERE user_account_id=$1", [req.user.id]);
    await logUserAction(req.user.id, "Configuration et autorisation AliExpress supprimées.");
    res.json({ ok: true });
  } catch (error) {
    console.error("AliExpress OAuth config delete failed:", error.message);
    res.status(500).json({ error: "Suppression de la configuration AliExpress impossible." });
  }
});

export default router;
