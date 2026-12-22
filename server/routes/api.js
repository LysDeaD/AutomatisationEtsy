import { Router } from "express";
import { authStatus, createFirstAccount, login, logout, registerAccount, requireAuth, requireApiActive, getSession } from "../auth.js";
import { checkDatabase } from "../db/index.js";
import { pool } from "../db/index.js";
import catalogRouter from "./catalog.js";
import etsyRouter from "./etsy.js";
import { encryptSecret, decryptSecret } from "../secrets.js";

const router = Router();

router.get("/auth/status", async (req, res) => { const session = getSession(req); if (session) return res.json({ authenticated: true, setupRequired: false }); return authStatus(req, res); });
router.post("/auth/setup", createFirstAccount);
router.post("/auth/register", registerAccount);
router.post("/auth/login", login);
router.post("/auth/logout", logout);
router.use("/etsy", etsyRouter);
router.use(requireAuth);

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
  try { const credentials_encrypted=encryptSecret(JSON.stringify({appKey:appKey.trim(),appSecret:appSecret.trim(),accessToken:accessToken.trim()})); await pool.query(`INSERT INTO user_integrations(user_account_id,provider,credentials_encrypted) VALUES($1,'aliexpress',$2) ON CONFLICT(user_account_id,provider) DO UPDATE SET credentials_encrypted=EXCLUDED.credentials_encrypted,updated_at=NOW()`,[req.user.id,credentials_encrypted]); res.json({ok:true}); }
  catch(error){console.error("AliExpress settings save failed:",error.message);res.status(500).json({error:"Impossible d’enregistrer les identifiants chiffrés; vérifie la clé Render et la migration 007."});}
});
router.delete("/integrations/aliexpress", async (req,res)=>{try{await pool.query("DELETE FROM user_integrations WHERE user_account_id=$1 AND provider='aliexpress'",[req.user.id]);res.json({ok:true});}catch(error){console.error("AliExpress settings delete failed:",error.message);res.status(500).json({error:"Suppression impossible"});}});
router.post("/alerts/discord/test", async (req, res) => {
  const rawUrl = typeof req.body?.webhookUrl === "string" ? req.body.webhookUrl.trim() : "";
  let webhook;
  try { webhook = new URL(rawUrl); }
  catch { return res.status(400).json({ error: "URL de webhook Discord invalide." }); }
  if (webhook.protocol !== "https:" || !["discord.com", "discordapp.com"].includes(webhook.hostname) || !/^\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+\/?$/.test(webhook.pathname)) {
    return res.status(400).json({ error: "Utilise l’URL complète d’un webhook Discord (discord.com/api/webhooks/…)." });
  }
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: `✅ Test du webhook Discord depuis Automatisation Etsy · ${new Date().toLocaleString("fr-FR")}` }),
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
    return res.json({ ok: true });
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
