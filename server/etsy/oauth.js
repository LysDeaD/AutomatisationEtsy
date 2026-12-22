import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { pool } from "../db/index.js";

const API_BASE = "https://api.etsy.com/v3";
const AUTH_URL = "https://www.etsy.com/oauth/connect";
const TOKEN_URL = `${API_BASE}/public/oauth/token`;
const SCOPES = ["shops_r", "listings_r", "transactions_r", "transactions_w"];

function config() {
  const { ETSY_KEYSTRING, ETSY_SHARED_SECRET, ETSY_REDIRECT_URI, ETSY_TOKEN_ENCRYPTION_KEY } = process.env;
  if (!ETSY_KEYSTRING || !ETSY_SHARED_SECRET || !ETSY_REDIRECT_URI || !ETSY_TOKEN_ENCRYPTION_KEY) {
    throw new Error("Configure ETSY_KEYSTRING, ETSY_SHARED_SECRET, ETSY_REDIRECT_URI, and ETSY_TOKEN_ENCRYPTION_KEY");
  }
  if (!ETSY_REDIRECT_URI.startsWith("https://")) throw new Error("ETSY_REDIRECT_URI must use HTTPS");
  const key = Buffer.from(ETSY_TOKEN_ENCRYPTION_KEY, "base64url");
  if (key.length !== 32) throw new Error("ETSY_TOKEN_ENCRYPTION_KEY must be 32 random bytes encoded as base64url");
  return { keystring: ETSY_KEYSTRING, sharedSecret: ETSY_SHARED_SECRET, redirectUri: ETSY_REDIRECT_URI, encryptionKey: key };
}

function encryptToken(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString("base64url")).join(".");
}

export function decryptToken(value) {
  const { encryptionKey } = config();
  const [iv, tag, body] = value.split(".").map(part => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

async function etsyFetch(url, accessToken, options = {}) {
  const { keystring, sharedSecret } = config();
  const response = await fetch(url, {
    method: options.method || "GET",
    headers: {
      "x-api-key": `${keystring}:${sharedSecret}`,
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: options.body,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Etsy API returned ${response.status}: ${result.error || result.message || "request failed"}`);
  return result;
}

export function buildAuthorizationUrl() {
  const { keystring, redirectUri } = config();
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: keystring,
    redirect_uri: redirectUri,
    scope: SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return { state, verifier, url: url.toString() };
}

export async function beginAuthorization(userAccountId) {
  const flow = buildAuthorizationUrl();
  await pool.query(
    "INSERT INTO etsy_oauth_states (state, code_verifier, expires_at, user_account_id) VALUES ($1, $2, NOW() + INTERVAL '10 minutes', $3)",
    [flow.state, flow.verifier, userAccountId]
  );
  return flow.url;
}

export async function completeAuthorization(code, state) {
  const { keystring, redirectUri, encryptionKey } = config();
  const consumed = await pool.query(
    "DELETE FROM etsy_oauth_states WHERE state = $1 AND expires_at > NOW() RETURNING code_verifier, user_account_id",
    [state]
  );
  if (!consumed.rowCount) throw new Error("OAuth state is missing, expired, or already used");
  const ownerId = consumed.rows[0].user_account_id;
  if (!ownerId) throw new Error("OAuth state has no account owner; apply migration 006");

  const tokenResponse = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: keystring,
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

  const userShops = await etsyFetch(`${API_BASE}/application/users/${userId}/shops`, tokens.access_token);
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
    return shops.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function validAccessToken(shopId) {
  const { encryptionKey, keystring } = config();
  const found = await pool.query(
    `SELECT c.access_token_encrypted, c.refresh_token_encrypted, c.access_token_expires_at
     FROM etsy_connections c WHERE c.shop_id = $1`, [shopId]
  );
  if (!found.rowCount) throw new Error("Etsy shop is not connected");
  const connection = found.rows[0];
  if (new Date(connection.access_token_expires_at).getTime() > Date.now() + 60_000) {
    return decryptToken(connection.access_token_encrypted);
  }
  const refreshToken = decryptToken(connection.refresh_token_encrypted);
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: keystring, refresh_token: refreshToken }),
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
  return tokens.access_token;
}

function listingPrice(price) {
  if (typeof price === "number") return price;
  const amount = Number(price?.amount);
  const divisor = Number(price?.divisor) || 1;
  return Number.isFinite(amount) ? amount / divisor : 0;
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
    url.search = new URLSearchParams({ state: "active", limit: "100", offset: String(offset) }).toString();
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
           (shop_id, name, sale_price, sales_count, etsy_listing_id, etsy_listing_state, etsy_listing_url, etsy_views)
         VALUES ($1, $2, $3, 0, $4, $5, $6, $7)
         ON CONFLICT (shop_id, etsy_listing_id) WHERE etsy_listing_id IS NOT NULL
         DO UPDATE SET name = EXCLUDED.name, sale_price = EXCLUDED.sale_price,
           etsy_listing_state = EXCLUDED.etsy_listing_state, etsy_listing_url = EXCLUDED.etsy_listing_url,
           etsy_views = EXCLUDED.etsy_views,
           updated_at = NOW()`,
        [shopId, String(listing.title || `Etsy listing ${listing.listing_id}`).slice(0, 200),
         listingPrice(listing.price), String(listing.listing_id), String(listing.state || "active"),
         listing.url || null, Number.isFinite(Number(listing.views)) ? Number(listing.views) : null]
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
      const savedOrder = await client.query(
        `INSERT INTO orders (shop_id, external_order_id, customer_label, status, sale_amount)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (shop_id, external_order_id)
         DO UPDATE SET customer_label = EXCLUDED.customer_label,
           status = CASE WHEN EXCLUDED.status = 'cancelled' THEN 'cancelled'
                         WHEN orders.status = 'supplier_paid' AND EXCLUDED.status = 'received' THEN orders.status
                         ELSE EXCLUDED.status END,
           sale_amount = EXCLUDED.sale_amount, updated_at = NOW()
         RETURNING id`,
        [shopId, String(receiptId), customer, status, total]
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





