import { Router } from "express";
import { isAuthenticated, login, logout, requireAuth } from "../auth.js";
import { checkDatabase } from "../db/index.js";
import catalogRouter from "./catalog.js";
import etsyRouter from "./etsy.js";

const router = Router();

router.get("/auth/status", (req, res) => res.json({ authenticated: isAuthenticated(req) }));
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
