import { callAliExpress } from "./top-client.js";
import { summarizeSkuPrices } from "./prices.js";
import { extractAliExpressProductId } from "./product.js";

const REFERENCE_COUNTRIES = ["FR", "DE", "US", "BR", "KR"];
const TARGET_CURRENCY = "EUR";
const TARGET_LANGUAGE = "FR";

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

export async function lookupAliExpressCountry(productId, country, credentials, fetchPage = fetch) {
  const body = await callAliExpress("aliexpress.ds.product.get", { product_id: productId, ship_to_country: country, target_currency: TARGET_CURRENCY, target_language: TARGET_LANGUAGE }, credentials, fetchPage);
  const result = body.result;
  const base = result?.ae_item_base_info_dto;
  if (!base) throw new Error(`AliExpress n’a pas renvoyé la fiche pour ${country}.`);
  const skuRows = result.ae_item_sku_info_dtos?.ae_item_sku_info_d_t_o;
  const skus = Array.isArray(skuRows) ? skuRows : skuRows ? [skuRows] : [];
  const priceSummary = summarizeSkuPrices(skus, base.currency_code || TARGET_CURRENCY);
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
    id: sku.id || sku.sku_code || null, sku: sku.sku_code || null, skuAttr: sku.id || null,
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
    ...priceSummary,
    deliveryDays: Number(result.logistics_info_dto?.delivery_time) || null,
    skuCount: skus.length, shippingFee: null,
    productId: String(base.product_id || productId),
    name: store.store_name || null,
    sellerId: store.store_id ? String(store.store_id) : null,
    image: image.startsWith("http://") ? image.replace("http://", "https://") : image,
    rating: store.item_as_described_rating ? Number(store.item_as_described_rating) : null,
    productDetails,
  };
}

export async function lookupOfficialAliExpressProduct(productUrl, userCredentials = null, fetchPage = fetch) {
  const productId = extractAliExpressProductId(productUrl);
  const credentials = userCredentials ? { appKey:userCredentials.appKey, appSecret:userCredentials.appSecret, accessToken:userCredentials.accessToken } : null;
  const configured = credentials?.appKey && credentials?.appSecret && credentials?.accessToken;
  if (!configured) throw new Error("Configure tes identifiants AliExpress dans Connexion API pour consulter un produit.");
  // Stop immediately on application or session errors before requesting every market.
  const first = await lookupAliExpressCountry(productId, REFERENCE_COUNTRIES[0], credentials, fetchPage)
    .then(value => ({status:"fulfilled",value}), reason => ({status:"rejected",reason}));
  if (first.status === "rejected" && ["invalid_app_key","invalid_session","network_error"].includes(first.reason?.code)) throw first.reason;
  const settled = [first, ...await Promise.allSettled(REFERENCE_COUNTRIES.slice(1).map(country => lookupAliExpressCountry(productId, country, credentials, fetchPage)))];
  const markets = settled.filter(item => item.status === "fulfilled").map(item => item.value);
  if (!markets.length) {
    const failure = settled.find(item => item.status === "rejected");
    throw failure?.reason || new Error("AliExpress n’a renvoyé aucun marché de référence.");
  }
  const primary = markets.find(market => market.country === "FR") || markets[0];
  return {
    ...primary,
    productDetails: {...primary.productDetails, source:"official-api"},
    warning: "Données récupérées via la connexion officielle AliExpress. Vérifie la variante et le port.",
    url: `https://www.aliexpress.com/item/${primary.productId || productId}.html`,
    markets: markets.map(({country,price,originalPrice,discountPercent,currency,deliveryDays}) => ({country,price,originalPrice,discountPercent,currency,deliveryDays})),
    failedMarkets: settled.filter(item => item.status === "rejected").length,
  };
}
