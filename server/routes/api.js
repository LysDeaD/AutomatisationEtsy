import { Router } from "express";
import { authStatus, createFirstAccount, login, logout, registerAccount, requireAuth, getSession } from "../auth.js";
import { checkDatabase } from "../db/index.js";
import catalogRouter from "./catalog.js";
import etsyRouter from "./etsy.js";

const router = Router();

router.get("/auth/status", async (req, res) => { const session = getSession(req); if (session) return res.json({ authenticated: true, setupRequired: false }); return authStatus(req, res); });
router.post("/auth/setup", createFirstAccount);
router.post("/auth/register", registerAccount);
router.post("/auth/login", login);
router.post("/auth/logout", logout);
router.use("/etsy", etsyRouter);
router.use(requireAuth);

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
