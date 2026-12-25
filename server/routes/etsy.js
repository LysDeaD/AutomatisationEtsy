import { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { beginAuthorization, completeAuthorization, connectedShops, syncAllConnectedShops, syncAllConnectedReceipts, processEtsyWebhook, etsyShopOwner, userEtsyWebhookSecret } from "../etsy/oauth.js";
import { requireAuth, requireApiActive } from "../auth.js";
import { logUserAction } from "../audit.js";
import { sendDiscordAlert } from "../discord.js";

const router = Router();

// userEtsyCredentials() throws these exact messages when this account has not
// pasted its own Etsy app key yet (or pasted an incomplete one). Surface them as-is
// instead of a generic sync-failed message, so an existing account whose Etsy
// connection pre-dates per-user keys understands exactly what to do.
function missingKeyMessage(error) {
  return /clé API Etsy/.test(error.message) ? error.message : null;
}

router.post("/webhook", async (req, res) => {
  // Each user's own Etsy app signs its webhooks with its own secret, set alongside
  // their keystring in Connexions API. The site-wide ETSY_WEBHOOK_SECRET(S) stay as a
  // fallback for accounts that have not set a per-account webhook secret yet.
  const ownerId = await etsyShopOwner(req.body?.shop_id).catch(() => null);
  const ownerSecret = ownerId ? await userEtsyWebhookSecret(ownerId) : null;
  const secrets = ownerSecret
    ? [ownerSecret]
    : [process.env.ETSY_WEBHOOK_SECRET, process.env.ETSY_WEBHOOK_SECRETS]
        .filter(Boolean).flatMap(value => String(value).split(",")).map(value => value.trim()).filter(Boolean);
  const webhookId = String(req.headers["webhook-id"] || "");
  const timestamp = String(req.headers["webhook-timestamp"] || "");
  const signatureHeader = String(req.headers["webhook-signature"] || "");
  if (!secrets.length || !webhookId || !timestamp || !signatureHeader || !req.rawBody) {
    return res.status(secrets.length ? 400 : 503).json({ error: "Etsy webhook is not configured or is missing signature data." });
  }
  const timestampSeconds = Number(timestamp);
  if (!Number.isFinite(timestampSeconds) || Math.abs(Date.now() / 1000 - timestampSeconds) > 300) {
    return res.status(401).json({ error: "Expired Etsy webhook." });
  }
  try {
    const signedContent = webhookId + "." + timestamp + "." + req.rawBody.toString("utf8");
    const suppliedSignatures = signatureHeader.split(/\s+/).map(entry => entry.startsWith("v1,") ? entry.slice(3) : entry);
    const valid = secrets.some(secret => {
      const encodedKey = secret.startsWith("whsec_") ? secret.slice(6) : secret;
      const signingKey = Buffer.from(encodedKey, "base64");
      if (!signingKey.length) return false;
      const expected = createHmac("sha256", signingKey).update(signedContent).digest();
      return suppliedSignatures.some(signature => {
        try {
          const supplied = Buffer.from(signature, "base64");
          return supplied.length === expected.length && timingSafeEqual(supplied, expected);
        } catch { return false; }
      });
    });
    if (!valid) return res.status(401).json({ error: "Invalid Etsy webhook signature." });
    return res.status(200).json(await processEtsyWebhook(req.body));
  } catch (error) {
    console.error("Etsy webhook processing failed:", error.message);
    return res.status(500).json({ error: "Could not process Etsy webhook." });
  }
});

// Etsy redirects here from another site, so this callback validates its one-time OAuth state
// instead of relying on the admin session cookie.
router.get("/callback", async (req, res) => {
  if (req.query.error) return res.redirect("/?etsy=denied");
  const code = String(req.query.code || "");
  const state = String(req.query.state || "");
  if (!code || !state) return res.status(400).send("Etsy authorization response is incomplete.");
  try {
    const shopIds = await completeAuthorization(code, state);
    res.redirect(`/?etsy=connected&shop=${encodeURIComponent(shopIds[0])}`);
  } catch (error) {
    console.error("Etsy OAuth callback failed:", error.message);
    res.redirect("/?etsy=failed");
  }
});

router.get("/connect", requireAuth, requireApiActive, async (req, res) => {
  try {
    res.redirect(await beginAuthorization(req.user.id));
  } catch (error) {
    console.error("Etsy OAuth start failed:", error.message);
    // Most common cause: this account has not pasted its own Etsy app keystring and
    // shared secret yet. Send them back to the app instead of a bare JSON error page.
    res.redirect("/?etsy=key-missing");
  }
});

router.post("/sync", requireAuth, requireApiActive, async (req, res) => {
  try {
    const synced = await syncAllConnectedShops(req.user.id);
    for (const shop of synced) await logUserAction(req.user.id, `Synchronisation Etsy terminée : ${shop.listings} annonce(s) importée(s)/actualisée(s).`, shop.shopId);
    res.json({ synced });
  } catch (error) {
    console.error("Etsy listing sync failed:", error.message);
    const keyMessage = missingKeyMessage(error);
    await logUserAction(req.user.id, keyMessage ? `Échec de la synchronisation des annonces Etsy : ${keyMessage}` : "Échec de la synchronisation des annonces Etsy.");
    if (!keyMessage) await sendDiscordAlert(req.user.id, "errors", { title: "Échec de synchronisation des annonces Etsy", description: "La synchronisation des annonces a échoué. Ouvre l’application pour consulter l’erreur et relancer l’opération.", color: 0xed4245 });
    res.status(keyMessage ? 409 : 502).json({ error: keyMessage || "Could not synchronize Etsy listings" });
  }
});
router.post("/orders/sync", requireAuth, requireApiActive, async (req, res) => {
  try {
    const synced = await syncAllConnectedReceipts(req.user.id);
    for (const shop of synced) await logUserAction(req.user.id, `Synchronisation Etsy terminée : ${shop.orders} commande(s) importée(s)/actualisée(s).`, shop.shopId);
    res.json({ synced });
  } catch (error) {
    console.error("Etsy order sync failed:", error.message);
    const keyMessage = missingKeyMessage(error);
    await logUserAction(req.user.id, keyMessage ? `Échec de la synchronisation des commandes Etsy : ${keyMessage}` : "Échec de la synchronisation des commandes Etsy.");
    if (!keyMessage) await sendDiscordAlert(req.user.id, "errors", { title: "Échec de synchronisation des commandes Etsy", description: "La synchronisation des commandes a échoué. Ouvre l’application pour consulter l’erreur et relancer l’opération.", color: 0xed4245 });
    res.status(keyMessage ? 409 : 502).json({ error: keyMessage || (error.message.includes("reconnected") ? error.message : "Could not synchronize Etsy orders") });
  }
});
router.get("/status", requireAuth, async (req, res) => {
  try {
    res.json({ connected: await connectedShops(req.user.id) });
  } catch (error) {
    console.error("Etsy connection status failed:", error.message);
    res.status(503).json({ error: "Etsy connection is not ready; apply migration 002" });
  }
});

export default router;




