import { Router } from "express";
import { pool } from "../db/index.js";

const router = Router();
const asPositiveId = value => /^\d+$/.test(String(value)) && Number(value) > 0;
const asNonNegativeInt = value => Number.isInteger(Number(value)) && Number(value) >= 0;
const asScore = value => value === null || value === "" || (asNonNegativeInt(value) && Number(value) <= 100);

router.get("/shops", async (_req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, name, platform, external_shop_id, currency, created_at FROM shops ORDER BY id"
    );
    res.json(result.rows);
  } catch (error) {
    console.error("List shops failed:", error.message);
    res.status(500).json({ error: "Could not load shops" });
  }
});

router.post("/shops", async (req, res) => {
  const name = String(req.body?.name || "").trim();
  const platform = String(req.body?.platform || "etsy").trim().toLowerCase();
  const externalShopId = String(req.body?.externalShopId || "").trim() || null;
  if (!name || name.length > 120 || !["etsy", "manual"].includes(platform)) {
    return res.status(400).json({ error: "Provide a shop name and supported platform (etsy or manual)" });
  }
  try {
    const result = await pool.query(
      `INSERT INTO shops (name, platform, external_shop_id)
       VALUES ($1, $2, $3)
       RETURNING id, name, platform, external_shop_id, currency, created_at`,
      [name, platform, externalShopId]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ error: "This platform shop ID already exists" });
    console.error("Create shop failed:", error.message);
    res.status(500).json({ error: "Could not create shop" });
  }
});

router.get("/shops/:shopId/products", async (req, res) => {
  if (!asPositiveId(req.params.shopId)) return res.status(400).json({ error: "Invalid shop ID" });
  try {
    const result = await pool.query(
      `SELECT p.id, p.shop_id, p.name AS nom, p.sale_price AS v,
              p.sales_count AS ventes, p.demand_score AS dem,
              p.competition_score AS conc, p.selected_supplier_id,
              s.name AS f, p.created_at, p.updated_at
       FROM products p
       LEFT JOIN suppliers s ON s.id = p.selected_supplier_id
       WHERE p.shop_id = $1
       ORDER BY p.id`,
      [req.params.shopId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error("List products failed:", error.message);
    res.status(500).json({ error: "Could not load products" });
  }
});

router.post("/shops/:shopId/products", async (req, res) => {
  if (!asPositiveId(req.params.shopId)) return res.status(400).json({ error: "Invalid shop ID" });
  const name = String(req.body?.name || "").trim();
  const salePrice = Number(req.body?.salePrice);
  const salesCount = req.body?.salesCount === undefined ? 0 : Number(req.body.salesCount);
  const demandScore = req.body?.demandScore ?? null;
  const competitionScore = req.body?.competitionScore ?? null;
  if (!name || name.length > 200 || !Number.isFinite(salePrice) || salePrice < 0 ||
      !asNonNegativeInt(salesCount) || !asScore(demandScore) || !asScore(competitionScore)) {
    return res.status(400).json({ error: "Invalid product fields" });
  }
  try {
    const result = await pool.query(
      `INSERT INTO products (shop_id, name, sale_price, sales_count, demand_score, competition_score)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, shop_id, name AS nom, sale_price AS v, sales_count AS ventes,
                 demand_score AS dem, competition_score AS conc, created_at, updated_at`,
      [req.params.shopId, name, salePrice, salesCount, demandScore === "" ? null : demandScore,
       competitionScore === "" ? null : competitionScore]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === "23503") return res.status(404).json({ error: "Shop not found" });
    console.error("Create product failed:", error.message);
    res.status(500).json({ error: "Could not create product" });
  }
});

router.put("/shops/:shopId/products/:productId", async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.productId)) {
    return res.status(400).json({ error: "Invalid shop or product ID" });
  }
  const name = String(req.body?.name || "").trim();
  const salePrice = Number(req.body?.salePrice);
  const salesCount = Number(req.body?.salesCount);
  const demandScore = req.body?.demandScore ?? null;
  const competitionScore = req.body?.competitionScore ?? null;
  if (!name || name.length > 200 || !Number.isFinite(salePrice) || salePrice < 0 ||
      !asNonNegativeInt(salesCount) || !asScore(demandScore) || !asScore(competitionScore)) {
    return res.status(400).json({ error: "Invalid product fields" });
  }
  try {
    const result = await pool.query(
      `UPDATE products
       SET name = $1, sale_price = $2, sales_count = $3, demand_score = $4,
           competition_score = $5, updated_at = NOW()
       WHERE id = $6 AND shop_id = $7
       RETURNING id, shop_id, name AS nom, sale_price AS v, sales_count AS ventes,
                 demand_score AS dem, competition_score AS conc, updated_at`,
      [name, salePrice, salesCount, demandScore === "" ? null : demandScore,
       competitionScore === "" ? null : competitionScore, req.params.productId, req.params.shopId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Product not found" });
    res.json(result.rows[0]);
  } catch (error) {
    console.error("Update product failed:", error.message);
    res.status(500).json({ error: "Could not update product" });
  }
});

router.delete("/shops/:shopId/products/:productId", async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.productId)) {
    return res.status(400).json({ error: "Invalid shop or product ID" });
  }
  try {
    const result = await pool.query(
      "DELETE FROM products WHERE id = $1 AND shop_id = $2 RETURNING id",
      [req.params.productId, req.params.shopId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Product not found" });
    res.status(204).end();
  } catch (error) {
    console.error("Delete product failed:", error.message);
    res.status(500).json({ error: "Could not delete product" });
  }
});

router.get("/shops/:shopId/orders", async (req, res) => {
  if (!asPositiveId(req.params.shopId)) return res.status(400).json({ error: "Invalid shop ID" });
  try {
    const result = await pool.query(
      `SELECT o.id, o.external_order_id AS num,
              COALESCE(p.name, 'Commande Etsy') AS produit,
              COALESCE(o.customer_label, 'Client Etsy') AS client,
              CASE o.status
                WHEN 'received' THEN 'Reçue'
                WHEN 'supplier_paid' THEN 'Payée fournisseur'
                WHEN 'shipped' THEN 'Expédiée'
                WHEN 'delivered' THEN 'Livrée'
                WHEN 'cancelled' THEN 'Annulée'
                ELSE o.status
              END AS statut,
              o.sale_amount, o.created_at
       FROM orders o LEFT JOIN products p ON p.id = o.product_id
       WHERE o.shop_id = $1 ORDER BY o.created_at DESC, o.id DESC`,
      [req.params.shopId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error("List orders failed:", error.message);
    res.status(500).json({ error: "Could not load orders" });
  }
});
export default router;

