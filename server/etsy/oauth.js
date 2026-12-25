import { orderDetailsFromReceipt } from "../order-insights.js";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { pool } from "../db/index.js";
import { logUserAction } from "../audit.js";
import { sendDiscordAlert } from "../discord.js";
import { decryptSecret } from "../secrets.js";

const API_BASE = "https://api.etsy.com/v3";
const AUTH_URL = "https://www.etsy.com/oauth/connect";
const TOKEN_URL = `${API_BASE}/public/oauth/token`;
const SCOPES = ["shops_r", "shops_w", "listings_r", "listings_w", "transactions_r", "transactions_w"];

// Site-wide settings only: the callback URL registered in every user's own Etsy app
// must point back here, and this key only encrypts OAuth tokens at rest in our own
// database. The Etsy app credentials themselves (keystring/shared secret) are no
// longer shared site-wide — each user supplies their own, see userEtsyCredentials().
function siteConfig() {
  const { ETSY_REDIRECT_URI, ETSY_TOKEN_ENCRYPTION_KEY } = process.env;
  if (!ETSY_REDIRECT_URI || !ETSY_TOKEN_ENCRYPTION_KEY) {
    throw new Error("Configure ETSY_REDIRECT_URI and ETSY_TOKEN_ENCRYPTION_KEY");
  }
  if (!ETSY_REDIRECT_URI.startsWith("https://")) throw new Error("ETSY_REDIRECT_URI must use HTTPS");
  const key = Buffer.from(ETSY_TOKEN_ENCRYPTION_KEY, "base64url");
  if (key.length !== 32) throw new Error("ETSY_TOKEN_ENCRYPTION_KEY must be 32 random bytes encoded as base64url");
  return { redirectUri: ETSY_REDIRECT_URI, encryptionKey: key };
}

// Each user pastes the keystring (API key) and shared secret of the Etsy app they
// created themselves in the Etsy Developer Portal. Stored encrypted per account,
// the same way AliExpress credentials are (see server/secrets.js).
export async function userEtsyCredentials(userAccountId) {
  const result = await pool.query(
    "SELECT credentials_encrypted FROM user_integrations WHERE user_account_id=$1 AND provider='etsy'",
    [userAccountId]
  );
  if (!result.rowCount) throw new Error("Ajoute d’abord ta clé API Etsy (keystring) et ton shared secret dans Connexions API.");
  const { keystring, sharedSecret, webhookSecret } = JSON.parse(decryptSecret(result.rows[0].credentials_encrypted));
  if (!keystring || !sharedSecret) throw new Error("La clé API Etsy enregistrée est incomplète; ressaisis-la dans Connexions API.");
  return { keystring, sharedSecret, webhookSecret: webhookSecret || null };
}

// Used only by the webhook route, before it knows whether this account has configured
// anything: returns null instead of throwing when there is no Etsy key on file yet, so
// the route can fall back to a site-wide ETSY_WEBHOOK_SECRET during a transition period.
export async function userEtsyWebhookSecret(userAccountId) {
  try { return (await userEtsyCredentials(userAccountId)).webhookSecret; }
  catch { return null; }
}

function encryptToken(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString("base64url")).join(".");
}

export function decryptToken(value) {
  const { encryptionKey } = siteConfig();
  const [iv, tag, body] = value.split(".").map(part => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

// `auth` carries both the Etsy OAuth access token and the credentials of the Etsy
// app it was issued by (that user's own keystring/shared secret), since Etsy
// requires both on every call.
async function etsyFetch(url, auth, options = {}) {
  const { accessToken, keystring, sharedSecret } = auth;
  const isFormBody = options.body instanceof URLSearchParams;
  const isMultipartBody = typeof FormData !== "undefined" && options.body instanceof FormData;
  const response = await fetch(url, {
    method: options.method || "GET",
    headers: {
      "x-api-key": `${keystring}:${sharedSecret}`,
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      ...(options.body !== undefined && !isMultipartBody ? { "Content-Type": options.contentType || (isFormBody ? "application/x-www-form-urlencoded" : "application/json") } : {}),
    },
    body: options.body === undefined ? undefined : isFormBody || isMultipartBody || typeof options.body === "string" ? options.body : JSON.stringify(options.body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Etsy API returned ${response.status}: ${result.error || result.message || "request failed"}`);
  return result;
}

export function buildAuthorizationUrl(credentials) {
  const { redirectUri } = siteConfig();
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: credentials.keystring,
    redirect_uri: redirectUri,
    scope: SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return { state, verifier, url: url.toString() };
}

export async function beginAuthorization(userAccountId) {
  const credentials = await userEtsyCredentials(userAccountId);
  const flow = buildAuthorizationUrl(credentials);
  await pool.query(
    "INSERT INTO etsy_oauth_states (state, code_verifier, expires_at, user_account_id) VALUES ($1, $2, NOW() + INTERVAL '10 minutes', $3)",
    [flow.state, flow.verifier, userAccountId]
  );
  return flow.url;
}

export async function completeAuthorization(code, state) {
  const { redirectUri, encryptionKey } = siteConfig();
  const pending = await pool.query(
    `SELECT u.api_paused FROM etsy_oauth_states x JOIN user_accounts u ON u.id=x.user_account_id
     WHERE x.state=$1 AND x.expires_at>NOW()`, [state]
  );
  if (!pending.rowCount) throw new Error("OAuth state is missing, expired, or already used");
  if (pending.rows[0].api_paused) throw new Error("Etsy connections are paused for this account");
  const consumed = await pool.query(
    "DELETE FROM etsy_oauth_states WHERE state = $1 AND expires_at > NOW() RETURNING code_verifier, user_account_id",
    [state]
  );
  if (!consumed.rowCount) throw new Error("OAuth state is missing, expired, or already used");
  const ownerId = consumed.rows[0].user_account_id;
  if (!ownerId) throw new Error("OAuth state has no account owner; apply migration 006");
  const credentials = await userEtsyCredentials(ownerId);

  const tokenResponse = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: credentials.keystring,
      redirect_uri: redirectUri,
      code,
      code_verifier: consumed.rows[0].code_verifier,
    }),
  });
  const tokens = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokens.access_token || !tokens.refresh_token) {
    throw new Error(`Etsy token exchange failed (${tokenResponse.status})`);
  }
  const userId = tokens.access_token.split(".")[0];
  if (!/^\d+$/.test(userId)) throw new Error("Etsy returned an invalid user ID");

  const userShops = await etsyFetch(`${API_BASE}/application/users/${userId}/shops`, { accessToken: tokens.access_token, ...credentials });
  // Etsy's getShopByOwnerUserId endpoint returns one shop object, not a paginated results list.
  const shops = Array.isArray(userShops.results)
    ? userShops.results
    : Array.isArray(userShops)
      ? userShops
      : userShops?.shop_id
        ? [userShops]
        : [];
  if (!shops.length) throw new Error(`No Etsy shop was returned (response fields: ${Object.keys(userShops || {}).join(", ") || "none"})`);

  const client = await pool.connect();
  const connectedShopIds = [];
  try {
    await client.query("BEGIN");
    for (const shop of shops) {
      const externalId = String(shop.shop_id);
      const name = String(shop.shop_name || `Etsy shop ${externalId}`).slice(0, 120);
      const inserted = await client.query(
        `INSERT INTO shops (name, platform, external_shop_id, owner_user_id)
         VALUES ($1, 'etsy', $2, $3)
         ON CONFLICT (platform, external_shop_id)
         DO UPDATE SET name = EXCLUDED.name
         WHERE shops.owner_user_id = EXCLUDED.owner_user_id
         RETURNING id`,
        [name, externalId, ownerId]
      );
      if (!inserted.rowCount) throw new Error("This Etsy shop belongs to another account");
      connectedShopIds.push({ id: inserted.rows[0].id, name });
      await client.query(
        `INSERT INTO etsy_connections
           (shop_id, etsy_user_id, access_token_encrypted, refresh_token_encrypted, access_token_expires_at, scopes)
         VALUES ($1, $2, $3, $4, NOW() + ($5 * INTERVAL '1 second'), $6)
         ON CONFLICT (shop_id) DO UPDATE SET
           etsy_user_id = EXCLUDED.etsy_user_id,
           access_token_encrypted = EXCLUDED.access_token_encrypted,
           refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
           access_token_expires_at = EXCLUDED.access_token_expires_at,
           scopes = EXCLUDED.scopes,
           updated_at = NOW()`,
        [inserted.rows[0].id, userId, encryptToken(tokens.access_token, encryptionKey),
         encryptToken(tokens.refresh_token, encryptionKey), Number(tokens.expires_in) || 3600,
         String(tokens.scope || "").split(" ").filter(Boolean)]
      );
    }
    await client.query("COMMIT");
    for (const shop of connectedShopIds) await logUserAction(ownerId, `Connexion Etsy autorisée pour « ${shop.name} ».`, shop.id);
    return connectedShopIds.map(shop => Number(shop.id));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Returns { accessToken, keystring, sharedSecret }: the OAuth token plus the
// credentials of the Etsy app (that shop owner's own API key) it belongs to.
async function validAccessToken(shopId) {
  const { encryptionKey } = siteConfig();
  const found = await pool.query(
    `SELECT c.access_token_encrypted, c.refresh_token_encrypted, c.access_token_expires_at,u.api_paused,s.owner_user_id
     FROM etsy_connections c JOIN shops s ON s.id=c.shop_id
     JOIN user_accounts u ON u.id=s.owner_user_id WHERE c.shop_id = $1`, [shopId]
  );
  if (!found.rowCount) throw new Error("Etsy shop is not connected");
  const connection = found.rows[0];
  if (connection.api_paused) throw new Error("Les connexions Etsy et AliExpress sont en pause pour ce compte.");
  const credentials = await userEtsyCredentials(connection.owner_user_id);
  if (new Date(connection.access_token_expires_at).getTime() > Date.now() + 60_000) {
    return { accessToken: decryptToken(connection.access_token_encrypted), ...credentials };
  }
  const refreshToken = decryptToken(connection.refresh_token_encrypted);
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: credentials.keystring, refresh_token: refreshToken }),
  });
  const tokens = await response.json().catch(() => ({}));
  if (!response.ok || !tokens.access_token || !tokens.refresh_token) {
    throw new Error(`Etsy token refresh failed (${response.status})`);
  }
  await pool.query(
    `UPDATE etsy_connections SET access_token_encrypted = $1, refresh_token_encrypted = $2,
       access_token_expires_at = NOW() + ($3 * INTERVAL '1 second'), updated_at = NOW()
     WHERE shop_id = $4`,
    [encryptToken(tokens.access_token, encryptionKey), encryptToken(tokens.refresh_token, encryptionKey),
     Number(tokens.expires_in) || 3600, shopId]
  );
  return { accessToken: tokens.access_token, ...credentials };
}

function listingPrice(price) {
  if (typeof price === "number") return price;
  const amount = Number(price?.amount);
  const divisor = Number(price?.divisor) || 1;
  return Number.isFinite(amount) ? amount / divisor : 0;
}

function listingImage(images) {
  if (!Array.isArray(images)) return null;
  const image = images.find(item => !item.is_deleted) || images[0];
  const url = image?.url_fullxfull || image?.url_570xN || image?.url_170x135 || image?.url_75x75;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

export async function syncActiveListings(shopId) {
  const connection = await pool.query(
    `SELECT s.external_shop_id FROM shops s
     JOIN etsy_connections c ON c.shop_id = s.id
     WHERE s.id = $1 AND s.platform = 'etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Etsy shop is not connected");
  const token = await validAccessToken(shopId);
  const etsyShopId = connection.rows[0].external_shop_id;
  let offset = 0;
  const listingsToSave = [];
  while (offset < 10_000) {
    const url = new URL(`${API_BASE}/application/shops/${etsyShopId}/listings`);
    url.search = new URLSearchParams({ state: "active", limit: "100", offset: String(offset), includes: "Images" }).toString();
    const page = await etsyFetch(url.toString(), token);
    const listings = Array.isArray(page.results) ? page.results : [];
    listingsToSave.push(...listings);
    if (listings.length < 100) break;
    offset += listings.length;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const listing of listingsToSave) {
      await client.query(
        `INSERT INTO products
           (shop_id, name, sale_price, sales_count, etsy_listing_id, etsy_listing_state, etsy_listing_url, etsy_views, etsy_quantity, etsy_image_url)
         VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (shop_id, etsy_listing_id) WHERE etsy_listing_id IS NOT NULL
         DO UPDATE SET name = EXCLUDED.name, sale_price = EXCLUDED.sale_price,
           etsy_listing_state = EXCLUDED.etsy_listing_state, etsy_listing_url = EXCLUDED.etsy_listing_url,
           etsy_views = EXCLUDED.etsy_views,
           etsy_quantity = COALESCE(EXCLUDED.etsy_quantity, products.etsy_quantity),
           etsy_out_of_stock = CASE WHEN EXCLUDED.etsy_quantity IS NULL THEN products.etsy_out_of_stock ELSE EXCLUDED.etsy_quantity = 0 END,
           etsy_image_url = COALESCE(EXCLUDED.etsy_image_url, products.etsy_image_url),
           updated_at = NOW()`,
        [shopId, String(listing.title || `Etsy listing ${listing.listing_id}`).slice(0, 200),
         listingPrice(listing.price), String(listing.listing_id), String(listing.state || "active"),
         listing.url || null, Number.isFinite(Number(listing.views)) ? Number(listing.views) : null,
         Number.isFinite(Number(listing.quantity)) ? Number(listing.quantity) : null, listingImage(listing.images)]
      );
    }
    await client.query("COMMIT");
    return listingsToSave.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getEtsyListingOptions(shopId) {
  const connection = await pool.query(
    `SELECT s.external_shop_id FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  const token = await validAccessToken(shopId);
  const etsyShopId = connection.rows[0].external_shop_id;
  const [shipping, readiness, taxonomy, sections, returnPolicies] = await Promise.all([
    etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/shipping-profiles?limit=100`, token),
    etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/readiness-state-definitions?limit=100`, token),
    etsyFetch(`${API_BASE}/application/seller-taxonomy/nodes`, token),
    etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/sections`, token),
    etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/policies/return`, token),
  ]);
  const categories = [];
  const visit = (nodes, parents = []) => {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const name = String(node.name || "").trim();
      const path = name ? [...parents, name] : parents;
      const children = Array.isArray(node.children) ? node.children : [];
      if (children.length) visit(children, path);
      else if (node.taxonomy_id != null || node.id != null) categories.push({ id: String(node.taxonomy_id ?? node.id), name: path.join(" › ") });
    }
  };
  visit(taxonomy.results || taxonomy);
  return {
    shippingProfiles: (shipping.results || []).filter(item => !item.is_deleted).map(item => ({ id: String(item.shipping_profile_id), name: String(item.title || `Profil ${item.shipping_profile_id}`) })),
    readinessProfiles: (readiness.results || []).map(item => ({ id: String(item.readiness_state_id), name: `${item.readiness_state === "ready_to_ship" ? "Prêt à expédier" : "Fabriqué sur commande"} · ${item.min_processing_days ?? item.min_processing_time ?? "?"}-${item.max_processing_days ?? item.max_processing_time ?? "?"} jours` })),
    sections: (sections.results || []).map(item => ({ id: String(item.shop_section_id), name: String(item.title || `Section ${item.shop_section_id}`) })),
    returnPolicies: (returnPolicies.results || []).map(item => ({ id: String(item.return_policy_id), name: `${item.accepts_returns ? "Retours acceptés" : "Pas de retour"} · ${item.accepts_exchanges ? "échanges acceptés" : "pas d’échange"}${item.return_deadline ? ` · ${item.return_deadline} jours` : ""}` })),
    categories,
  };
}

export async function getEtsyShopSettings(shopId) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  const token = await validAccessToken(shopId), shopIdEtsy = connection.rows[0].external_shop_id;
  const shop = await etsyFetch(`${API_BASE}/application/shops/${shopIdEtsy}`, token);
  const [sectionsResult, readinessResult, shippingResult] = await Promise.allSettled([
    etsyFetch(`${API_BASE}/application/shops/${shopIdEtsy}/sections`, token),
    etsyFetch(`${API_BASE}/application/shops/${shopIdEtsy}/readiness-state-definitions?limit=100`, token),
    etsyFetch(`${API_BASE}/application/shops/${shopIdEtsy}/shipping-profiles?limit=100`, token),
  ]);
  const shippingProfiles = shippingResult.status === "fulfilled" ? await Promise.all((shippingResult.value.results || []).map(async profile => {
    const destinations = await etsyFetch(`${API_BASE}/application/shops/${shopIdEtsy}/shipping-profiles/${profile.shipping_profile_id}/destinations`, token).catch(() => ({ results: [] }));
    return { ...profile, destinations: destinations.results || [] };
  })) : [];
  return {
    title: shop.title || "",
    announcement: shop.announcement || "",
    saleMessage: shop.sale_message || "",
    digitalSaleMessage: shop.digital_sale_message || "",
    canEdit: connection.rows[0].scopes.includes("shops_w"),
    shopName: shop.shop_name || shop.name || "",
    url: shop.url || "",
    currency: shop.currency_code || "",
    country: shop.shipping_from_country_iso || shop.shop_location_country_iso || "",
    languages: shop.languages || [],
    activeListings: Number(shop.listing_active_count) || 0,
    digitalListings: Number(shop.digital_listing_count) || 0,
    soldCount: Number(shop.transaction_sold_count) || 0,
    reviewCount: Number(shop.review_count) || 0,
    reviewAverage: Number(shop.review_average) || 0,
    favorites: Number(shop.num_favorers) || 0,
    isVacation: Boolean(shop.is_vacation),
    bannerUrl: shop.image_url_760x100 || "",
    iconUrl: shop.icon_url_fullxfull || "",
    policies: {
      welcome: shop.policy_welcome || "", payment: shop.policy_payment || "", shipping: shop.policy_shipping || "",
      refunds: shop.policy_refunds || "", additional: shop.policy_additional || "", privacy: shop.policy_privacy || "",
      sellerInfo: shop.policy_seller_info || "",
    },
    sections: sectionsResult.status === "fulfilled" ? (sectionsResult.value.results || []) : [],
    readinessProfiles: readinessResult.status === "fulfilled" ? (readinessResult.value.results || []) : [],
    shippingProfiles,
  };
}

export async function updateEtsyShopSettings(shopId, input) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("shops_w")) throw new Error("Reconnecte Etsy pour accorder le droit shops_w avant de modifier la boutique.");
  const token = await validAccessToken(shopId);
  const body = new URLSearchParams({
    title: input.title,
    announcement: input.announcement,
    sale_message: input.saleMessage,
    digital_sale_message: input.digitalSaleMessage,
    policy_welcome: input.policyWelcome || "",
    policy_payment: input.policyPayment || "",
    policy_shipping: input.policyShipping || "",
    policy_refunds: input.policyRefunds || "",
    policy_additional: input.policyAdditional || "",
    policy_privacy: input.policyPrivacy || "",
    policy_seller_info: input.policySellerInfo || "",
  });
  const shop = await etsyFetch(`${API_BASE}/application/shops/${connection.rows[0].external_shop_id}`, token, { method: "PUT", body });
  return {
    title: shop.title ?? input.title,
    announcement: shop.announcement ?? input.announcement,
    saleMessage: shop.sale_message ?? input.saleMessage,
    digitalSaleMessage: shop.digital_sale_message ?? input.digitalSaleMessage,
    canEdit: true,
    shopName: shop.shop_name || shop.name || "",
  };
}

async function shopWriteContext(shopId, scope = "shops_w") {
  const result = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!result.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!result.rows[0].scopes.includes(scope)) throw new Error(`Reconnecte Etsy pour accorder le droit ${scope}.`);
  return { etsyShopId: result.rows[0].external_shop_id, token: await validAccessToken(shopId) };
}

export async function saveEtsyShopSection(shopId, sectionId, title) {
  const { etsyShopId, token } = await shopWriteContext(shopId);
  const url = `${API_BASE}/application/shops/${etsyShopId}/sections${sectionId ? `/${sectionId}` : ""}`;
  return etsyFetch(url, token, { method: sectionId ? "PUT" : "POST", body: new URLSearchParams({ title }) });
}
export async function deleteEtsyShopSection(shopId, sectionId) {
  const { etsyShopId, token } = await shopWriteContext(shopId);
  return etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/sections/${sectionId}`, token, { method: "DELETE" });
}
export async function saveEtsyReadinessProfile(shopId, profileId, input) {
  const { etsyShopId, token } = await shopWriteContext(shopId);
  const body = new URLSearchParams({ readiness_state: input.readinessState, min_processing_time: String(input.minProcessingTime), max_processing_time: String(input.maxProcessingTime), processing_time_unit: input.processingTimeUnit });
  const url = `${API_BASE}/application/shops/${etsyShopId}/readiness-state-definitions${profileId ? `/${profileId}` : ""}`;
  return etsyFetch(url, token, { method: profileId ? "PUT" : "POST", body });
}
export async function deleteEtsyReadinessProfile(shopId, profileId) {
  const { etsyShopId, token } = await shopWriteContext(shopId);
  return etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/readiness-state-definitions/${profileId}`, token, { method: "DELETE" });
}
export async function saveEtsyShippingProfile(shopId, profileId, input) {
  const { etsyShopId, token } = await shopWriteContext(shopId);
  const profileUrl = `${API_BASE}/application/shops/${etsyShopId}/shipping-profiles${profileId ? `/${profileId}` : ""}`;
  let profile;
  if (profileId) {
    profile = await etsyFetch(profileUrl, token, { method: "PUT", body: new URLSearchParams({ title: input.title, origin_country_iso: input.originCountry }) });
    if (input.destinationId) {
      await etsyFetch(`${profileUrl}/destinations/${input.destinationId}`, token, { method: "PUT", body: new URLSearchParams({ primary_cost: String(input.primaryCost), secondary_cost: String(input.secondaryCost) }) });
    }
  } else {
    const body = new URLSearchParams({ title: input.title, origin_country_iso: input.originCountry, primary_cost: String(input.primaryCost), secondary_cost: String(input.secondaryCost), ...(input.destinationCountry ? { destination_country_iso: input.destinationCountry } : { destination_region: input.destinationRegion || "eu" }) });
    profile = await etsyFetch(profileUrl, token, { method: "POST", body });
  }
  return profile || {};
}
export async function deleteEtsyShippingProfile(shopId, profileId) {
  const { etsyShopId, token } = await shopWriteContext(shopId);
  return etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/shipping-profiles/${profileId}`, token, { method: "DELETE" });
}
export async function createEtsyShippingDestination(shopId, profileId, input) {
  const { etsyShopId, token } = await shopWriteContext(shopId);
  const body = new URLSearchParams({ primary_cost: String(input.primaryCost), secondary_cost: String(input.secondaryCost), ...(input.destinationCountry ? { destination_country_iso: input.destinationCountry } : { destination_region: input.destinationRegion || "eu" }) });
  return etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/shipping-profiles/${profileId}/destinations`, token, { method: "POST", body });
}
export async function deleteEtsyShippingDestination(shopId, profileId, destinationId) {
  const { etsyShopId, token } = await shopWriteContext(shopId);
  return etsyFetch(`${API_BASE}/application/shops/${etsyShopId}/shipping-profiles/${profileId}/destinations/${destinationId}`, token, { method: "DELETE" });
}

export async function getEtsyVariationProperties(shopId, taxonomyId) {
  const connection = await pool.query(
    `SELECT s.external_shop_id FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  const token = await validAccessToken(shopId);
  const properties = await etsyFetch(`${API_BASE}/application/seller-taxonomy/nodes/${taxonomyId}/properties?supports_variations=true`, token);
  return (properties.results || []).filter(item => item.supports_variations && Array.isArray(item.possible_values) && item.possible_values.length)
    .map(item => ({
      id: String(item.property_id), name: String(item.name), scaleId: item.scale_id == null ? null : Number(item.scale_id),
      possibleValues: item.possible_values.map(String), possibleValueIds: Array.isArray(item.possible_values_ids) ? item.possible_values_ids.map(Number) : [],
    }));
}

export async function createEtsyDraftListing(shopId, input) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("listings_w")) throw new Error("Autorise listings_w en reconnectant Etsy pour créer une annonce.");
  const token = await validAccessToken(shopId);
  const body = new URLSearchParams({
    quantity: String(input.quantity),
    title: input.title,
    description: input.description,
    price: String(input.price),
    who_made: input.whoMade,
    when_made: input.whenMade,
    is_supply: String(Boolean(input.isSupply)),
    should_auto_renew: String(Boolean(input.shouldAutoRenew)),
    ...(input.sectionId ? { shop_section_id: String(input.sectionId) } : {}),
    ...(input.returnPolicyId ? { return_policy_id: String(input.returnPolicyId) } : {}),
    ...(input.tags?.length ? { tags: input.tags.join(",") } : {}),
    taxonomy_id: String(input.taxonomyId),
    shipping_profile_id: String(input.shippingProfileId),
    readiness_state_id: String(input.readinessStateId),
  });
  const result = await etsyFetch(`${API_BASE}/application/shops/${connection.rows[0].external_shop_id}/listings`, token, { method: "POST", body });
  const listingId = result.listing_id;
  if (!listingId) throw new Error("Etsy a répondu sans identifiant d’annonce.");
  return { listingId: String(listingId), listingUrl: `https://www.etsy.com/listing/${listingId}`, state: String(result.state || "draft") };
}

export async function updateEtsyListing(shopId, listingId, input) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("listings_w")) throw new Error("Autorise listings_w en reconnectant Etsy pour modifier une annonce.");
  const token = await validAccessToken(shopId);
  const body = new URLSearchParams({
    title: input.title,
    description: input.description,
    price: String(input.price),
    quantity: String(input.quantity),
    who_made: input.whoMade,
    when_made: input.whenMade,
    is_supply: String(Boolean(input.isSupply)),
    should_auto_renew: String(Boolean(input.shouldAutoRenew)),
    taxonomy_id: String(input.taxonomyId),
    shipping_profile_id: String(input.shippingProfileId),
    readiness_state_id: String(input.readinessStateId),
    ...(input.sectionId ? { shop_section_id: String(input.sectionId) } : {}),
    ...(input.returnPolicyId ? { return_policy_id: String(input.returnPolicyId) } : {}),
    tags: (input.tags || []).join(","),
  });
  const listing = await etsyFetch(`${API_BASE}/application/shops/${connection.rows[0].external_shop_id}/listings/${listingId}`, token, { method: "PATCH", body });
  if (Array.isArray(input.inventoryProducts)) {
    const products = input.inventoryProducts.map(product => ({
      sku: String(product.sku || ""),
      property_values: (product.property_values || []).map(property => ({
        property_id: Number(property.property_id), property_name: String(property.property_name || ""),
        scale_id: property.scale_id == null ? null : Number(property.scale_id),
        value_ids: (property.value_ids || []).map(Number), values: (property.values || []).map(String),
      })),
      offerings: (product.offerings || []).map(offer => ({
        price: Number(offer.price), quantity: Number(offer.quantity), is_enabled: offer.is_enabled !== false,
        ...(offer.readiness_state_id != null ? { readiness_state_id: Number(offer.readiness_state_id) } : {}),
      })),
    }));
    const inventory = input.inventory || {};
    await etsyFetch(`${API_BASE}/application/listings/${listingId}/inventory?max_variations_supported=3`, token, {
      method: "PUT", contentType: "application/json", body: {
        products,
        price_on_property: inventory.price_on_property || [],
        quantity_on_property: inventory.quantity_on_property || [],
        sku_on_property: inventory.sku_on_property || [],
        readiness_state_on_property: inventory.readiness_state_on_property || [],
      },
    });
  }
  const quantity = Array.isArray(input.inventoryProducts)
    ? input.inventoryProducts.reduce((sum, product) => sum + (product.offerings || []).reduce((subtotal, offer) => subtotal + (offer.is_enabled === false ? 0 : Number(offer.quantity) || 0), 0), 0)
    : input.quantity;
  await pool.query(
    `UPDATE products SET name=$1,sale_price=$2,etsy_quantity=$3,etsy_out_of_stock=($3=0),etsy_listing_state=COALESCE($4,etsy_listing_state),updated_at=NOW()
     WHERE shop_id=$5 AND etsy_listing_id=$6`,
    [input.title, input.price, quantity, listing.state || null, shopId, listingId]
  );
  return { listingId: String(listingId), state: listing.state || null, quantity };
}

export async function setEtsyDraftInventory(shopId, listingId, input) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("listings_w")) throw new Error("Autorise listings_w en reconnectant Etsy pour ajouter les variations.");
  const token = await validAccessToken(shopId);
  const definitions = (input.variations || []).slice(0, 3);
  if (!definitions.length) return { variations: 0 };
  const propertyIds = [513, 514, 516];
  const activePropertyIds = definitions.map((definition, index) => Number(definition.propertyId) || propertyIds[index]);
  const products = input.combinations.map(combo => ({
    sku: String(combo.sku || ""),
    offerings: [{ price: Number(combo.price), quantity: Number(combo.quantity), is_enabled: true, readiness_state_id: Number(input.readinessStateId) }],
    property_values: definitions.map((definition, index) => ({
      property_id: Number(definition.propertyId) || propertyIds[index], property_name: definition.name,
      scale_id: definition.scaleId ?? null,
      value_ids: definition.valueIds?.[String(combo.values[index])] ? [Number(definition.valueIds[String(combo.values[index])])] : [],
      values: [String(combo.values[index])],
    })),
  }));
  const body = {
    products,
    price_on_property: input.priceVaries ? activePropertyIds : [],
    quantity_on_property: input.quantityVaries ? activePropertyIds : [],
    sku_on_property: [], readiness_state_on_property: [],
  };
  await etsyFetch(`${API_BASE}/application/listings/${listingId}/inventory?max_variations_supported=3`, token, { method: "PUT", body, contentType: "application/json" });
  const total = products.reduce((sum, product) => sum + product.offerings[0].quantity, 0);
  await pool.query("UPDATE products SET etsy_quantity=$1,etsy_out_of_stock=($1=0),updated_at=NOW() WHERE shop_id=$2 AND etsy_listing_id=$3", [total, shopId, listingId]);
  return { variations: products.length, quantity: total };
}

export async function uploadEtsyListingImage(shopId, listingId, imageBytes, mimeType, fileName) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("listings_w")) throw new Error("Autorise listings_w en reconnectant Etsy pour ajouter une image.");
  const token = await validAccessToken(shopId);
  const form = new FormData();
  form.append("image", new Blob([imageBytes], { type: mimeType }), fileName);
  const result = await etsyFetch(`${API_BASE}/application/shops/${connection.rows[0].external_shop_id}/listings/${listingId}/images`, token, { method: "POST", body: form });
  const imageUrl = result.url_fullxfull || result.url_570xN || result.url_170x135 || null;
  await pool.query("UPDATE products SET etsy_image_url=COALESCE($1,etsy_image_url),updated_at=NOW() WHERE shop_id=$2 AND etsy_listing_id=$3", [imageUrl, shopId, listingId]);
  return { imageUrl };
}

export async function uploadEtsyListingVideo(shopId, listingId, videoBytes, fileName) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("listings_w")) throw new Error("Autorise listings_w en reconnectant Etsy pour ajouter une vidéo.");
  const token = await validAccessToken(shopId);
  const form = new FormData();
  form.append("video", new Blob([videoBytes]), fileName);
  form.append("name", fileName);
  return etsyFetch(`${API_BASE}/application/shops/${connection.rows[0].external_shop_id}/listings/${listingId}/videos`, token, { method: "POST", body: form });
}

export async function publishEtsyListing(shopId, listingId) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("listings_w")) throw new Error("Autorise listings_w en reconnectant Etsy pour publier l’annonce.");
  const token = await validAccessToken(shopId);
  await etsyFetch(`${API_BASE}/application/shops/${connection.rows[0].external_shop_id}/listings/${listingId}`, token, { method: "PATCH", body: new URLSearchParams({ state: "active" }) });
  await pool.query("UPDATE products SET etsy_listing_state='active',updated_at=NOW() WHERE shop_id=$1 AND etsy_listing_id=$2", [shopId, listingId]);
  return { state: "active", listingUrl: `https://www.etsy.com/listing/${listingId}` };
}

// Looks up which account owns a given Etsy shop, from the shop_id Etsy puts in every
// webhook payload. The webhook route uses this to verify the signature with that
// owner's own webhook secret before trusting and processing the payload.
export async function etsyShopOwner(externalShopId) {
  if (!/^\d+$/.test(String(externalShopId || ""))) return null;
  const result = await pool.query(
    `SELECT s.owner_user_id FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.platform='etsy' AND s.external_shop_id=$1`, [String(externalShopId)]
  );
  return result.rowCount ? Number(result.rows[0].owner_user_id) : null;
}

// Etsy sends notifications for individual objects. Fetch the authoritative current
// object instead of trusting the small webhook payload to contain every field.
export async function processEtsyWebhook(payload) {
  const eventType = String(payload?.event_type || "");
  const externalShopId = String(payload?.shop_id || "");
  if (!/^\d+$/.test(externalShopId)) throw new Error("Etsy webhook is missing shop ID");
  const shopResult = await pool.query(
    `SELECT s.id, s.external_shop_id,s.owner_user_id,u.api_paused FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     JOIN user_accounts u ON u.id=s.owner_user_id
     WHERE s.platform='etsy' AND s.external_shop_id=$1`, [externalShopId]
  );
  if (!shopResult.rowCount) return { ignored: true };
  if (shopResult.rows[0].api_paused) return { ignored: true, paused: true };
  const shopId = shopResult.rows[0].id;

  if (eventType.startsWith("order.")) {
    const resourceUrl = new URL(String(payload.resource_url || ""));
    if (!["api.etsy.com", "openapi.etsy.com"].includes(resourceUrl.hostname)) throw new Error("Unexpected Etsy resource host");
    const receiptMatch = resourceUrl.pathname.match(/\/receipts\/(\d+)\/?$/);
    if (!receiptMatch || !["order.paid", "order.shipped", "order.delivered", "order.canceled"].includes(eventType)) {
      throw new Error("Invalid Etsy order webhook");
    }
    const status = ({"order.paid":"received", "order.shipped":"shipped", "order.delivered":"delivered", "order.canceled":"cancelled"})[eventType];
    const previous = await pool.query("SELECT status FROM orders WHERE shop_id=$1 AND external_order_id=$2", [shopId, receiptMatch[1]]);
    const updatedOrder = await pool.query(
      `INSERT INTO orders(shop_id,external_order_id,status,sale_amount,progress_bucket) VALUES($1,$2,$3,0,CASE WHEN $3='cancelled' THEN 'problems' ELSE 'new' END)
       ON CONFLICT(shop_id,external_order_id) DO UPDATE SET
         status=CASE WHEN orders.status='cancelled' OR (orders.status='delivered' AND EXCLUDED.status IN ('received','shipped'))
           OR (orders.status='shipped' AND EXCLUDED.status='received') THEN orders.status ELSE EXCLUDED.status END,
         progress_bucket=CASE WHEN EXCLUDED.status='cancelled' AND orders.status<>'cancelled' THEN 'problems' ELSE orders.progress_bucket END,
         progress_step_id=CASE WHEN EXCLUDED.status='cancelled' AND orders.status<>'cancelled' THEN NULL ELSE orders.progress_step_id END,
         updated_at=NOW() RETURNING status`, [shopId, receiptMatch[1], status]
    );
    // Refresh the order snapshot without changing the event's status.
    try {
      const token = await validAccessToken(shopId);
      const response = await etsyFetch(API_BASE + "/application/shops/" + externalShopId + "/receipts/" + receiptMatch[1], token);
      const receipt = response.results?.[0] || response;
      if (String(receipt.receipt_id) === receiptMatch[1]) {
        const db = await pool.connect();
        try {
          await db.query("BEGIN");
          const timestamp = Number(receipt.create_timestamp);
          const purchaseDate = receipt.create_timestamp != null && Number.isFinite(timestamp) && timestamp > 0
            ? new Date(timestamp * 1000).toISOString() : null;
          const saved = await db.query(
            "UPDATE orders SET etsy_order_details=$1::jsonb,purchase_date=COALESCE($2,purchase_date),sale_amount=$3,updated_at=NOW() WHERE shop_id=$4 AND external_order_id=$5 RETURNING id",
            [JSON.stringify(orderDetailsFromReceipt(receipt)), purchaseDate, listingPrice(receipt.grandtotal), shopId, receiptMatch[1]]
          );
          for (const line of Array.isArray(receipt.transactions) ? receipt.transactions : []) {
            if (line.transaction_id == null || line.listing_id == null) continue;
            await db.query(
              "INSERT INTO etsy_order_lines(shop_id,transaction_id,listing_id,quantity,order_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(shop_id,transaction_id) DO UPDATE SET listing_id=EXCLUDED.listing_id,quantity=EXCLUDED.quantity,order_id=EXCLUDED.order_id,updated_at=NOW()",
              [shopId,String(line.transaction_id),String(line.listing_id),Math.max(0,Number(line.quantity)||0),saved.rows[0].id]
            );
          }
          await db.query("COMMIT");
        } catch (error) { await db.query("ROLLBACK"); throw error; }
        finally { db.release(); }
      }
    } catch (error) { console.error("Etsy order details refresh failed:", error.message); }
    const orderAction = ({"order.paid":"paiement reçu", "order.shipped":"expédiée", "order.delivered":"livrée", "order.canceled":"annulée"})[eventType];
    await logUserAction(shopResult.rows[0].owner_user_id, `Webhook Etsy : commande #${receiptMatch[1]} ${orderAction}.`, shopId);
    if (!previous.rowCount || previous.rows[0].status !== updatedOrder.rows[0].status) {
      const event = eventType === "order.paid" || eventType === "order.canceled" ? "orders" : "shipments";
      await sendDiscordAlert(shopResult.rows[0].owner_user_id, event, {
        title: eventType === "order.paid" ? "Nouvelle commande Etsy" : eventType === "order.canceled" ? "Commande Etsy annulée" : eventType === "order.shipped" ? "Commande Etsy expédiée" : "Commande Etsy livrée",
        fields: [{ name: "Commande Etsy", value: `#${receiptMatch[1]}` }, { name: "Statut", value: orderAction }],
        color: eventType === "order.canceled" ? 0xed4245 : 0x57f287
      });
    }
    return { ok: true };
  }

  if (eventType.startsWith("listing.")) {
    const listingId = String(payload.listing_id || new URL(String(payload.resource_url || "")).pathname.match(/\/listings\/(\d+)/)?.[1] || "");
    if (!/^\d+$/.test(listingId) || !["listing.created", "listing.updated", "listing.deleted"].includes(eventType)) throw new Error("Invalid Etsy listing webhook");
    if (eventType === "listing.deleted") {
      const deleted = await pool.query(`UPDATE products SET etsy_listing_state='deleted', etsy_quantity=0, etsy_out_of_stock=TRUE, updated_at=NOW()
        WHERE shop_id=$1 AND etsy_listing_id=$2 AND etsy_listing_state IS DISTINCT FROM 'deleted' RETURNING name`, [shopId, listingId]);
      await logUserAction(shopResult.rows[0].owner_user_id, `Webhook Etsy : annonce #${listingId} supprimée.`, shopId);
      if (deleted.rowCount) await sendDiscordAlert(shopResult.rows[0].owner_user_id, "listings", { title: "Annonce Etsy supprimée", fields: [{ name: "Produit", value: deleted.rows[0].name }, { name: "Annonce", value: `#${listingId}` }], color: 0xed4245 });
      return { ok: true };
    }
    const token = await validAccessToken(shopId);
    const listing = await etsyFetch(`${API_BASE}/application/shops/${externalShopId}/listings/${listingId}?includes=Images`, token);
    const item = listing.results?.[0] || listing;
    const listingBefore = await pool.query("SELECT name,sale_price,etsy_listing_state,etsy_listing_url FROM products WHERE shop_id=$1 AND etsy_listing_id=$2", [shopId, listingId]);
    await pool.query(
      `INSERT INTO products(shop_id,name,sale_price,sales_count,etsy_listing_id,etsy_listing_state,etsy_listing_url,etsy_views,etsy_quantity,etsy_out_of_stock,etsy_image_url)
       VALUES($1,$2,$3,0,$4,$5,$6,$7,$8,CASE WHEN $8::int IS NULL THEN NULL ELSE $8::int=0 END,$9)
       ON CONFLICT(shop_id,etsy_listing_id) WHERE etsy_listing_id IS NOT NULL DO UPDATE SET
         name=EXCLUDED.name,sale_price=EXCLUDED.sale_price,etsy_listing_state=EXCLUDED.etsy_listing_state,
         etsy_listing_url=EXCLUDED.etsy_listing_url,etsy_views=COALESCE(EXCLUDED.etsy_views,products.etsy_views),
         etsy_quantity=COALESCE(EXCLUDED.etsy_quantity,products.etsy_quantity),
         etsy_out_of_stock=CASE WHEN EXCLUDED.etsy_quantity IS NULL THEN products.etsy_out_of_stock ELSE EXCLUDED.etsy_out_of_stock END,
         etsy_image_url=COALESCE(EXCLUDED.etsy_image_url,products.etsy_image_url),
         updated_at=NOW()`,
      [shopId,String(item.title || `Etsy listing ${listingId}`).slice(0,200),listingPrice(item.price),listingId,
       String(item.state || "active"),item.url || null,Number.isFinite(Number(item.views)) ? Number(item.views) : null,
       Number.isFinite(Number(item.quantity)) ? Number(item.quantity) : null,listingImage(item.images)]
    );
    await logUserAction(shopResult.rows[0].owner_user_id, `Webhook Etsy : annonce « ${String(item.title || `#${listingId}`).slice(0, 120)} » ${eventType === "listing.created" ? "créée" : "modifiée"}.`, shopId);
    const listingChanged = !listingBefore.rowCount || listingBefore.rows[0].name !== String(item.title || `Etsy listing ${listingId}`).slice(0, 200) || Number(listingBefore.rows[0].sale_price) !== listingPrice(item.price) || listingBefore.rows[0].etsy_listing_state !== String(item.state || "active") || listingBefore.rows[0].etsy_listing_url !== (item.url || null);
    if ((eventType === "listing.created" && !listingBefore.rowCount) || (eventType === "listing.updated" && listingChanged)) {
      await sendDiscordAlert(shopResult.rows[0].owner_user_id, "listings", { title: eventType === "listing.created" ? "Annonce Etsy créée" : "Annonce Etsy modifiée", fields: [{ name: "Produit", value: String(item.title || `#${listingId}`).slice(0, 180) }, { name: "Annonce", value: `#${listingId}` }], color: eventType === "listing.created" ? 0x57f287 : 0x5865f2 });
    }
    return { ok: true };
  }

  if (eventType.startsWith("inventory.")) {
    const listingId = String(payload.listing_id || "");
    const productId = String(payload.product_id || "");
    if (!/^\d+$/.test(listingId) || !/^\d+$/.test(productId) ||
      !["inventory.created", "inventory.updated", "inventory.deleted", "inventory.out_of_stock"].includes(eventType)) {
      throw new Error("Invalid Etsy inventory webhook");
    }
    const token = await validAccessToken(shopId);
    // Read the listing's full inventory so deleting one variant does not hide stock
    // in the other variants. Etsy exposes this separately from listing details.
    const inventory = await etsyFetch(`${API_BASE}/application/listings/${listingId}/inventory`, token);
    const products = Array.isArray(inventory.products) ? inventory.products : [];
    const offerings = products.flatMap(item => Array.isArray(item.offerings) ? item.offerings : []);
    const before = await pool.query("SELECT name,etsy_quantity FROM products WHERE shop_id=$1 AND etsy_listing_id=$2", [shopId, listingId]);
    const after = await pool.query(
      `UPDATE products SET etsy_quantity=(
         SELECT COALESCE(SUM(GREATEST(0,COALESCE((o->>'quantity')::int,0))),0)
         FROM jsonb_array_elements($3::jsonb) o
         WHERE COALESCE((o->>'is_enabled')::boolean,false) AND NOT COALESCE((o->>'is_deleted')::boolean,false)
       ),
       etsy_out_of_stock=NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements($3::jsonb) o
         WHERE COALESCE((o->>'is_enabled')::boolean,false) AND NOT COALESCE((o->>'is_deleted')::boolean,false)
           AND COALESCE((o->>'quantity')::int,0)>0
       ), updated_at=NOW() WHERE shop_id=$1 AND etsy_listing_id=$2 RETURNING name,etsy_quantity`,
      [shopId, listingId, JSON.stringify(offerings)]
    );
    await logUserAction(shopResult.rows[0].owner_user_id, `Webhook Etsy : stock de l’annonce #${listingId} mis à jour (${eventType}).`, shopId);
    if (before.rowCount && after.rowCount && Number(after.rows[0].etsy_quantity) === 0 && Number(before.rows[0].etsy_quantity) > 0) {
      await sendDiscordAlert(shopResult.rows[0].owner_user_id, "stock", { title: "Rupture de stock Etsy", fields: [{ name: "Produit", value: after.rows[0].name }, { name: "Annonce", value: `#${listingId}` }, { name: "Stock", value: "0 unité" }], color: 0xed4245 });
    }
    return { ok: true };
  }
  return { ignored: true };
}

export async function restockEtsyListing(shopId, listingId, quantity) {
  const connection = await pool.query(
    `SELECT s.external_shop_id,c.scopes FROM shops s JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("listings_w")) {
    throw new Error("Autorise listings_w en reconnectant Etsy pour modifier le stock.");
  }
  const token = await validAccessToken(shopId);
  const inventory = await etsyFetch(`${API_BASE}/application/listings/${listingId}/inventory`, token);
  if (!Array.isArray(inventory.products) || !inventory.products.length) {
    throw new Error("Etsy n’a retourné aucune variante modifiable pour cette annonce.");
  }
  const products = inventory.products.map(product => ({
    sku: product.sku || "",
    offerings: (Array.isArray(product.offerings) ? product.offerings : []).map(offer => {
      const price = typeof offer.price === "number" ? offer.price : listingPrice(offer.price);
      return {
        quantity: Number(offer.is_enabled) ? quantity : Math.max(0, Number(offer.quantity) || 0),
        is_enabled: Boolean(offer.is_enabled),
        price,
        ...(offer.readiness_state_id != null ? { readiness_state_id: offer.readiness_state_id } : {}),
      };
    }),
    property_values: (Array.isArray(product.property_values) ? product.property_values : []).map(value => ({
      property_id: value.property_id,
      property_name: value.property_name,
      scale_id: value.scale_id ?? null,
      value_ids: value.value_ids || [],
      values: value.values || [],
    })),
  }));
  const body = {
    products,
    price_on_property: inventory.price_on_property || [],
    quantity_on_property: inventory.quantity_on_property || [],
    sku_on_property: inventory.sku_on_property || [],
    readiness_state_on_property: inventory.readiness_state_on_property || [],
  };
  await etsyFetch(`${API_BASE}/application/listings/${listingId}/inventory?max_variations_supported=3`, token, { method: "PUT", body, contentType: "application/json" });
  const total = products.reduce((sum, product) => sum + product.offerings.reduce((subtotal, offer) => subtotal + (offer.is_enabled ? offer.quantity : 0), 0), 0);
  await pool.query(
    `UPDATE products SET etsy_quantity=$1,etsy_out_of_stock=($1=0),updated_at=NOW()
     WHERE shop_id=$2 AND etsy_listing_id=$3`, [total, shopId, listingId]
  );
  return { quantity: total, perVariant: quantity };
}

const BUYER_COUNTRIES = [
  { code: "FR", name: "France", currency: "EUR" },
  { code: "DE", name: "Allemagne", currency: "EUR" },
  { code: "US", name: "États-Unis", currency: "USD" },
  { code: "GB", name: "Royaume-Uni", currency: "GBP" },
  { code: "CA", name: "Canada", currency: "CAD" },
];

function moneyValue(value) {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const amount = Number(value.amount);
  const divisor = Number(value.divisor) || 1;
  return Number.isFinite(amount) ? amount / divisor : null;
}

export async function getEtsyBuyerPrices(shopId, listingId) {
  const token = await validAccessToken(shopId);
  return Promise.all(BUYER_COUNTRIES.map(async country => {
    try {
      const url = new URL(`${API_BASE}/application/listings/batch`);
      url.search = new URLSearchParams({
        listing_ids: String(listingId),
        includes: "BuyerPrice",
        buyer_country: country.code,
        currency: country.currency,
      }).toString();
      const response = await etsyFetch(url.toString(), token);
      const listing = (Array.isArray(response.results) ? response.results : []).find(item => String(item.listing_id) === String(listingId));
      const price = listing?.buyer_price;
      if (!price) return { ...country, available: false, message: "Etsy ne fournit pas de prix acheteur pour cette annonce." };
      const currency = price.discounted_price?.currency_code || price.original_price?.currency_code || price.base_price?.currency_code || country.currency;
      return {
        ...country,
        currency,
        available: true,
        displayPrice: moneyValue(price.discounted_price) ?? moneyValue(price.original_price) ?? moneyValue(price.base_price),
        basePrice: moneyValue(price.base_price),
        shippingCost: moneyValue(price.shipping_cost),
        originalPrice: moneyValue(price.original_price),
        discountedPrice: moneyValue(price.discounted_price),
        freeShipping: Boolean(price.is_free_shipping),
      };
    } catch (error) {
      console.error(`Etsy buyer-price lookup failed for ${country.code}:`, error.message);
      return { ...country, available: false, message: "Prix temporairement indisponible." };
    }
  }));
}

export async function getEtsyListingDetails(shopId, listingId) {
  const connection = await pool.query(
    `SELECT s.external_shop_id, c.scopes FROM shops s
     JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("listings_r")) {
    throw new Error("Autorise listings_r en reconnectant Etsy pour lire les détails de l’annonce.");
  }
  const token = await validAccessToken(shopId);
  const id = encodeURIComponent(listingId);
  const results = await Promise.allSettled([
    etsyFetch(`${API_BASE}/application/listings/${id}?includes=Images,Personalization`, token),
    etsyFetch(`${API_BASE}/application/listings/${id}/inventory?max_variations_supported=3`, token),
    etsyFetch(`${API_BASE}/application/listings/${id}/videos`, token),
    etsyFetch(`${API_BASE}/application/listings/batch/shipping?listing_ids=${id}`, token),
  ]);
  if (results[0].status === "rejected") throw results[0].reason;
  const [listing, inventory, videos, shipping] = results;
  return {
    listing: listing.value,
    inventory: inventory.status === "fulfilled" ? inventory.value : null,
    videos: videos.status === "fulfilled" ? videos.value : null,
    shipping: shipping.status === "fulfilled" ? shipping.value : null,
    unavailable: {
      inventory: inventory.status === "rejected",
      videos: videos.status === "rejected",
      shipping: shipping.status === "rejected",
    },
  };
}

function receiptStatus(receipt, deliveredByEtsy = false) {
  const normalized = String(receipt?.status || "").trim().toLowerCase();
  if (normalized === "canceled" || normalized === "cancelled") return "cancelled";
  // Etsy's "completed" status means shipped/complete; it is not proof of delivery.
  if (deliveredByEtsy || receipt?.is_delivered === true || normalized === "delivered") return "delivered";
  if (receipt?.is_shipped === true || normalized === "completed") return "shipped";
  return "received";
}

export async function syncShopReceipts(shopId) {
  const connection = await pool.query(
    `SELECT s.external_shop_id, c.scopes FROM shops s
     JOIN etsy_connections c ON c.shop_id = s.id
     WHERE s.id = $1 AND s.platform = 'etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Etsy shop is not connected");
  if (!connection.rows[0].scopes.includes("transactions_r")) {
    throw new Error("Etsy account must be reconnected to grant transactions_r");
  }
  const token = await validAccessToken(shopId);
  const etsyShopId = connection.rows[0].external_shop_id;
  let offset = 0;
  const receipts = [];
  while (offset < 10_000) {
    const url = new URL(`${API_BASE}/application/shops/${etsyShopId}/receipts`);
    url.search = new URLSearchParams({ limit: "100", offset: String(offset) }).toString();
    const page = await etsyFetch(url.toString(), token);
    const items = Array.isArray(page.results) ? page.results : [];
    receipts.push(...items);
    if (items.length < 100) break;
    offset += items.length;
  }
  // Etsy's receipt list has a delivered filter; do not treat "completed" alone as delivery proof.
  offset = 0;
  const deliveredReceiptIds = new Set();
  while (offset < 10_000) {
    const url = new URL(API_BASE + "/application/shops/" + etsyShopId + "/receipts");
    url.search = new URLSearchParams({ limit: "100", offset: String(offset), was_delivered: "true" }).toString();
    const page = await etsyFetch(url.toString(), token);
    const items = Array.isArray(page.results) ? page.results : [];
    for (const receipt of items) if (receipt.receipt_id != null) deliveredReceiptIds.add(String(receipt.receipt_id));
    if (items.length < 100) break;
    offset += items.length;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const receipt of receipts) {
      const receiptId = receipt.receipt_id;
      if (receiptId === undefined || receiptId === null) continue;
      const status = receiptStatus(receipt, deliveredReceiptIds.has(String(receiptId)));
      const customer = String(receipt.name || "Client Etsy").slice(0, 160);
      const total = listingPrice(receipt.grandtotal);
      const timestamp = Number(receipt.create_timestamp);
      const purchaseDate = receipt.create_timestamp != null && Number.isFinite(timestamp)
        ? new Date(timestamp * 1000).toISOString()
        : null;
      const savedOrder = await client.query(
        `INSERT INTO orders (shop_id, external_order_id, customer_label, status, sale_amount, purchase_date, progress_bucket, etsy_order_details)
         VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $4='cancelled' THEN 'problems' ELSE 'new' END, $7::jsonb)
         ON CONFLICT (shop_id, external_order_id)
         DO UPDATE SET customer_label = EXCLUDED.customer_label,
           purchase_date = COALESCE(EXCLUDED.purchase_date, orders.purchase_date),
         status = CASE WHEN EXCLUDED.status = 'cancelled' THEN 'cancelled'
                         WHEN orders.status = 'supplier_paid' AND EXCLUDED.status = 'received' THEN orders.status
                         ELSE EXCLUDED.status END,
           progress_bucket = CASE WHEN EXCLUDED.status = 'cancelled' AND orders.status <> 'cancelled' THEN 'problems'
                                  WHEN orders.status = 'cancelled' AND EXCLUDED.status <> 'cancelled' THEN 'new'
                                  ELSE orders.progress_bucket END,
           progress_step_id = CASE WHEN (EXCLUDED.status = 'cancelled' AND orders.status <> 'cancelled')
                                      OR (orders.status = 'cancelled' AND EXCLUDED.status <> 'cancelled')
                                   THEN NULL ELSE orders.progress_step_id END,
           sale_amount = EXCLUDED.sale_amount, etsy_order_details = EXCLUDED.etsy_order_details, updated_at = NOW()
         RETURNING id`,
        [shopId, String(receiptId), customer, status, total, purchaseDate, JSON.stringify(orderDetailsFromReceipt(receipt))]
      );
      for (const transaction of Array.isArray(receipt.transactions) ? receipt.transactions : []) {
        if (transaction.transaction_id == null || transaction.listing_id == null) continue;
        await client.query(
          `INSERT INTO etsy_order_lines(shop_id, transaction_id, listing_id, quantity, order_id)
           VALUES($1,$2,$3,$4,$5)
           ON CONFLICT(shop_id, transaction_id) DO UPDATE SET listing_id=EXCLUDED.listing_id, quantity=EXCLUDED.quantity, order_id=EXCLUDED.order_id, updated_at=NOW()`,
          [shopId, String(transaction.transaction_id), String(transaction.listing_id), Math.max(0, Number(transaction.quantity) || 0), savedOrder.rows[0].id]
        );
      }
    }
    await client.query(
      `UPDATE products p SET sales_count=COALESCE(x.units,0), updated_at=NOW()
       FROM (SELECT p2.id, COALESCE(SUM(l.quantity),0)::int AS units
             FROM products p2 LEFT JOIN etsy_order_lines l ON l.shop_id=p2.shop_id AND l.listing_id=p2.etsy_listing_id
             WHERE p2.shop_id=$1 GROUP BY p2.id) x
       WHERE p.id=x.id`, [shopId]
    );
    await client.query("COMMIT");
    return receipts.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createReceiptShipment(shopId, receiptId, carrierName, trackingCode) {
  const connection = await pool.query(
    `SELECT s.external_shop_id, c.scopes FROM shops s
     JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("transactions_w")) {
    throw new Error("Autorise transactions_w en reconnectant Etsy avant d’envoyer le suivi.");
  }
  const token = await validAccessToken(shopId);
  const url = `${API_BASE}/application/shops/${connection.rows[0].external_shop_id}/receipts/${encodeURIComponent(receiptId)}/tracking`;
  const body = new URLSearchParams({ carrier_name: carrierName, tracking_code: trackingCode });
  return etsyFetch(url, token, { method: "POST", body });
}

export async function getEtsyShopFinances(shopId, minCreated, maxCreated) {
  const connection = await pool.query(
    `SELECT s.external_shop_id, c.scopes FROM shops s
     JOIN etsy_connections c ON c.shop_id=s.id
     WHERE s.id=$1 AND s.platform='etsy'`, [shopId]
  );
  if (!connection.rowCount) throw new Error("Cette boutique Etsy n’est pas connectée.");
  if (!connection.rows[0].scopes.includes("transactions_r")) {
    throw new Error("Reconnecte Etsy en autorisant la lecture des transactions (transactions_r).");
  }
  const token = await validAccessToken(shopId);
  const etsyShopId = connection.rows[0].external_shop_id;
  const readPages = async path => {
    const results = [];
    let count = 0;
    let truncated = false;
    for (let windowStart = minCreated; windowStart <= maxCreated; ) {
      const windowEnd = Math.min(maxCreated, windowStart + 2_678_400);
      let offset = 0;
      let windowCount = null;
      let windowResults = 0;
      while (offset < 12_000) {
        const url = new URL(`${API_BASE}${path}`);
        url.search = new URLSearchParams({ min_created: String(windowStart), max_created: String(windowEnd), limit: "100", offset: String(offset) }).toString();
        const page = await etsyFetch(url.toString(), token);
        const items = Array.isArray(page.results) ? page.results : [];
        windowCount = Number.isFinite(Number(page.count)) ? Number(page.count) : windowCount;
        count += windowCount === null ? 0 : offset === 0 ? windowCount : 0;
        results.push(...items);
        windowResults += items.length;
        if (items.length < 100 || windowCount !== null && windowResults >= windowCount) break;
        offset += items.length;
      }
      if (offset >= 12_000 && (windowCount === null || windowResults < windowCount)) truncated = true;
      if (windowEnd >= maxCreated) break;
      windowStart = windowEnd + 1;
    }
    return { results, count, truncated };
  };
  const ledger = await readPages(`/application/shops/${etsyShopId}/payment-account/ledger-entries`);
  const allEntryIds = [...new Set([...ledger.results].sort((a, b) => Number(b.sequence_number || 0) - Number(a.sequence_number || 0)).map(entry => entry.entry_id).filter(id => id !== null && id !== undefined))];
  const entryIds = allEntryIds;
  const relatedPayments = [];
  for (let index = 0; index < entryIds.length; index += 100) {
    const url = new URL(`${API_BASE}/application/shops/${etsyShopId}/payment-account/ledger-entries/payments`);
    url.searchParams.set("ledger_entry_ids", entryIds.slice(index, index + 100).join(","));
    const page = await etsyFetch(url.toString(), token);
    relatedPayments.push(...(Array.isArray(page.results) ? page.results : []));
  }
  const paymentIds = [...new Set(relatedPayments.map(payment => payment.payment_id).filter(id => id !== null && id !== undefined))];
  const paymentResults = [];
  for (let index = 0; index < paymentIds.length; index += 100) {
    const url = new URL(`${API_BASE}/application/shops/${etsyShopId}/payments`);
    url.searchParams.set("payment_ids", paymentIds.slice(index, index + 100).join(","));
    const page = await etsyFetch(url.toString(), token);
    paymentResults.push(...(Array.isArray(page.results) ? page.results : []));
  }
  const payments = { results: paymentResults, count: paymentResults.length, truncated: false };
  return { ledger, payments, relatedPayments, relatedTruncated: false, minCreated, maxCreated };
}

export async function syncAllConnectedReceipts(ownerId) {
  const result = await pool.query("SELECT c.shop_id FROM etsy_connections c JOIN shops s ON s.id=c.shop_id WHERE s.owner_user_id=$1 ORDER BY c.shop_id", [ownerId]);
  const synced = [];
  for (const row of result.rows) {
    synced.push({ shopId: Number(row.shop_id), orders: await syncShopReceipts(row.shop_id) });
  }
  return synced;
}
export async function syncAllConnectedShops(ownerId) {
  const result = await pool.query("SELECT c.shop_id FROM etsy_connections c JOIN shops s ON s.id=c.shop_id WHERE s.owner_user_id=$1 ORDER BY c.shop_id", [ownerId]);
  const synced = [];
  for (const row of result.rows) {
    synced.push({ shopId: Number(row.shop_id), listings: await syncActiveListings(row.shop_id) });
  }
  return synced;
}
export async function connectedShops(ownerId) {
  const result = await pool.query(
    `SELECT s.id, s.name, s.external_shop_id, c.scopes, c.access_token_expires_at, c.connected_at
     FROM etsy_connections c JOIN shops s ON s.id = c.shop_id WHERE s.owner_user_id=$1 ORDER BY s.id`, [ownerId]
  );
  return result.rows;
}





