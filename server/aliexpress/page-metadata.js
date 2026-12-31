import { summarizeSkuPrices } from "./prices.js";

export class AliExpressPageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AliExpressPageError";
    this.code = code;
  }
}

function decode(value) {
  const named = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
  return String(value || "").replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (whole, entity) => {
    if (entity[0] !== "#") return named[entity.toLowerCase()] ?? whole;
    const n = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  }).trim();
}

function metaTags(html) {
  const tags = {};
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = {};
    for (const a of match[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4]);
    }
    const key = (attrs.property || attrs.name || "").toLowerCase();
    if (key && attrs.content) tags[key] = attrs.content;
  }
  return tags;
}

function matchesProductUrl(value, id) {
  try {
    const url = new URL(value.startsWith("//") ? "https:" + value : value);
    return /(^|\.)aliexpress\.(?:com|us|ru|es|fr|it|de|nl|pl|pt|tr|kr|jp|br|mx|au|ca|co\.uk)$/i.test(url.hostname)
      && url.pathname.match(/\/item\/(\d+)(?:\.html)?(?:\/|$)/i)?.[1] === id;
  } catch { return false; }
}

// Read only explicit product metadata. A page may expose a title and image while
// withholding prices and seller information until its interactive page loads.
export function parseProductMetadata(html, id, pageUrl = "") {
  const tags = metaTags(html);
  if (tags["og:type"]?.toLowerCase() !== "product" || !tags["og:title"] ||
      !matchesProductUrl(tags["og:url"] || pageUrl, id)) {
    throw new AliExpressPageError("no_product", "La page reçue ne contient pas la fiche du produit. AliExpress peut demander une vérification.");
  }
  const title = tags["og:title"].replace(/\s*[-–|]\s*AliExpress(?:\s+\d+)?\s*$/i, "").slice(0, 500);
  let image = null;
  try {
    const u = new URL(tags["og:image"]);
    if (u.protocol === "https:") image = u.href;
  } catch {}
  const currency = /^[A-Z]{3}$/.test(tags["product:price:currency"] || "") ? tags["product:price:currency"] : null;
  const rawPrice = tags["product:price:amount"];
  const price = currency && rawPrice && /^\d+(?:\.\d+)?$/.test(rawPrice) ? Number(rawPrice) : null;
  const summary = summarizeSkuPrices(price === null ? [] : [{sku_price:price, currency_code:currency}], currency || "UNKNOWN");
  const productDetails = {
    title, productId: id, images: image ? [image] : [], attributes: [], variationProperties: [],
    variants: [], shippingFee: null, currency, delivery: {days:null, carrier:null},
    description: null, seller: {name:null, rating:null, country:null}, source:"page-metadata"
  };
  return {
    productId:id, url:"https://www.aliexpress.com/item/" + id + ".html", name:null, image,
    ...summary, currency, shippingFee:null, deliveryDays:null, skuCount:0,
    markets:[{country:"Destination de la page", ...summary, currency, shippingFee:null, deliveryDays:null}],
    failedMarkets:0, productDetails, rawData:tags,
    warning:"Lecture partielle de la page publique. Vérifie le titre et complète le vendeur, le prix et le port si AliExpress ne les affiche pas."
  };
}

export async function fetchProductMetadata(id, hostname, fetchPage = fetch) {
  const allowed = /^(?:[a-z0-9-]+\.)*aliexpress\.(?:com|us|ru|es|fr|it|de|nl|pl|pt|tr|kr|jp|br|mx|au|ca|co\.uk)$/i;
  if (!/^\d{8,24}$/.test(id) || !allowed.test(hostname)) throw new AliExpressPageError("invalid_url", "Lien AliExpress invalide.");
  let url = new URL("https://" + hostname + "/item/" + id + ".html");
  const signal = AbortSignal.timeout(15000);
  try {
    for (let i=0; i<4; i++) {
      const response = await fetchPage(url, {redirect:"manual", signal, headers:{Accept:"text/html"}});
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) break;
        const next = new URL(location, url);
        if (next.protocol !== "https:" || !allowed.test(next.hostname) || !matchesProductUrl(next.href, id)) {
          throw new AliExpressPageError("redirect", "AliExpress redirige vers une autre page. Ouvre la fiche et vérifie le lien.");
        }
        url = next; continue;
      }
      if ([401, 403, 429].includes(response.status)) {
        throw new AliExpressPageError("access_limited", "AliExpress limite l’accès depuis le serveur (HTTP " + response.status + "). Tu peux saisir les informations manuellement.");
      }
      if (!response.ok || !response.body) {
        throw new AliExpressPageError("http_error", "AliExpress ne répond pas correctement (HTTP " + response.status + "). Réessaie plus tard.");
      }
      const reader = response.body.getReader(), chunks = [];
      let size = 0;
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2_000_000) {
          await reader.cancel();
          throw new AliExpressPageError("too_large", "La page AliExpress dépasse la taille maximale de lecture.");
        }
        chunks.push(Buffer.from(value));
      }
      return parseProductMetadata(Buffer.concat(chunks).toString("utf8"), id, url.href);
    }
    throw new AliExpressPageError("redirect", "AliExpress a redirigé la lecture trop de fois.");
  } catch (error) {
    if (error instanceof AliExpressPageError) throw error;
    if (signal.aborted || error.name === "TimeoutError" || error.name === "AbortError") {
      throw new AliExpressPageError("timeout", "AliExpress met trop de temps à répondre au serveur. Réessaie plus tard.");
    }
    throw new AliExpressPageError("network", "Le serveur ne parvient pas à joindre AliExpress. Réessaie plus tard ou saisis le fournisseur manuellement.");
  }
}
