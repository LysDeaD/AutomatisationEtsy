import { Router } from "express";
import { checkDatabase } from "../db/index.js";

const router = Router();

router.get("/", (_req, res) => res.status(200).json({ message: "API prête" }));

router.get("/health/db", async (_req, res) => {
  try {
    const database = await checkDatabase();
    res.status(200).json({ ok: true, database: database.database });
  } catch (error) {
    console.error("Database health check failed:", error.message);
    res.status(503).json({ ok: false, error: "Database unavailable" });
  }
});

export default router;
