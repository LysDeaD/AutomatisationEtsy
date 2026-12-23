import { Router } from "express";
import Busboy from "busboy";
import { pool } from "../db/index.js";
import { lookupAliExpressProduct } from "../aliexpress/product.js";
import { decryptSecret } from "../secrets.js";
import { createReceiptShipment, restockEtsyListing, getEtsyBuyerPrices, getEtsyListingDetails, getEtsyShopFinances, getEtsyListingOptions, getEtsyVariationProperties, getEtsyShopSettings, updateEtsyShopSettings, createEtsyDraftListing, updateEtsyListing, setEtsyDraftInventory, uploadEtsyListingImage, uploadEtsyListingVideo, publishEtsyListing } from "../etsy/oauth.js";
import { requireApiActive } from "../auth.js";
import { logUserAction } from "../audit.js";

const router = Router();
router.param("shopId", async (req, res, next, shopId) => {
  try {
    const owned = await pool.query("SELECT 1 FROM shops WHERE id=$1 AND owner_user_id=$2", [shopId, req.user.id]);
    if (!owned.rowCount) return res.status(404).json({ error: "Shop not found" });
    next();
  } catch (error) { console.error("Shop ownership check failed:", error.message); res.status(500).json({ error: "Could not verify shop access" }); }
});
const asPositiveId = value => /^\d+$/.test(String(value)) && Number(value) > 0;
const asNonNegativeInt = value => Number.isInteger(Number(value)) && Number(value) >= 0;
const asScore = value => value === null || value === "" || (asNonNegativeInt(value) && Number(value) <= 100);

function receiveListingMedia(req) {
  return new Promise((resolve, reject) => {
    let kind = "", file = null, failure = null;
    let parser;
    try { parser = Busboy({ headers: req.headers, limits: { files: 1, fields: 1, fileSize: 100 * 1024 * 1024 } }); }
    catch { reject(new Error("Le fichier doit être envoyé en multipart/form-data.")); return; }
    parser.on("field", (name, value) => { if (name === "kind") kind = value; });
    parser.on("file", (name, stream, info) => {
      if (name !== "file") { failure = new Error("Champ fichier invalide."); stream.resume(); return; }
      const chunks = [];
      stream.on("data", chunk => chunks.push(chunk));
      stream.on("limit", () => { failure = new Error("Le fichier vidéo dépasse la limite de 100 Mo."); });
      stream.on("end", () => { file = { bytes: Buffer.concat(chunks), mimeType: info.mimeType, fileName: info.filename }; });
    });
    parser.on("filesLimit", () => { failure = new Error("Envoie un seul fichier par requête."); });
    parser.on("error", error => reject(error));
    parser.on("close", () => failure ? reject(failure) : resolve({ kind, file }));
    req.pipe(parser);
  });
}

router.get("/shops", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, name, platform, external_shop_id, currency, created_at FROM shops WHERE owner_user_id=$1 ORDER BY id", [req.user.id]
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
      `INSERT INTO shops (name, platform, external_shop_id, owner_user_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, platform, external_shop_id, currency, created_at`,
      [name, platform, externalShopId, req.user.id]
    );
    await logUserAction(req.user.id, `Boutique créée : « ${result.rows[0].name} » (${platform}).`, result.rows[0].id);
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
              p.sales_count AS ventes, p.etsy_views AS vues, p.etsy_quantity, p.etsy_out_of_stock,
              p.etsy_listing_id, p.etsy_listing_state, p.etsy_listing_url, p.etsy_image_url, p.demand_score AS dem,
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

router.get("/shops/:shopId/etsy-listing-options", requireApiActive, async (req, res) => {
  try { res.json(await getEtsyListingOptions(req.params.shopId)); }
  catch (error) {
    console.error("Etsy listing options read failed:", error.message);
    res.status(502).json({ error: error.message || "Impossible de charger les catégories et profils Etsy." });
  }
});

router.get("/shops/:shopId/etsy-settings", requireApiActive, async (req, res) => {
  try { res.json(await getEtsyShopSettings(req.params.shopId)); }
  catch (error) {
    console.error("Etsy shop settings read failed:", error.message);
    res.status(502).json({ error: error.message || "Impossible de lire les réglages Etsy." });
  }
});

router.put("/shops/:shopId/etsy-settings", requireApiActive, async (req, res) => {
  const title = String(req.body?.title ?? "").trim();
  const announcement = String(req.body?.announcement ?? "");
  const saleMessage = String(req.body?.saleMessage ?? "");
  const digitalSaleMessage = String(req.body?.digitalSaleMessage ?? "");
  if (title.length > 55 || announcement.length > 5000 || saleMessage.length > 5000 || digitalSaleMessage.length > 5000) {
    return res.status(400).json({ error: "Le titre de boutique est limité à 55 caractères et chaque message à 5 000 caractères." });
  }
  try {
    const settings = await updateEtsyShopSettings(req.params.shopId, { title, announcement, saleMessage, digitalSaleMessage });
    await logUserAction(req.user.id, "Informations et messages de la boutique Etsy modifiés.", req.params.shopId);
    res.json(settings);
  } catch (error) {
    console.error("Etsy shop settings update failed:", error.message);
    const status = error.message.includes("shops_w") ? 403 : 502;
    res.status(status).json({ error: error.message || "Etsy n’a pas pu modifier la boutique." });
  }
});

router.get("/shops/:shopId/etsy-taxonomy/:taxonomyId/variation-properties", requireApiActive, async (req, res) => {
  if (!/^\d+$/.test(req.params.taxonomyId)) return res.status(400).json({ error: "Catégorie Etsy invalide." });
  try { res.json(await getEtsyVariationProperties(req.params.shopId, req.params.taxonomyId)); }
  catch (error) {
    console.error("Etsy taxonomy variation properties read failed:", error.message);
    res.status(502).json({ error: error.message || "Impossible de charger les variations de cette catégorie." });
  }
});

router.post("/shops/:shopId/etsy-listings", requireApiActive, async (req, res) => {
  const title = String(req.body?.title || "").trim();
  const description = String(req.body?.description || "").trim();
  const price = Number(req.body?.price);
  const quantity = Number(req.body?.quantity);
  const taxonomyId = String(req.body?.taxonomyId || "");
  const shippingProfileId = String(req.body?.shippingProfileId || "");
  const readinessStateId = String(req.body?.readinessStateId || "");
  const whoMade = String(req.body?.whoMade || "");
  const whenMade = String(req.body?.whenMade || "");
  const isSupply = req.body?.isSupply === true;
  const shouldAutoRenew = req.body?.shouldAutoRenew !== false;
  const sectionId = String(req.body?.sectionId || "");
  const returnPolicyId = String(req.body?.returnPolicyId || "");
  const tags = Array.isArray(req.body?.tags) ? [...new Set(req.body.tags.map(tag => String(tag).trim()).filter(Boolean))] : [];
  const variations = Array.isArray(req.body?.variations) ? req.body.variations : [];
  const combinations = Array.isArray(req.body?.combinations) ? req.body.combinations : [];
  const validWhenMade = new Set(["made_to_order","2020_2026","2010_2019","2007_2009","before_2007","2000_2006","1990s","1980s","1970s","1960s","1950s","1940s","1930s","1920s","1910s","1900s","1800s","1700s","before_1700"]);
  if (!title || title.length > 140 || !description || description.length > 5000 || !Number.isFinite(price) || price <= 0 || !Number.isInteger(quantity) || quantity < 0 || quantity > 999 || !/^\d+$/.test(taxonomyId) || !/^\d+$/.test(shippingProfileId) || !/^\d+$/.test(readinessStateId) || !["i_did","someone_else","collective"].includes(whoMade) || !validWhenMade.has(whenMade) || (sectionId && !/^\d+$/.test(sectionId)) || (returnPolicyId && !/^\d+$/.test(returnPolicyId)) || tags.length > 13 || tags.some(tag => tag.length > 20) || variations.length > 3 || (variations.length && (!combinations.length || combinations.length > 400))) {
    return res.status(400).json({ error: "Vérifie le titre, la description, le prix, le stock, la catégorie et les profils Etsy." });
  }
  if (new Set(variations.map(item => String(item?.name || "").toLocaleLowerCase())).size !== variations.length || variations.some((variation, index) => !variation?.name || variation.name.length > 20 || !Array.isArray(variation.values) || variation.values.length < 2 || new Set(variation.values.map(value => String(value).toLocaleLowerCase())).size !== variation.values.length || variation.values.some(value => String(value).length > 20) || combinations.some(combo => !Array.isArray(combo.values) || !combo.values[index]))) return res.status(400).json({ error: "Chaque variation doit avoir un nom unique et au moins deux valeurs valides." });
  if (combinations.some(combo => !Array.isArray(combo.values) || combo.values.length !== variations.length || !Number.isFinite(Number(combo.price)) || Number(combo.price) <= 0 || !Number.isInteger(Number(combo.quantity)) || Number(combo.quantity) < 0 || Number(combo.quantity) > 999)) return res.status(400).json({ error: "Vérifie les prix et quantités de chaque combinaison." });
  try {
    const listing = await createEtsyDraftListing(req.params.shopId, { title, description, price, quantity, taxonomyId, shippingProfileId, readinessStateId, whoMade, whenMade, isSupply, shouldAutoRenew, sectionId, returnPolicyId, tags });
    let product;
    try {
      product = await pool.query(
        `INSERT INTO products (shop_id,name,sale_price,sales_count,etsy_listing_id,etsy_listing_state,etsy_listing_url,etsy_quantity,etsy_out_of_stock)
         VALUES ($1,$2,$3,0,$4,$5,$6,$7,$8) RETURNING id,name AS nom,sale_price AS v,sales_count AS ventes,etsy_listing_id,etsy_listing_state,etsy_listing_url,etsy_quantity,etsy_out_of_stock`,
        [req.params.shopId, title, price, listing.listingId, listing.state, listing.listingUrl, quantity, quantity === 0]
      );
    } catch (databaseError) {
      console.error("Etsy draft created but local product save failed:", databaseError.message);
      return res.status(502).json({ error: `Le brouillon Etsy #${listing.listingId} est créé, mais son enregistrement local a échoué. Synchronise ou importe l’annonce depuis Etsy.` });
    }
    await logUserAction(req.user.id, `Brouillon Etsy créé : « ${title} » (annonce #${listing.listingId}).`, req.params.shopId);
    let variationsError = null;
    if (variations.length) {
      try { await setEtsyDraftInventory(req.params.shopId, listing.listingId, { variations, combinations, readinessStateId, priceVaries: combinations.some(item => Number(item.price) !== Number(price)), quantityVaries: combinations.some(item => Number(item.quantity) !== quantity) }); }
      catch (error) { variationsError = error.message || "Etsy n’a pas pu enregistrer les variations."; }
    }
    res.status(201).json({ ...product.rows[0], variationsError });
  } catch (error) {
    console.error("Etsy draft listing creation failed:", error.message);
    res.status(502).json({ error: error.message || "Etsy n’a pas pu créer le brouillon." });
  }
});

router.put("/shops/:shopId/products/:productId/etsy-listing", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.productId)) return res.status(400).json({ error: "Identifiant de produit invalide." });
  const found = await pool.query("SELECT name,etsy_listing_id FROM products WHERE id=$1 AND shop_id=$2", [req.params.productId, req.params.shopId]);
  if (!found.rowCount || found.rows[0].etsy_listing_id == null) return res.status(404).json({ error: "Ce produit n’est pas lié à une annonce Etsy." });
  const title = String(req.body?.title || "").trim();
  const description = String(req.body?.description || "").trim();
  const price = Number(req.body?.price), quantity = Number(req.body?.quantity);
  const taxonomyId = String(req.body?.taxonomyId || ""), shippingProfileId = String(req.body?.shippingProfileId || ""), readinessStateId = String(req.body?.readinessStateId || "");
  const sectionId = String(req.body?.sectionId || ""), returnPolicyId = String(req.body?.returnPolicyId || "");
  const whoMade = String(req.body?.whoMade || ""), whenMade = String(req.body?.whenMade || "");
  const tags = Array.isArray(req.body?.tags) ? [...new Set(req.body.tags.map(tag => String(tag).trim()).filter(Boolean))] : [];
  const inventoryProducts = Array.isArray(req.body?.inventoryProducts) ? req.body.inventoryProducts : null;
  const validWhenMade = new Set(["made_to_order","2020_2026","2010_2019","2007_2009","before_2007","2000_2006","1990s","1980s","1970s","1960s","1950s","1940s","1930s","1920s","1910s","1900s","1800s","1700s","before_1700"]);
  if (!title || title.length > 140 || !description || description.length > 5000 || !Number.isFinite(price) || price <= 0 || !Number.isInteger(quantity) || quantity < 0 || !/^\d+$/.test(taxonomyId) || !/^\d+$/.test(shippingProfileId) || !/^\d+$/.test(readinessStateId) || (sectionId && !/^\d+$/.test(sectionId)) || (returnPolicyId && !/^\d+$/.test(returnPolicyId)) || !["i_did","someone_else","collective"].includes(whoMade) || !validWhenMade.has(whenMade) || tags.length > 13 || tags.some(tag => tag.length > 20) || (inventoryProducts && (!inventoryProducts.length || inventoryProducts.length > 400))) {
    return res.status(400).json({ error: "Vérifie les champs de l’annonce, les profils Etsy et les tags (13 maximum, 20 caractères chacun)." });
  }
  if (inventoryProducts?.some(product => !Array.isArray(product.property_values) || !Array.isArray(product.offerings) || !product.offerings.length || product.offerings.some(offer => !Number.isFinite(Number(offer.price)) || Number(offer.price) <= 0 || !Number.isInteger(Number(offer.quantity)) || Number(offer.quantity) < 0))) {
    return res.status(400).json({ error: "Vérifie les prix et les stocks de chaque variante." });
  }
  try {
    const result = await updateEtsyListing(req.params.shopId, String(found.rows[0].etsy_listing_id), {
      title, description, price, quantity, taxonomyId, shippingProfileId, readinessStateId, sectionId, returnPolicyId,
      whoMade, whenMade, isSupply: req.body?.isSupply === true, shouldAutoRenew: req.body?.shouldAutoRenew !== false,
      tags, inventoryProducts, inventory: req.body?.inventory || {},
    });
    await logUserAction(req.user.id, `Annonce Etsy modifiée : « ${title} » (annonce #${found.rows[0].etsy_listing_id}).`, req.params.shopId);
    res.json({ ...result, name: title });
  } catch (error) {
    console.error("Etsy listing update failed:", error.message);
    res.status(502).json({ error: error.message || "Etsy n’a pas pu modifier cette annonce." });
  }
});

router.post("/shops/:shopId/products/:productId/etsy-image", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.productId)) return res.status(400).json({ error: "Identifiant de boutique ou produit invalide." });
  const dataUrl = String(req.body?.imageData || "");
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|gif));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return res.status(400).json({ error: "Choisis une image JPG, PNG ou GIF valide." });
  const imageBytes = Buffer.from(match[2], "base64");
  if (!imageBytes.length || imageBytes.length > 6 * 1024 * 1024) return res.status(400).json({ error: "L’image doit faire moins de 6 Mo." });
  try {
    const product = await pool.query("SELECT name,etsy_listing_id FROM products WHERE id=$1 AND shop_id=$2", [req.params.productId, req.params.shopId]);
    if (!product.rowCount || product.rows[0].etsy_listing_id == null) return res.status(404).json({ error: "Ce produit n’est pas encore lié à une annonce Etsy." });
    const safeName = String(req.body?.fileName || "photo-etsy.jpg").replace(/[^\p{L}\p{N}._-]/gu, "_").slice(0, 120) || "photo-etsy.jpg";
    const result = await uploadEtsyListingImage(req.params.shopId, String(product.rows[0].etsy_listing_id), imageBytes, match[1], safeName);
    await logUserAction(req.user.id, `Photo ajoutée au brouillon Etsy « ${product.rows[0].name} ».`, req.params.shopId);
    res.json(result);
  } catch (error) {
    console.error("Etsy listing image upload failed:", error.message);
    res.status(502).json({ error: error.message || "Etsy n’a pas pu recevoir cette image." });
  }
});

router.post("/shops/:shopId/products/:productId/etsy-media", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.productId)) return res.status(400).json({ error: "Identifiant de boutique ou produit invalide." });
  try {
    const { kind, file } = await receiveListingMedia(req);
    if (!file?.bytes?.length) return res.status(400).json({ error: "Sélectionne un fichier à envoyer." });
    const isImage = kind === "image" && ["image/jpeg", "image/png", "image/gif"].includes(file.mimeType);
    const isVideo = kind === "video" && ["video/mp4", "video/quicktime", "video/x-flv", "audio/aac", "audio/aacp", "video/x-msvideo", "video/avi", "video/3gpp", "video/mpeg"].includes(file.mimeType);
    if (!isImage && !isVideo) return res.status(400).json({ error: "Format de photo ou vidéo non pris en charge." });
    if (isImage && file.bytes.length > 6 * 1024 * 1024) return res.status(400).json({ error: "Chaque photo doit faire 6 Mo maximum." });
    const product = await pool.query("SELECT name,etsy_listing_id FROM products WHERE id=$1 AND shop_id=$2", [req.params.productId, req.params.shopId]);
    if (!product.rowCount || product.rows[0].etsy_listing_id == null) return res.status(404).json({ error: "Ce produit n’est pas encore lié à une annonce Etsy." });
    const safeName = String(file.fileName || (isImage ? "photo-etsy.jpg" : "video-etsy.mp4")).replace(/[^\p{L}\p{N}._-]/gu, "_").slice(0, 120) || "media-etsy";
    const result = isImage
      ? await uploadEtsyListingImage(req.params.shopId, String(product.rows[0].etsy_listing_id), file.bytes, file.mimeType, safeName)
      : await uploadEtsyListingVideo(req.params.shopId, String(product.rows[0].etsy_listing_id), file.bytes, safeName);
    await logUserAction(req.user.id, `${isImage ? "Photo" : "Vidéo"} ajoutée au brouillon Etsy « ${product.rows[0].name} ».`, req.params.shopId);
    res.json(result);
  } catch (error) {
    console.error("Etsy listing media upload failed:", error.message);
    res.status(502).json({ error: error.message || "Etsy n’a pas pu recevoir ce média." });
  }
});

router.post("/shops/:shopId/products/:productId/etsy-publish", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.productId)) return res.status(400).json({ error: "Identifiant de boutique ou produit invalide." });
  try {
    const product = await pool.query("SELECT name,etsy_listing_id,etsy_image_url FROM products WHERE id=$1 AND shop_id=$2", [req.params.productId, req.params.shopId]);
    if (!product.rowCount || product.rows[0].etsy_listing_id == null) return res.status(404).json({ error: "Ce produit n’est pas lié à une annonce Etsy." });
    if (!product.rows[0].etsy_image_url) return res.status(409).json({ error: "Ajoute d’abord une photo à l’annonce Etsy." });
    const result = await publishEtsyListing(req.params.shopId, String(product.rows[0].etsy_listing_id));
    await logUserAction(req.user.id, `Annonce Etsy publiée : « ${product.rows[0].name} ».`, req.params.shopId);
    res.json(result);
  } catch (error) {
    console.error("Etsy listing publish failed:", error.message);
    res.status(502).json({ error: error.message || "Etsy n’a pas pu publier cette annonce." });
  }
});

router.post("/shops/:shopId/products/:productId/etsy-restock", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.productId)) {
    return res.status(400).json({ error: "Identifiant de boutique ou produit invalide." });
  }
  const quantity = Number(req.body?.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100_000) {
    return res.status(400).json({ error: "La quantité doit être un nombre entier entre 1 et 100 000." });
  }
  try {
    const product = await pool.query(
      "SELECT name,etsy_listing_id FROM products WHERE id=$1 AND shop_id=$2", [req.params.productId, req.params.shopId]
    );
    if (!product.rowCount || product.rows[0].etsy_listing_id == null) {
      return res.status(404).json({ error: "Cette fiche produit n’est pas liée à une annonce Etsy." });
    }
    const result = await restockEtsyListing(req.params.shopId, String(product.rows[0].etsy_listing_id), quantity);
    await logUserAction(req.user.id, `Stock Etsy modifié pour « ${product.rows[0].name} » : ${quantity} unité(s) par variante active (${result.quantity} au total).`, req.params.shopId);
    res.json(result);
  } catch (error) {
    console.error("Etsy listing restock failed:", error.message);
    res.status(502).json({ error: error.message || "Etsy n’a pas pu mettre à jour le stock." });
  }
});

router.get("/shops/:shopId/products/:productId/etsy-country-prices", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.productId)) {
    return res.status(400).json({ error: "Identifiant de boutique ou produit invalide." });
  }
  try {
    const product = await pool.query(
      "SELECT etsy_listing_id FROM products WHERE id=$1 AND shop_id=$2", [req.params.productId, req.params.shopId]
    );
    if (!product.rowCount || product.rows[0].etsy_listing_id == null) {
      return res.status(404).json({ error: "Cette fiche produit n’est pas liée à une annonce Etsy." });
    }
    res.json({ prices: await getEtsyBuyerPrices(req.params.shopId, String(product.rows[0].etsy_listing_id)) });
  } catch (error) {
    console.error("Etsy country price lookup failed:", error.message);
    res.status(502).json({ error: "Impossible de récupérer les prix Etsy par pays." });
  }
});

router.get("/shops/:shopId/products/:productId/etsy-details", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.productId)) {
    return res.status(400).json({ error: "Identifiant de boutique ou produit invalide." });
  }
  try {
    const product = await pool.query(
      "SELECT etsy_listing_id FROM products WHERE id=$1 AND shop_id=$2", [req.params.productId, req.params.shopId]
    );
    if (!product.rowCount || product.rows[0].etsy_listing_id == null) {
      return res.status(404).json({ error: "Cette fiche produit n’est pas liée à une annonce Etsy." });
    }
    res.json(await getEtsyListingDetails(req.params.shopId, String(product.rows[0].etsy_listing_id)));
  } catch (error) {
    console.error("Etsy listing details read failed:", error.message);
    res.status(502).json({ error: error.message || "Impossible de récupérer les détails de cette annonce Etsy." });
  }
});

router.get("/shops/:shopId/etsy-finances", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId)) return res.status(400).json({ error: "Identifiant de boutique invalide." });
  const now = Math.floor(Date.now() / 1000);
  const minCreated = Number(req.query.min_created ?? now - 365 * 24 * 60 * 60);
  const maxCreated = Number(req.query.max_created ?? now);
  if (!Number.isSafeInteger(minCreated) || !Number.isSafeInteger(maxCreated) || minCreated < 0 || maxCreated < minCreated || maxCreated > now + 60) {
    return res.status(400).json({ error: "Période financière invalide." });
  }
  try {
    res.json(await getEtsyShopFinances(req.params.shopId, minCreated, maxCreated));
  } catch (error) {
    console.error("Etsy finance read failed:", error.message);
    const status = error.message.includes("Reconnecte Etsy") ? 403 : 502;
    res.status(status).json({ error: error.message || "Lecture des finances Etsy impossible." });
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
    await logUserAction(req.user.id, `Produit ajouté : « ${name} » (prix ${salePrice.toFixed(2)}, ${salesCount} vente(s)).`, req.params.shopId);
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
    await logUserAction(req.user.id, `Produit modifié : « ${result.rows[0].nom} » (prix ${Number(result.rows[0].v).toFixed(2)}, ${result.rows[0].ventes} vente(s)).`, req.params.shopId);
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
      "DELETE FROM products WHERE id = $1 AND shop_id = $2 RETURNING id,name",
      [req.params.productId, req.params.shopId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Product not found" });
    await logUserAction(req.user.id, `Produit supprimé : « ${result.rows[0].name} ».`, req.params.shopId);
    res.status(204).end();
  } catch (error) {
    console.error("Delete product failed:", error.message);
    res.status(500).json({ error: "Could not delete product" });
  }
});

router.get("/shops/:shopId/suppliers", async (req, res) => {
  if (!asPositiveId(req.params.shopId)) return res.status(400).json({ error: "Invalid shop ID" });
  try {
    const result = await pool.query(
      `SELECT f.id, f.product_id, p.name AS produit, f.name AS nom, f.product_url AS url,
              f.image_url AS img, f.item_price AS prix, f.shipping_price AS port,
              f.delivery_days AS jours, f.dispute_percent AS lit, f.market_data,
              CASE WHEN f.blocked THEN 'Oui' ELSE 'Non' END AS bloque, f.is_simulated AS simulated,
              CASE WHEN p.selected_supplier_id = f.id THEN TRUE ELSE FALSE END AS selected
       FROM suppliers f JOIN products p ON p.id = f.product_id
       WHERE p.shop_id = $1 ORDER BY p.id, f.id`, [req.params.shopId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error("List suppliers failed:", error.message);
    res.status(500).json({ error: "Could not load suppliers" });
  }
});

router.post("/shops/:shopId/suppliers/lookup", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId)) return res.status(400).json({ error: "Invalid shop ID" });
  const productUrl = String(req.body?.url || "").trim();
  if (!productUrl || productUrl.length > 2000) return res.status(400).json({ error: "Provide an AliExpress product URL" });
  try {
    const shop = await pool.query("SELECT id FROM shops WHERE id=$1", [req.params.shopId]);
    if (!shop.rowCount) return res.status(404).json({ error: "Shop not found" });
    const saved = await pool.query("SELECT credentials_encrypted FROM user_integrations WHERE user_account_id=$1 AND provider='aliexpress'",[req.user.id]);
    const credentials = saved.rowCount ? JSON.parse(decryptSecret(saved.rows[0].credentials_encrypted)) : null;
    res.json(await lookupAliExpressProduct(productUrl, credentials));
  } catch (error) {
    console.error("AliExpress product lookup failed:", error.message);
    res.status(502).json({ error: error.message || "Could not read the AliExpress product" });
  }
});

router.post("/shops/:shopId/suppliers", async (req, res) => {
  if (!asPositiveId(req.params.shopId)) return res.status(400).json({ error: "Invalid shop ID" });
  const productId = Number(req.body?.productId);
  const name = String(req.body?.name || "").trim();
  const url = String(req.body?.url || "").trim() || null;
  const image = String(req.body?.image || "").trim() || null;
  const price = Number(req.body?.price);
  const shipping = Number(req.body?.shipping || 0);
  const days = req.body?.days === "" || req.body?.days == null ? null : Number(req.body.days);
  const disputes = Number(req.body?.disputes || 0);
  const simulated = req.body?.isSimulated === true;
  const marketData = Array.isArray(req.body?.marketData) ? req.body.marketData : [];
  if (!asPositiveId(productId) || !name || name.length > 200 ||
      !Number.isFinite(price) || price < 0 || !Number.isFinite(shipping) || shipping < 0 ||
      (days !== null && (!asNonNegativeInt(days) || days > 365)) || !Number.isFinite(disputes) || disputes < 0 || disputes > 100 ||
      (url && !/^https:\/\//i.test(url)) || (image && !/^https:\/\//i.test(image))) {
    return res.status(400).json({ error: "Invalid supplier fields; prices and links must be valid" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const product = await client.query("SELECT id,name FROM products WHERE id=$1 AND shop_id=$2", [productId, req.params.shopId]);
    if (!product.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Product not found" }); }
    const inserted = await client.query(
      `INSERT INTO suppliers (product_id, name, product_url, image_url, item_price, shipping_price, delivery_days, dispute_percent, is_simulated, market_data)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING id`,
      [productId, name, url, image, price, shipping, days, disputes, simulated, JSON.stringify(marketData)]
    );
    await client.query("COMMIT");
    await logUserAction(req.user.id, `Fournisseur ajouté : « ${name} » pour « ${product.rows[0].name} » (${price.toFixed(2)} + ${shipping.toFixed(2)} de port).${simulated ? " Données simulées." : ""}`, req.params.shopId);
    res.status(201).json({ id: Number(inserted.rows[0].id) });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Create supplier failed:", error.message);
    res.status(500).json({ error: "Could not create supplier" });
  } finally { client.release(); }
});

router.put("/shops/:shopId/suppliers/:supplierId", async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.supplierId)) return res.status(400).json({ error: "Invalid shop or supplier ID" });
  const name = String(req.body?.name || "").trim();
  const url = String(req.body?.url || "").trim() || null;
  const image = String(req.body?.image || "").trim() || null;
  const price = Number(req.body?.price), shipping = Number(req.body?.shipping || 0);
  const days = req.body?.days === "" || req.body?.days == null ? null : Number(req.body.days);
  const disputes = Number(req.body?.disputes || 0), blocked = req.body?.blocked === true;
  const simulated = req.body?.isSimulated === true;
  const marketData = Array.isArray(req.body?.marketData) ? req.body.marketData : [];
  if (!name || name.length > 200 || !Number.isFinite(price) || price < 0 || !Number.isFinite(shipping) || shipping < 0 ||
      (days !== null && (!asNonNegativeInt(days) || days > 365)) || !Number.isFinite(disputes) || disputes < 0 || disputes > 100 ||
      (url && !/^https:\/\//i.test(url)) || (image && !/^https:\/\//i.test(image))) return res.status(400).json({ error: "Invalid supplier fields" });
  try {
    const result = await pool.query(
      `UPDATE suppliers f SET name=$1, product_url=$2, image_url=$3, item_price=$4, shipping_price=$5,
         delivery_days=$6, dispute_percent=$7, blocked=$8, is_simulated=$9, market_data=$10::jsonb, updated_at=NOW()
       FROM products p WHERE f.product_id=p.id AND p.shop_id=$11 AND f.id=$12 RETURNING f.id,f.name,p.name AS product_name`,
      [name, url, image, price, shipping, days, disputes, blocked, simulated, JSON.stringify(marketData), req.params.shopId, req.params.supplierId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Supplier not found" });
    await logUserAction(req.user.id, `Fournisseur modifié : « ${result.rows[0].name} » pour « ${result.rows[0].product_name} » (${price.toFixed(2)} + ${shipping.toFixed(2)} de port).`, req.params.shopId);
    res.json({ id: Number(result.rows[0].id) });
  } catch (error) {
    console.error("Update supplier failed:", error.message);
    res.status(500).json({ error: "Could not update supplier" });
  }
});

router.post("/shops/:shopId/suppliers/:supplierId/select", async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.supplierId)) return res.status(400).json({ error: "Invalid shop or supplier ID" });
  try {
    const result = await pool.query(
      `UPDATE products p SET selected_supplier_id=f.id, updated_at=NOW()
       FROM suppliers f WHERE f.product_id=p.id AND p.shop_id=$1 AND f.id=$2 AND f.blocked=FALSE
       RETURNING p.id,p.name AS product_name,f.name AS supplier_name`, [req.params.shopId, req.params.supplierId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Available supplier not found" });
    await logUserAction(req.user.id, `Fournisseur sélectionné pour « ${result.rows[0].product_name} » : « ${result.rows[0].supplier_name} ».`, req.params.shopId);
    res.json({ ok: true });
  } catch (error) {
    console.error("Select supplier failed:", error.message);
    res.status(500).json({ error: "Could not select supplier" });
  }
});

router.delete("/shops/:shopId/suppliers/:supplierId", async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.supplierId)) return res.status(400).json({ error: "Invalid shop or supplier ID" });
  try {
    const result = await pool.query(
      `DELETE FROM suppliers f USING products p WHERE f.product_id=p.id AND p.shop_id=$1 AND f.id=$2 RETURNING f.id,f.name,p.name AS product_name`,
      [req.params.shopId, req.params.supplierId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Supplier not found" });
    await logUserAction(req.user.id, `Fournisseur supprimé : « ${result.rows[0].name} » pour « ${result.rows[0].product_name} ».`, req.params.shopId);
    res.status(204).end();
  } catch (error) {
    console.error("Delete supplier failed:", error.message);
    res.status(500).json({ error: "Could not delete supplier" });
  }
});

router.get("/shops/:shopId/orders", async (req, res) => {
  if (!asPositiveId(req.params.shopId)) return res.status(400).json({ error: "Invalid shop ID" });
  try {
    res.json((await pool.query(
      `SELECT o.id, o.external_order_id AS num,
              COALESCE(string_agg(DISTINCT p.name, ', '), 'Commande Etsy') AS produit,
              COALESCE(SUM(l.quantity),0)::int AS quantity,
              COALESCE(o.customer_label, 'Client Etsy') AS client,
              CASE o.status WHEN 'received' THEN 'Commande client reçue' WHEN 'supplier_paid' THEN 'Commandée fournisseur'
                WHEN 'shipped' THEN 'Expédiée' WHEN 'delivered' THEN 'Livrée' WHEN 'cancelled' THEN 'Annulée' ELSE o.status END AS statut,
              o.sale_amount, o.supplier_order_reference, o.carrier_name, o.tracking_code, o.shipped_at, o.purchase_date, o.created_at
       FROM orders o LEFT JOIN etsy_order_lines l ON l.order_id=o.id
       LEFT JOIN products p ON p.shop_id=o.shop_id AND p.etsy_listing_id=l.listing_id
       WHERE o.shop_id=$1 GROUP BY o.id ORDER BY o.created_at DESC,o.id DESC`, [req.params.shopId]
    )).rows);
  } catch (error) {
    console.error("List orders failed:", error.message);
    res.status(500).json({ error: "Could not load orders" });
  }
});

router.post("/shops/:shopId/orders/:orderId/supplier", async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.orderId)) return res.status(400).json({ error: "Identifiant de commande invalide." });
  const reference = String(req.body?.reference || "").trim();
  if (reference.length > 200) return res.status(400).json({ error: "La référence fournisseur est trop longue." });
  try {
    const result = await pool.query(
      `UPDATE orders SET status='supplier_paid', supplier_order_reference=$1, updated_at=NOW()
       WHERE id=$2 AND shop_id=$3 AND status IN ('received','supplier_paid') RETURNING id,external_order_id`,
      [reference || null, req.params.orderId, req.params.shopId]
    );
    if (!result.rowCount) return res.status(409).json({ error: "Commande introuvable ou déjà expédiée/annulée." });
    await logUserAction(req.user.id, `Commande Etsy #${result.rows[0].external_order_id} enregistrée comme commandée chez le fournisseur${reference ? ` (réf. ${reference})` : ""}.`, req.params.shopId);
    res.json({ ok: true });
  } catch (error) { console.error("Supplier order update failed:", error.message); res.status(500).json({ error: "Impossible d’enregistrer l’étape fournisseur." }); }
});

router.post("/shops/:shopId/orders/:orderId/ship", requireApiActive, async (req, res) => {
  if (!asPositiveId(req.params.shopId) || !asPositiveId(req.params.orderId)) return res.status(400).json({ error: "Identifiant de commande invalide." });
  const carrierName = String(req.body?.carrierName || "").trim();
  const trackingCode = String(req.body?.trackingCode || "").trim();
  if (!carrierName || carrierName.length > 100 || !trackingCode || trackingCode.length > 200) return res.status(400).json({ error: "Indique le transporteur Etsy et un numéro de suivi." });
  try {
    const order = await pool.query("SELECT external_order_id,status FROM orders WHERE id=$1 AND shop_id=$2", [req.params.orderId, req.params.shopId]);
    if (!order.rowCount) return res.status(404).json({ error: "Commande introuvable." });
    if (!["received", "supplier_paid"].includes(order.rows[0].status)) return res.status(409).json({ error: "Cette commande est déjà expédiée ou annulée." });
    await createReceiptShipment(req.params.shopId, order.rows[0].external_order_id, carrierName, trackingCode);
    await pool.query(
      `UPDATE orders SET status='shipped', carrier_name=$1, tracking_code=$2, shipped_at=NOW(), updated_at=NOW()
       WHERE id=$3 AND shop_id=$4`, [carrierName, trackingCode, req.params.orderId, req.params.shopId]
    );
    await logUserAction(req.user.id, `Commande Etsy #${order.rows[0].external_order_id} expédiée via ${carrierName} (suivi ${trackingCode}).`, req.params.shopId);
    res.json({ ok: true });
  } catch (error) {
    console.error("Etsy shipment update failed:", error.message);
    res.status(502).json({ error: error.message || "Etsy n’a pas accepté les informations d’expédition." });
  }
});
export default router;

