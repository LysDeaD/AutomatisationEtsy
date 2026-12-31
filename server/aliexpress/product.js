import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { summarizeSkuPrices } from "./prices.js";
import { AliExpressPageError, fetchProductMetadata } from "./page-metadata.js";

const bridge = fileURLToPath(new URL("./importer_bridge.py", import.meta.url));
let running = false;

export function extractAliExpressProductId(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error("Colle un lien produit AliExpress valide."); }
  if (url.protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*aliexpress\.(?:com|us|ru|es|fr|it|de|nl|pl|pt|tr|kr|jp|br|mx|au|ca|co\.uk)$/i.test(url.hostname)) {
    throw new Error("Le lien doit être une adresse HTTPS d’AliExpress.");
  }
  const id = url.pathname.match(/\/item\/(\d{8,24})(?:\.html)?(?:\/|$)/i)?.[1]
    || url.searchParams.get("productId") || url.searchParams.get("product_id");
  if (!id || !/^\d{8,24}$/.test(id)) throw new Error("Identifiant produit introuvable dans ce lien.");
  return id;
}

function amount(value) {
  if (value == null || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function imageUrl(value) {
  try {
    const url = new URL(String(value).startsWith("//") ? "https:" + value : value);
    return ["https:", "http:"].includes(url.protocol) ? url.href.replace(/^http:/, "https:") : null;
  } catch { return null; }
}

export function normalizeImportedProduct(payload, id) {
  const product = payload?.product;
  if (!product || !product.name) throw new Error("AliExpress n’a pas fourni de fiche produit exploitable.");
  const currency = String(product.currency || "").toUpperCase();
  const skus = Array.isArray(product.skus) ? product.skus : [];
  const props = Array.isArray(product.props) ? product.props : [];
  const variants = skus.map(sku => ({
    id: String(sku.id), price: amount(sku.calculated_price),
    originalPrice: amount(sku.full_price), discountPrice: amount(sku.discount_price),
    stock: amount(sku.available_count), options: (sku.prop_values || []).map(pair => {
      const prop = props.find(p => String(p.id) === String(pair.prop_id));
      const value = prop?.values?.find(v => String(v.id) === String(pair.value_id));
      return { name: prop?.name || null, value: value?.name || null, ...pair };
    }),
  }));
  const priceRows = variants.map(v => ({
    offer_sale_price: v.price, sku_price: v.originalPrice, currency_code: currency
  }));
  if (!priceRows.length && amount(product.displayPrice) !== null) priceRows.push({sku_price:amount(product.displayPrice), currency_code:currency});
  const summary = summarizeSkuPrices(priceRows, currency || "UNKNOWN");
  const images = (Array.isArray(product.images) ? product.images : []).map(imageUrl).filter(Boolean);
  const raw = payload.raw || {};
  const freight = raw.webGeneralFreightCalculateComponent?.originalLayoutResultList?.[0]?.bizData || {};
  const shippingCurrency = freight.displayCurrency || freight.currency || currency;
  const shipping = shippingCurrency === currency ? amount(product.shipping_fee) : null;
  const seller = raw.sellerComponent?.storeName || raw.storeComponent?.storeName || null;
  const deliveryDays = amount(freight.deliveryDayMax ?? freight.deliveryDayMin);
  const characteristics = Array.isArray(raw.productPropComponent?.props)
    ? raw.productPropComponent.props.map(p => ({name:p.attrName || null, values:[{name:p.attrValue || null}]})) : [];

  const details = {
    title: product.name, productId: String(product.id || id), images,
    attributes: characteristics, variationProperties: props, variants, shippingFee: shipping, currency: currency || null,
    delivery: { days: deliveryDays, carrier: freight.deliveryProviderName || null },
    description: null,
    seller: { name: seller, rating: raw.storeFeedbackComponent?.sellerPositiveRate ?? null,
      country: raw.sellerComponent?.countryCompleteName || null },
    descriptionUrl: imageUrl(raw.productDescComponent?.descriptionUrl), source: payload.source || "aliexpress-importer"
  };
  return {
    productId: String(product.id || id), url: `https://www.aliexpress.com/item/${id}.html`,
    name: seller || null, image: images[0] || null, ...summary, currency: currency || null,
    shippingFee: shipping, deliveryDays, skuCount: variants.length,
    markets: [{ country: "Destination du navigateur", ...summary, currency: currency || null, shippingFee: shipping, deliveryDays }],
    failedMarkets: 0, productDetails: details, rawData: raw,
    warning: payload.source === "browser-page" ? "Lecture de la page actuelle. Les variantes et frais non affichés restent à compléter." : null
  };
}

function runImporter(id, host) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.ALI_PYTHON || "python3", [bridge], {
      stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32"
    });
    let output = "", finished = false;
    const stop = () => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill();
      } catch {}
    };
    const finish = (error, value) => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => {
      stop(); finish(new Error("AliExpress met trop de temps à répondre. Réessaie plus tard."));
    }, 65000);
    child.on("error", () => finish(Object.assign(new Error("Le lecteur AliExpress n’est pas installé sur le serveur."), {code:"reader_missing"})));
    child.stdout.on("data", chunk => {
      output += chunk.toString();
      if (output.length > 8_000_000) {
        stop(); finish(new Error("La fiche AliExpress dépasse la taille maximale."));
      }
    });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.on("close", code => {
      if (finished) return;
      if (code !== 0) return finish(Object.assign(new Error("Lecture du navigateur impossible."), {code:"reader_exit"}));
      try { finish(null, JSON.parse(output)); }
      catch { finish(Object.assign(new Error("Réponse du lecteur AliExpress invalide."), {code:"reader_output"})); }
    });
    child.stdin.end(JSON.stringify({id, host}));
  });
}

export async function lookupAliExpressProduct(productUrl) {
  const id = extractAliExpressProductId(productUrl);
  if (running) throw new Error("Une lecture AliExpress est déjà en cours. Réessaie dans un instant.");
  running = true;
  const host = new URL(productUrl).hostname;
  try {
    try { return normalizeImportedProduct(await runImporter(id, host), id); }
    catch (browserError) {
      try { return await fetchProductMetadata(id, host); }
      catch (pageError) {
        const error = pageError instanceof AliExpressPageError ? pageError :
          new AliExpressPageError("unknown", "La lecture AliExpress a échoué depuis le serveur.");
        console.warn("AliExpress lookup unavailable", {
          page: error.code,
          browser: browserError?.code || "reader_failed"
        });
        throw error;
      }
    }
  } finally { running = false; }
}
