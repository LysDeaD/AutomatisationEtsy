import { Router } from "express";

const router = Router();

// Les routes /login, /save, /pause et les autres seront ajoutées ici.
router.get("/", (_req, res) => res.status(200).json({ message: "API prête" }));

export default router;
