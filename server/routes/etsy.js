import { Router } from "express";
import { beginAuthorization, completeAuthorization, connectedShops, syncAllConnectedShops, syncAllConnectedReceipts } from "../etsy/oauth.js";
import { requireAuth } from "../auth.js";

const router = Router();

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




