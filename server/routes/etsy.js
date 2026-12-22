import { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { pool } from "../db/index.js";
import { beginAuthorization, completeAuthorization, connectedShops, syncAllConnectedShops, syncAllConnectedReceipts } from "../etsy/oauth.js";
import { requireAuth } from "../auth.js";

const router = Router();

router.post("/webhook", async (req, res) => {
  const secret = process.env.ETSY_WEBHOOK_SECRET || "";
  const webhookId = String(req.headers["webhook-id"] || "");
  const timestamp = String(req.headers["webhook-timestamp"] || "");
  const signatureHeader = String(req.headers["webhook-signature"] || "");
  if (!secret || !webhookId || !timestamp || !signatureHeader || !req.rawBody) {
    return res.status(secret ? 400 : 503).json({ error: "Etsy webhook is not configured or is missing signature data." });
  }
  const timestampSeconds = Number(timestamp);
  if (!Number.isFinite(timestampSeconds) || Math.abs(Date.now() / 1000 - timestampSeconds) > 300) {
    return res.status(401).json({ error: "Expired Etsy webhook." });
  }
  try {
    const encodedKey = secret.startsWith("whsec_") ? secret.slice(6) : secret;
    const signingKey = Buffer.from(encodedKey, "base64");
    if (!signingKey.length) return res.status(503).json({ error: "Invalid Etsy webhook secret." });
    const signedContent = webhookId + "." + timestamp + "." + req.rawBody.toString("utf8");
    const expected = createHmac("sha256", signingKey).update(signedContent).digest();
    const valid = signatureHeader.split(/\s+/).some(entry => {
      const signature = entry.startsWith("v1,") ? entry.slice(3) : entry;
      try {
        const supplied = Buffer.from(signature, "base64");
        return supplied.length === expected.length && timingSafeEqual(supplied, expected);
      } catch { return false; }
    });
    if (!valid) return res.status(401).json({ error: "Invalid Etsy webhook signature." });
    const eventType = String(req.body?.event_type || "");
    if (!["order.shipped", "order.delivered", "order.canceled"].includes(eventType)) return res.status(200).json({ ok: true, ignored: true });
    let resourceUrl;
    try { resourceUrl = new URL(String(req.body?.resource_url || "")); } catch { return res.status(400).json({ error: "Invalid Etsy resource URL." }); }
    if (!["api.etsy.com", "openapi.etsy.com"].includes(resourceUrl.hostname)) return res.status(400).json({ error: "Unexpected Etsy resource host." });
    const receiptMatch = resourceUrl.pathname.match(/\/receipts\/(\d+)\/?$/);
    const externalShopId = String(req.body?.shop_id || "");
    if (!receiptMatch || !/^\d+$/.test(externalShopId)) return res.status(400).json({ error: "Etsy order webhook is missing shop or receipt IDs." });
    const shop = await pool.query("SELECT id FROM shops WHERE platform='etsy' AND external_shop_id=$1", [externalShopId]);
    if (!shop.rowCount) return res.status(200).json({ ok: true, ignored: true });
    const status = eventType === "order.delivered" ? "delivered" : eventType === "order.shipped" ? "shipped" : "cancelled";
    await pool.query(
      "INSERT INTO orders(shop_id,external_order_id,status,sale_amount) VALUES($1,$2,$3,0) " +
      "ON CONFLICT(shop_id,external_order_id) DO UPDATE SET " +
      "status=CASE WHEN orders.status='cancelled' THEN orders.status " +
      "WHEN orders.status='delivered' AND EXCLUDED.status='shipped' THEN orders.status " +
      "ELSE EXCLUDED.status END, updated_at=NOW()",
      [shop.rows[0].id, receiptMatch[1], status]
    );
    return res.status(200).json({ ok: true });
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
    await completeAuthorization(code, state);
    res.redirect("/?etsy=connected");
  } catch (error) {
    console.error("Etsy OAuth callback failed:", error.message);
    res.redirect("/?etsy=failed");
  }
});

router.get("/connect", requireAuth, async (req, res) => {
  try {
    res.redirect(await beginAuthorization(req.user.id));
  } catch (error) {
    console.error("Etsy OAuth start failed:", error.message);
    res.status(503).json({ error: "Etsy connection is not configured" });
  }
});

router.post("/sync", requireAuth, async (req, res) => {
  try {
    res.json({ synced: await syncAllConnectedShops(req.user.id) });
  } catch (error) {
    console.error("Etsy listing sync failed:", error.message);
    res.status(502).json({ error: "Could not synchronize Etsy listings" });
  }
});
router.post("/orders/sync", requireAuth, async (req, res) => {
  try {
    res.json({ synced: await syncAllConnectedReceipts(req.user.id) });
  } catch (error) {
    console.error("Etsy order sync failed:", error.message);
    res.status(502).json({ error: error.message.includes("reconnected") ? error.message : "Could not synchronize Etsy orders" });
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




