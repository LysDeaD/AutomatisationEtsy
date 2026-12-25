import { Router } from "express";
import { authStatus, createFirstAccount, login, logout, registerAccount, requireAuth, requireSiteAdmin, requireApiActive, getSession } from "../auth.js";
import { checkDatabase } from "../db/index.js";
import { pool } from "../db/index.js";
import { logUserAction } from "../audit.js";
import catalogRouter from "./catalog.js";
import etsyRouter from "./etsy.js";
import { encryptSecret } from "../secrets.js";
import { buildDiscordEmbed, getDiscordAlertConfig, normalizeDiscordAlertSettings, parseDiscordWebhookUrl, saveDiscordAlertConfig } from "../discord.js";

const router = Router();

router.get("/auth/status", async (req, res) => {
  const session = getSession(req);
  if (session) {
    try {
      const result = await pool.query("SELECT is_site_admin FROM user_accounts WHERE id=$1 AND active=TRUE", [session.userId]);
      if (result.rowCount) return res.json({ authenticated: true, setupRequired: false, isSiteAdmin: result.rows[0].is_site_admin });
      res.clearCookie("dc_session", { httpOnly: true, sameSite: "strict", path: "/" });
    } catch (error) {
      console.error("Auth status account lookup failed:", error.message);
      return res.status(503).json({ authenticated: false, setupRequired: false, error: error.code === "42703" ? "Applique la migration 016_site_administrator.sql dans Neon." : "Database unavailable" });
    }
  }
  return authStatus(req, res);
});
router.post("/auth/setup", createFirstAccount);
router.post("/auth/register", registerAccount);
router.post("/auth/login", login);
router.post("/auth/logout", logout);
router.use("/etsy", etsyRouter);
router.use(requireAuth);

router.get("/site-admin/overview", requireSiteAdmin, async (_req, res) => {
  try {
    const [users, shops, orders, etsy, ali, etsyKeys] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE active)::int AS active, COUNT(*) FILTER (WHERE NOT active)::int AS disabled FROM user_accounts"),
      pool.query("SELECT COUNT(*)::int AS total FROM shops"),
      pool.query("SELECT COUNT(*)::int AS total FROM orders"),
      pool.query("SELECT COUNT(*)::int AS total FROM etsy_connections"),
      pool.query("SELECT COUNT(*)::int AS total FROM user_integrations WHERE provider='aliexpress'"),
      pool.query("SELECT COUNT(*)::int AS total FROM user_integrations WHERE provider='etsy'")
    ]);
    let uptimeRobot = { configured: false, status: "not_configured" };
    const uptimeKey = process.env.UPTIMEROBOT_API_KEY;
    if (uptimeKey) {
      try {
        const response = await fetch("https://api.uptimerobot.com/v3/monitors?limit=200", {
          headers: { Authorization: `Bearer ${uptimeKey}`, Accept: "application/json" },
          signal: AbortSignal.timeout(10_000)
        });
        if (!response.ok) throw new Error(`UptimeRobot HTTP ${response.status}`);
        const payload = await response.json();
        const monitors = Array.isArray(payload.data) ? payload.data : [];
        const statuses = { UP: ["En ligne", "ok"], STARTED: ["Actif", "ok"], DOWN: ["Hors ligne", "bad"], LOOKS_DOWN: ["À vérifier", "warn"], PAUSED: ["En pause", "neutral"] };
        const items = monitors.map(monitor => {
          const current = String(monitor.status || "UNKNOWN").toUpperCase();
          let safeUrl = "";
          try { const url = new URL(monitor.url); safeUrl = `${url.protocol}//${url.host}${url.pathname}`; } catch {}
          return { name: String(monitor.friendlyName || `Moniteur ${monitor.id}`).slice(0, 120), url: safeUrl, status: current, label: statuses[current]?.[0] || "État inconnu", tone: statuses[current]?.[1] || "neutral" };
        });
        uptimeRobot = { configured: true, status: "ok", monitors: items.length, up: items.filter(item => item.status === "UP" || item.status === "STARTED").length, down: items.filter(item => item.status === "DOWN" || item.status === "LOOKS_DOWN").length, paused: items.filter(item => item.status === "PAUSED").length, items };
      } catch (error) {
        console.error("UptimeRobot status read failed:", error.message);
        uptimeRobot = { configured: true, status: "unavailable", message: "Connexion impossible ou clé API refusée. Vérifie la clé en lecture seule et réessaie." };
      }
    }
    res.json({
      database: { status: "connected", name: process.env.PGDATABASE || "Neon PostgreSQL" },
      application: { status: "online", uptimeSeconds: Math.floor(process.uptime()), environment: process.env.NODE_ENV || "production" },
      users: users.rows[0], shops: shops.rows[0].total, orders: orders.rows[0].total,
      connectedEtsyShops: etsy.rows[0].total, configuredAliExpressAccounts: ali.rows[0].total, configuredEtsyKeys: etsyKeys.rows[0].total, uptimeRobot
    });
  } catch (error) {
    console.error("Site admin overview failed:", error.message);
    res.status(503).json({ error: "État global indisponible. Vérifie que toutes les migrations sont appliquées." });
  }
});
router.get("/site-admin/users", requireSiteAdmin, async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id,u.display_name,u.email,u.active,u.is_site_admin,u.api_paused,u.created_at,
        (SELECT COUNT(*)::int FROM shops s WHERE s.owner_user_id=u.id) AS shops,
        (SELECT COUNT(*)::int FROM shops s JOIN etsy_connections c ON c.shop_id=s.id WHERE s.owner_user_id=u.id) AS etsy_connected,
        EXISTS(SELECT 1 FROM user_integrations i WHERE i.user_account_id=u.id AND i.provider='aliexpress') AS aliexpress_configured,
        EXISTS(SELECT 1 FROM user_integrations i WHERE i.user_account_id=u.id AND i.provider='etsy') AS etsy_key_configured
      FROM user_accounts u ORDER BY u.id`);
    res.json(result.rows);
  } catch (error) {
    console.error("Site admin user list failed:", error.message);
    res.status(503).json({ error: "Liste des utilisateurs indisponible." });
  }
});
router.patch("/site-admin/users/:userId/active", requireSiteAdmin, async (req, res) => {
  const { userId } = req.params;
  const active = req.body?.active;
  if (!/^\d+$/.test(userId) || ![true, false].includes(active)) return res.status(400).json({ error: "Compte ou état invalide." });
  if (Number(userId) === req.user.id) return res.status(409).json({ error: "Tu ne peux pas désactiver ton propre compte administrateur." });
  try {
    const result = await pool.query(`UPDATE user_accounts SET active=$1,updated_at=NOW()
      WHERE id=$2 AND is_site_admin=FALSE RETURNING id,display_name,active`, [active, userId]);
    if (!result.rowCount) return res.status(404).json({ error: "Compte introuvable ou protégé (administrateur du site)." });
    try { await pool.query("INSERT INTO user_audit_log(user_account_id,action) VALUES($1,$2)", [req.user.id, `Compte ${result.rows[0].display_name} ${active ? "réactivé" : "désactivé"} par l’administrateur du site`]); }
    catch (auditError) { console.error("Site admin account audit write failed:", auditError.message); }
    res.json(result.rows[0]);
  } catch (error) {
    console.error("Site admin account update failed:", error.message);
    res.status(503).json({ error: "Modification du compte impossible." });
  }
});
router.get("/site-admin/audit", requireSiteAdmin, async (_req, res) => {
  try {
    const result = await pool.query(`SELECT l.created_at,l.action,u.display_name AS user,s.name AS shop_name
      FROM user_audit_log l LEFT JOIN user_accounts u ON u.id=l.user_account_id LEFT JOIN shops s ON s.id=l.shop_id
      ORDER BY l.id DESC LIMIT 200`);
    res.json(result.rows);
  } catch (error) {
    console.error("Site admin audit read failed:", error.message);
    res.status(503).json({ error: "Journal global indisponible." });
  }
});

router.get("/automation/api-pause", async (req, res) => {
  try {
    const result = await pool.query("SELECT api_paused FROM user_accounts WHERE id=$1 AND active=TRUE", [req.user.id]);
    if (!result.rowCount) return res.status(401).json({ error: "Compte indisponible." });
    res.json({ paused: result.rows[0].api_paused });
  } catch (error) {
    console.error("API pause status failed:", error.message);
    res.status(503).json({ error: error.code === "42703" ? "Applique la migration 014_user_api_pause.sql dans Neon." : "Impossible de lire l’état des connexions API." });
  }
});
router.post("/automation/api-pause", async (req, res) => {
  try {
    const result = await pool.query("UPDATE user_accounts SET api_paused=NOT api_paused,updated_at=NOW() WHERE id=$1 AND active=TRUE RETURNING api_paused", [req.user.id]);
    if (!result.rowCount) return res.status(401).json({ error: "Compte indisponible." });
    const paused = result.rows[0].api_paused;
    try { await pool.query("INSERT INTO user_audit_log(user_account_id,action) VALUES($1,$2)", [req.user.id, paused ? "Connexions Etsy et AliExpress mises en pause" : "Connexions Etsy et AliExpress reprises"]); }
    catch (error) { console.error("API pause audit write failed:", error.message); }
    res.json({ paused });
  } catch (error) {
    console.error("API pause toggle failed:", error.message);
    res.status(503).json({ error: error.code === "42703" ? "Applique la migration 014_user_api_pause.sql dans Neon." : "Impossible de modifier l’état des connexions API." });
  }
});

router.get("/integrations/aliexpress", async (req, res) => {
  try { const result=await pool.query("SELECT credentials_encrypted FROM user_integrations WHERE user_account_id=$1 AND provider='aliexpress'",[req.user.id]); res.json({configured:Boolean(result.rowCount)}); }
  catch(error){console.error("AliExpress settings read failed:",error.message);res.status(500).json({error:"Impossible de lire la configuration AliExpress"});}
});
router.put("/integrations/aliexpress", async (req, res) => {
  const {appKey,appSecret,accessToken}=req.body||{};
  if([appKey,appSecret,accessToken].some(value=>typeof value!=="string"||!value.trim()||value.length>10000)) return res.status(400).json({error:"Renseigne la clé, le secret et le jeton AliExpress."});
  try { const credentials_encrypted=encryptSecret(JSON.stringify({appKey:appKey.trim(),appSecret:appSecret.trim(),accessToken:accessToken.trim()})); await pool.query(`INSERT INTO user_integrations(user_account_id,provider,credentials_encrypted) VALUES($1,'aliexpress',$2) ON CONFLICT(user_account_id,provider) DO UPDATE SET credentials_encrypted=EXCLUDED.credentials_encrypted,updated_at=NOW()`,[req.user.id,credentials_encrypted]); await logUserAction(req.user.id,"Identifiants AliExpress enregistrés ou remplacés."); res.json({ok:true}); }
  catch(error){console.error("AliExpress settings save failed:",error.message);res.status(500).json({error:"Impossible d’enregistrer les identifiants chiffrés; vérifie la clé Render et la migration 007."});}
});
router.delete("/integrations/aliexpress", async (req,res)=>{try{const result=await pool.query("DELETE FROM user_integrations WHERE user_account_id=$1 AND provider='aliexpress'",[req.user.id]);if(result.rowCount)await logUserAction(req.user.id,"Identifiants AliExpress supprimés.");res.json({ok:true});}catch(error){console.error("AliExpress settings delete failed:",error.message);res.status(500).json({error:"Suppression impossible"});}});

router.get("/integrations/etsy", async (req, res) => {
  try { const result=await pool.query("SELECT credentials_encrypted FROM user_integrations WHERE user_account_id=$1 AND provider='etsy'",[req.user.id]); res.json({configured:Boolean(result.rowCount)}); }
  catch(error){console.error("Etsy key settings read failed:",error.message);res.status(500).json({error:"Impossible de lire la configuration de la clé API Etsy"});}
});
router.put("/integrations/etsy", async (req, res) => {
  const {keystring,sharedSecret,webhookSecret}=req.body||{};
  if([keystring,sharedSecret].some(value=>typeof value!=="string"||!value.trim()||value.length>10000)) return res.status(400).json({error:"Renseigne la clé API Etsy (keystring) et le shared secret de ton application Etsy."});
  if(webhookSecret!==undefined && webhookSecret!==""&&(typeof webhookSecret!=="string"||webhookSecret.length>10000)) return res.status(400).json({error:"Le secret de webhook Etsy n’est pas valide."});
  try { const credentials_encrypted=encryptSecret(JSON.stringify({keystring:keystring.trim(),sharedSecret:sharedSecret.trim(),webhookSecret:webhookSecret&&webhookSecret.trim()?webhookSecret.trim():null})); await pool.query(`INSERT INTO user_integrations(user_account_id,provider,credentials_encrypted) VALUES($1,'etsy',$2) ON CONFLICT(user_account_id,provider) DO UPDATE SET credentials_encrypted=EXCLUDED.credentials_encrypted,updated_at=NOW()`,[req.user.id,credentials_encrypted]); await logUserAction(req.user.id,"Clé API Etsy enregistrée ou remplacée."); res.json({ok:true}); }
  catch(error){console.error("Etsy key settings save failed:",error.message);res.status(error.code==="23514"?503:500).json({error:error.code==="23514"?"Applique la migration 025_etsy_user_credentials.sql dans Neon avant d’enregistrer la clé Etsy.":"Impossible d’enregistrer la clé chiffrée; vérifie USER_SECRETS_ENCRYPTION_KEY et la migration 007."});}
});
router.delete("/integrations/etsy", async (req,res)=>{try{const result=await pool.query("DELETE FROM user_integrations WHERE user_account_id=$1 AND provider='etsy'",[req.user.id]);if(result.rowCount)await logUserAction(req.user.id,"Clé API Etsy supprimée.");res.json({ok:true});}catch(error){console.error("Etsy key settings delete failed:",error.message);res.status(500).json({error:"Suppression impossible"});}});
router.get("/alerts/discord", async (req, res) => {
  try {
    const config = await getDiscordAlertConfig(req.user.id);
    const settings = config || normalizeDiscordAlertSettings();
    res.json({ configured: Boolean(config), enabled: Boolean(settings.enabled), events: settings.events, mentionUsers: settings.mentionUsers, mentionRole: settings.mentionRole, mentionUsersEnabled: settings.mentionUsersEnabled, mentionRoleEnabled: settings.mentionRoleEnabled, eventMentions: settings.eventMentions });
  } catch (error) {
    console.error("Discord alert settings read failed:", error.message);
    res.status(500).json({ error: "Impossible de lire la configuration Discord." });
  }
});
router.put("/alerts/discord", async (req, res) => {
  const webhookUrl = typeof req.body?.webhookUrl === "string" ? req.body.webhookUrl.trim() : "";
  const parsedUrl = webhookUrl ? parseDiscordWebhookUrl(webhookUrl) : null;
  if (webhookUrl && !parsedUrl) return res.status(400).json({ error: "Utilise l’URL HTTPS complète d’un webhook Discord." });
  const mentionUsers = Array.isArray(req.body?.mentionUsers) ? req.body.mentionUsers.map(value => String(value || "").trim()).filter(Boolean) : [];
  const mentionRole = String(req.body?.mentionRole || "").trim();
  if (mentionUsers.length > 3 || mentionUsers.some(value => !/^\d{17,20}$/.test(value)) || (mentionRole && !/^\d{17,20}$/.test(mentionRole))) {
    return res.status(400).json({ error: "Saisis au maximum 3 IDs utilisateur et 1 ID de rôle valides (17 à 20 chiffres)." });
  }
  try {
    const settings = await saveDiscordAlertConfig(req.user.id, webhookUrl, req.body || {});
    await logUserAction(req.user.id, `Configuration des alertes Discord ${settings.enabled ? "activée" : "désactivée"}.`);
    res.json({ ok: true, configured: true, ...settings });
  } catch (error) {
    const status = error.message.includes("Indique une URL") ? 400 : 500;
    console.error("Discord alert settings save failed:", error.code || "NO_DB_CODE", error.message);
    if (error.code === "23514") return res.status(503).json({ error: "Applique la migration 018_discord_alerts.sql dans Neon avant d’enregistrer le webhook." });
    if (String(error.message).includes("USER_SECRETS_ENCRYPTION_KEY")) return res.status(503).json({ error: "La clé USER_SECRETS_ENCRYPTION_KEY de Render est absente ou invalide. Vérifie qu’elle contient 32 octets encodés en base64url." });
    res.status(status).json({ error: status === 400 ? error.message : "Impossible d’enregistrer le webhook Discord." });
  }
});
router.delete("/alerts/discord", async (req, res) => {
  try {
    await pool.query("DELETE FROM user_integrations WHERE user_account_id=$1 AND provider='discord'", [req.user.id]);
    await logUserAction(req.user.id, "Configuration du webhook Discord supprimée.");
    res.json({ ok: true });
  } catch (error) {
    console.error("Discord alert settings delete failed:", error.message);
    res.status(500).json({ error: "Impossible de supprimer la configuration Discord." });
  }
});
router.post("/alerts/discord/test", async (req, res) => {
  const rawUrl = typeof req.body?.webhookUrl === "string" ? req.body.webhookUrl.trim() : "";
  const mentionUsers = Array.isArray(req.body?.mentionUsers) ? req.body.mentionUsers.map(value => String(value || "").trim()).filter(Boolean) : [];
  const mentionRole = String(req.body?.mentionRole || "").trim();
  if (mentionUsers.length > 3 || mentionUsers.some(value => !/^\d{17,20}$/.test(value)) || (mentionRole && !/^\d{17,20}$/.test(mentionRole))) {
    return res.status(400).json({ error: "Les IDs de mention doivent contenir entre 17 et 20 chiffres, avec 3 utilisateurs maximum." });
  }
  let webhook = rawUrl ? parseDiscordWebhookUrl(rawUrl) : null;
  if (rawUrl && !webhook) return res.status(400).json({ error: "Utilise l’URL complète d’un webhook Discord (discord.com/api/webhooks/…)." });
  if (!webhook) {
    try { webhook = (await getDiscordAlertConfig(req.user.id))?.webhookUrl || null; }
    catch (error) { console.error("Discord saved webhook read failed:", error.message); }
  }
  if (!webhook) return res.status(400).json({ error: "Enregistre un webhook Discord ou colle son URL avant le test." });
  webhook.searchParams.set("wait", "true");
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(mentionUsers.length || mentionRole ? {
          content: [...mentionUsers.map(id => `<@${id}>`), ...(mentionRole ? [`<@&${mentionRole}>`] : [])].join(" "),
          allowed_mentions: { parse: [], users: mentionUsers, roles: mentionRole ? [mentionRole] : [] }
        } : { allowed_mentions: { parse: [] } }),
        embeds: [buildDiscordEmbed("test", {
          title: "Webhook Discord opérationnel",
          description: "La connexion entre Automatisation Etsy et ce salon Discord fonctionne.",
          color: 0x5865f2
        })]
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("Discord webhook test failed:", response.status, detail.slice(0, 500));
      if (response.status === 429) {
        let retrySeconds = Number(response.headers.get("retry-after"));
        try {
          const payload = JSON.parse(detail);
          if (Number.isFinite(Number(payload.retry_after))) retrySeconds = Number(payload.retry_after);
        } catch {}
        const wait = Number.isFinite(retrySeconds) && retrySeconds > 0
          ? ` Réessaie dans environ ${Math.ceil(retrySeconds)} seconde(s).`
          : " Attends un peu avant de réessayer.";
        return res.status(429).json({ error: `Discord limite temporairement les envois.${wait}` });
      }
      return res.status(502).json({ error: response.status === 401 || response.status === 404 ? "Discord refuse ce webhook. Vérifie que l’URL est complète et toujours active." : `Discord a refusé le test (HTTP ${response.status}).` });
    }
    const message = await response.json().catch(() => null);
    await logUserAction(req.user.id, `Webhook Discord testé${mentionUsers.length||mentionRole?` avec ${mentionUsers.length} utilisateur(s) et ${mentionRole?"un rôle":"aucun rôle"}`:" sans mention"}.`);
    return res.json({ ok: true, messageId: message?.id || null, channelId: message?.channel_id || null });
  } catch (error) {
    console.error("Discord webhook test request failed:", error.message);
    return res.status(502).json({ error: "Impossible de joindre Discord. Vérifie l’URL et réessaie." });
  }
});
router.get("/audit", async (req,res)=>{try{const result=await pool.query("SELECT l.created_at,l.action,u.display_name AS user,s.name AS shop_name FROM user_audit_log l LEFT JOIN user_accounts u ON u.id=l.user_account_id LEFT JOIN shops s ON s.id=l.shop_id WHERE l.user_account_id=$1 ORDER BY l.id DESC LIMIT 500",[req.user.id]);res.json(result.rows);}catch(error){console.error("Audit read failed:",error.message);res.status(500).json({error:error.code==="42703"?"Applique la migration 015_audit_shop_reference.sql dans Neon.":"Journal indisponible; vérifie la migration 010."});}});

router.get("/health/db", async (_req, res) => {
  try {
    const database = await checkDatabase();
    res.status(200).json({ ok: true, database: database.database });
  } catch (error) {
    console.error("Database health check failed:", error.message);
    res.status(503).json({ ok: false, error: "Database unavailable" });
  }
});

router.use(catalogRouter);
router.get("/", (_req, res) => res.status(200).json({ message: "API prête" }));

export default router;
