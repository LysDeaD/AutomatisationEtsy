import { createHmac } from "node:crypto";

const endpoint = "https://eco.taobao.com/router/rest";
const method = "aliexpress.ds.product.get";
// Representative markets for cross-country product-price and delivery-time comparison.
const REFERENCE_COUNTRIES = ["DE", "US", "FR", "BR", "KR"];
const TARGET_CURRENCY = "EUR";
const TARGET_LANGUAGE = "FR";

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
  if (url.protocol !== "https:" || !/(^|\.)aliexpress\.(?:com|us|ru|es|fr|it|de|nl|pl|pt|tr|kr|jp|br|mx|au|ca|co\.uk)$/i.test(url.hostname)) {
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

async function lookupCountry(productId, country, { appKey, appSecret, accessToken }) {
  const params = {
    app_key: appKey,
    format: "json",
    method,
    session: accessToken,
    sign_method: "sha256",
    ship_to_country: country,
    target_currency: TARGET_CURRENCY,
    target_language: TARGET_LANGUAGE,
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
  if (!base) throw new Error(`AliExpress n’a pas renvoyé la fiche pour ${country}.`);
  const skuRows = result.ae_item_sku_info_dtos?.ae_item_sku_info_d_t_o;
  const skus = Array.isArray(skuRows) ? skuRows : skuRows ? [skuRows] : [];
  const prices = skus.map(sku => Number(sku.offer_sale_price ?? sku.sku_price)).filter(price => Number.isFinite(price) && price >= 0);
  const originalPrices = skus.map(sku => Number(sku.sku_price)).filter(price => Number.isFinite(price) && price > 0);
  const originalPrice = originalPrices.length ? Math.min(...originalPrices) : null;
  const salePrice = prices.length ? Math.min(...prices) : null;
  const store = result.ae_store_info || {};
  const imageString = result.ae_multimedia_info_dto?.image_urls || "";
  const image = imageString.split(";").find(Boolean) || "";
  return {
    country,
    price: salePrice,
    originalPrice,
    discountPercent: originalPrice && salePrice !== null && originalPrice > salePrice ? Math.round((1 - salePrice / originalPrice) * 100) : 0,
    currency: skus[0]?.currency_code || base.currency_code || TARGET_CURRENCY,
    deliveryDays: Number(result.logistics_info_dto?.delivery_time) || null,
    skuCount: skus.length,
    productId: String(base.product_id || productId),
    name: String(store.store_name || `Vendeur AliExpress ${store.store_id || ""}`).trim(),
    sellerId: store.store_id ? String(store.store_id) : null,
    image: image.startsWith("http://") ? image.replace("http://", "https://") : image,
    rating: store.item_as_described_rating ? Number(store.item_as_described_rating) : null,
  };
}

export async function lookupAliExpressProduct(productUrl, userCredentials = null) {
  const productId = extractAliExpressProductId(productUrl);
  const credentials = userCredentials ? { appKey:userCredentials.appKey, appSecret:userCredentials.appSecret, accessToken:userCredentials.accessToken } : null;
  const configured = credentials?.appKey && credentials?.appSecret && credentials?.accessToken;
  if (!configured) {
    const samples = { DE: [10.49, 16], US: [11.99, 22], FR: [9.99, 15], BR: [13.49, 28], KR: [12.49, 20] };
    const markets = REFERENCE_COUNTRIES.map(country => ({ country, price: samples[country][0], currency: TARGET_CURRENCY, deliveryDays: samples[country][1] }));
    return { simulated: true, name: "Fournisseur AliExpress (simulation)", productId, url: productUrl,
      price: 9.99, currency: TARGET_CURRENCY, deliveryDays: 15, image: "", skuCount: 1,
      markets, failedMarkets: 0 };
  }
  const settled = await Promise.allSettled(REFERENCE_COUNTRIES.map(country => lookupCountry(productId, country, credentials)));
  const markets = settled.filter(item => item.status === "fulfilled").map(item => item.value);
  if (!markets.length) {
    const failure = settled.find(item => item.status === "rejected");
    throw new Error(failure?.reason?.message || "AliExpress n’a renvoyé aucun marché de référence.");
  }
  const primary = markets.find(market => market.country === "FR") || markets[0];
  return {
    ...primary,
    simulated: false,
    url: `https://www.aliexpress.com/item/${primary.productId || productId}.html`,
    markets,
    failedMarkets: settled.filter(item => item.status === "rejected").length,
  };
}
