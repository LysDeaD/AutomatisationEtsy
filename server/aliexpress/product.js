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

function asList(value) { return Array.isArray(value) ? value : value ? [value] : []; }

function plainText(value, maxLength = 12000) {
  return String(value || "")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, "&")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(?:p|div|li|h[1-6]|tr|br)\s*>/gi, "\n").replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/[\t ]+/g, " ").replace(/\n\s*/g, "\n").trim().slice(0, maxLength);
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
  const media = result.ae_multimedia_info_dto || {};
  const packageInfo = result.package_info_dto || {};
  const logistics = result.logistics_info_dto || {};
  const properties = asList(result.ae_item_properties?.ae_item_property).map(property => ({
    name: property.attr_name || null,
    value: property.attr_value || null,
    unit: property.attr_value_unit || null,
    range: property.attr_value_start != null || property.attr_value_end != null ? { min: property.attr_value_start ?? null, max: property.attr_value_end ?? null } : null,
  }));
  const skuDetails = skus.map(sku => ({
    sku: sku.sku_code || null,
    price: sku.offer_sale_price ?? sku.sku_price ?? null,
    originalPrice: sku.sku_price ?? null,
    bulkPrice: sku.offer_bulk_sale_price ?? null,
    currency: sku.currency_code || base.currency_code || TARGET_CURRENCY,
    available: sku.sku_stock ?? null,
    stock: sku.sku_available_stock ?? sku.ipm_sku_stock ?? null,
    minimumBulkOrder: sku.sku_bulk_order ?? null,
    options: asList(sku.ae_sku_property_dtos?.ae_sku_property_d_t_o).map(option => ({
      name: option.sku_property_name || null,
      value: option.sku_property_value || option.property_value_definition_name || null,
    })),
  }));
  const productDetails = {
    title: base.subject || null,
    productId: String(base.product_id || productId),
    categoryId: base.category_id ?? null,
    status: base.product_status_type || null,
    removalReason: base.ws_display || null,
    removedAt: base.ws_offline_date ?? null,
    createdAt: base.gmt_create ?? null,
    modifiedAt: base.gmt_modified ?? null,
    description: plainText(base.detail || base.mobile_detail),
    reviewCount: base.evaluation_count ?? null,
    averageProductRating: base.avg_evaluation_rating ?? null,
    sellerAccountId: base.owner_member_seq_long ?? null,
    variants: skuDetails,
    attributes: properties,
    images: imageString.split(";").map(url => url.trim()).filter(Boolean).map(url => url.startsWith("http://") ? url.replace("http://", "https://") : url),
    videos: asList(media.ae_video_dtos?.ae_video_d_t_o).map(video => ({ type: video.media_type || null, status: video.media_status || null, poster: video.poster_url || null })),
    package: {
      length: packageInfo.package_length ?? null,
      width: packageInfo.package_width ?? null,
      height: packageInfo.package_height ?? null,
      grossWeight: packageInfo.gross_weight ?? null,
      baseUnit: packageInfo.base_unit ?? null,
      productUnit: packageInfo.product_unit ?? null,
      packageType: packageInfo.package_type ?? null,
    },
    delivery: { country: logistics.ship_to_country || country, days: logistics.delivery_time ?? null },
    seller: {
      name: store.store_name || null,
      id: store.store_id ?? null,
      itemAsDescribedRating: store.item_as_described_rating ?? null,
      communicationRating: store.communication_rating ?? null,
      shippingSpeedRating: store.shipping_speed_rating ?? null,
    },
  };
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
    productDetails,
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
