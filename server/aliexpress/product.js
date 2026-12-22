import { createHmac } from "node:crypto";

const endpoint = "https://eco.taobao.com/router/rest";
const method = "aliexpress.ds.product.get";

function config() {
  const { ALIEXPRESS_APP_KEY, ALIEXPRESS_APP_SECRET, ALIEXPRESS_ACCESS_TOKEN } = process.env;
  if (!ALIEXPRESS_APP_KEY || !ALIEXPRESS_APP_SECRET || !ALIEXPRESS_ACCESS_TOKEN) {
    throw new Error("Configure ALIEXPRESS_APP_KEY, ALIEXPRESS_APP_SECRET and ALIEXPRESS_ACCESS_TOKEN in Render");
  }
  return { appKey: ALIEXPRESS_APP_KEY, appSecret: ALIEXPRESS_APP_SECRET, accessToken: ALIEXPRESS_ACCESS_TOKEN };
}

export function extractAliExpressProductId(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error("Colle un lien produit AliExpress valide."); }
  if (url.protocol !== "https:" || !/(^|\.)aliexpress\.com$/i.test(url.hostname)) {
    throw new Error("Le lien doit être une adresse HTTPS d’AliExpress.");
  }
  const match = url.pathname.match(/(?:\/item\/)?(\d{8,})(?:\.html)?/i) || url.pathname.match(/\/item\/(\d+)/i);
  const id = match?.[1] || url.searchParams.get("productId") || url.searchParams.get("product_id");
  if (!id || !/^\d{8,}$/.test(id)) throw new Error("Je n’ai pas trouvé l’identifiant produit dans ce lien AliExpress.");
  return id;
}

function sign(params, secret) {
  const data = method + Object.keys(params).sort().map(key => `${key}${params[key]}`).join("");
  return createHmac("sha256", secret).update(data, "utf8").digest("hex").toUpperCase();
}

export async function lookupAliExpressProduct(productUrl) {
  const { appKey, appSecret, accessToken } = config();
  const productId = extractAliExpressProductId(productUrl);
  const params = {
    app_key: appKey,
    format: "json",
    method,
    session: accessToken,
    sign_method: "sha256",
    ship_to_country: process.env.ALIEXPRESS_SHIP_TO_COUNTRY || "FR",
    target_currency: process.env.ALIEXPRESS_TARGET_CURRENCY || "EUR",
    target_language: process.env.ALIEXPRESS_TARGET_LANGUAGE || "FR",
    timestamp: new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, ""),
    v: "2.0",
    product_id: productId,
  };
  params.sign = sign(params, appSecret);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8", Accept: "application/json" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`AliExpress API HTTP ${response.status}`);
  if (body.error_response) throw new Error(`AliExpress API: ${body.error_response.sub_msg || body.error_response.msg || "requête refusée"}`);
  const result = body.aliexpress_ds_product_get_response?.result || body.result;
  const base = result?.ae_item_base_info_dto;
  if (!base) throw new Error("AliExpress n’a pas renvoyé la fiche produit. Vérifie l’accès API et le lien.");
  const skuRows = result.ae_item_sku_info_dtos?.ae_item_sku_info_d_t_o;
  const skus = Array.isArray(skuRows) ? skuRows : skuRows ? [skuRows] : [];
  const prices = skus.map(sku => Number(sku.offer_sale_price ?? sku.sku_price)).filter(price => Number.isFinite(price) && price >= 0);
  const store = result.ae_store_info || {};
  const imageString = result.ae_multimedia_info_dto?.image_urls || "";
  const image = imageString.split(";").find(Boolean) || "";
  return {
    productId: String(base.product_id || productId),
    name: String(store.store_name || `Vendeur AliExpress ${store.store_id || ""}`).trim(),
    sellerId: store.store_id ? String(store.store_id) : null,
    price: prices.length ? Math.min(...prices) : null,
    currency: skus[0]?.currency_code || base.currency_code || process.env.ALIEXPRESS_TARGET_CURRENCY || "EUR",
    deliveryDays: Number(result.logistics_info_dto?.delivery_time) || null,
    image,
    url: `https://www.aliexpress.com/item/${base.product_id || productId}.html`,
    rating: store.item_as_described_rating ? Number(store.item_as_described_rating) : null,
    skuCount: skus.length,
  };
}
