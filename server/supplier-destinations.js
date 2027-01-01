import { pool } from "./db/index.js";
import { extractAliExpressProductId } from "./aliexpress/product.js";
import { lookupAliExpressCountry } from "./aliexpress/official-product.js";
import { getAliFreight } from "./aliexpress/freight.js";
import { getAliExpressCredentials } from "./aliexpress/oauth-routes.js";

// Count orders per listing and destination, using the same stored receipts as order analytics.
const demandSql = `
  WITH lines AS (
  SELECT p.id AS product_id, o.etsy_order_details->>'country' AS country, o.id AS order_id, l.quantity
  FROM etsy_order_lines l JOIN orders o ON o.id=l.order_id AND o.shop_id=l.shop_id
  JOIN products p ON p.shop_id=o.shop_id AND p.etsy_listing_id=l.listing_id
  WHERE o.shop_id=$1 AND o.status<>'cancelled' AND l.quantity>0
    AND (o.etsy_order_details->>'country') ~ '^[A-Z]{2}$'
  )
  SELECT l.product_id,l.country,l.quantity,COUNT(DISTINCT l.order_id)::int AS orders,
         totals.country_orders
  FROM lines l JOIN (
    SELECT product_id,country,COUNT(DISTINCT order_id)::int AS country_orders
    FROM lines GROUP BY product_id,country
  ) totals ON totals.product_id=l.product_id AND totals.country=l.country
  GROUP BY l.product_id,l.country,l.quantity,totals.country_orders`;

export async function supplierDestinations(shopId) {
  const [demand, quotes] = await Promise.all([
    pool.query(demandSql, [shopId]),
    pool.query(`SELECT q.* FROM supplier_destination_quotes q JOIN suppliers f ON f.id=q.supplier_id
      JOIN products p ON p.id=f.product_id WHERE p.shop_id=$1`, [shopId])
  ]);
  return {demand:demand.rows, quotes:quotes.rows};
}

export function destinationQuoteInput(marketData) {
  const data = Array.isArray(marketData) ? marketData : [];
  const first = data.find(m => m.shippingQuote)?.shippingQuote;
  const sku = data.find(m => m.selectedSkuId)?.selectedSkuId || null;
  return {origin:/^[A-Z]{2}$/.test(first?.origin || "") ? first.origin : "CN", sku};
}

export async function calculateDestinationQuote({productId,country,quantity,origin,sku}, credentials,
  lookup=lookupAliExpressCountry, freight=getAliFreight) {
  const product = await lookup(productId,country,credentials);
  const variants = product.productDetails?.variants || [];
  const variant = sku ? variants.find(v => String(v.id)===String(sku) || String(v.sku)===String(sku)) : null;
  if (sku && !variant) return {status:"unknown",origin};
  const rawPrice = variant ? variant.price : product.price;
  const currency = variant?.currency || product.currency;
  if (rawPrice == null || !Number.isFinite(Number(rawPrice)) || Number(rawPrice)<0 || currency!=="EUR")
    return {status:"unknown",origin};
  const offers = await freight(productId,quantity,country,origin,credentials,undefined,
    {price:String(rawPrice),price_currency:currency});
  const usable = offers.filter(o => o.currency?.toUpperCase()==="EUR" && o.amount!=null &&
    String(o.amount).trim()!=="" && Number.isFinite(Number(o.amount)) && Number(o.amount)>=0)
    .sort((a,b)=>Number(a.amount)-Number(b.amount));
  if (!usable.length) return {status:offers.length ? "unknown" : "unavailable",origin};
  return {status:"available",origin,itemPrice:Number(rawPrice),shippingTotal:Number(usable[0].amount),
    currency:"EUR",service:usable[0].service};
}

const running = new Map();
export async function refreshSupplierDestinations(userId,shopId,force=false) {
  const key=String(shopId);
  if(running.has(key)) return running.get(key);
  const task=refresh(userId,shopId,force).finally(()=>running.delete(key));
  running.set(key,task);
  return task;
}

async function refresh(userId,shopId,force) {
  const result=await pool.query(`WITH demand AS (${demandSql})
    SELECT f.id,f.product_url,f.market_data,d.country,d.quantity
    FROM demand d JOIN suppliers f ON f.product_id=d.product_id AND NOT f.is_simulated
    LEFT JOIN supplier_destination_quotes q ON q.supplier_id=f.id AND q.country=d.country AND q.quantity=d.quantity
    WHERE $2 OR q.checked_at IS NULL OR q.checked_at < NOW() - CASE WHEN q.status='unknown' THEN INTERVAL '1 hour' ELSE INTERVAL '24 hours' END
    ORDER BY d.orders DESC`,[shopId,force===true]);
  if (!result.rowCount) return {updated:0};
  const credentials=await getAliExpressCredentials(userId);
  if (!credentials) throw new Error("Autorise ton compte AliExpress dans Fournisseurs pour calculer les livraisons.");
  let cursor=0,updated=0;
  async function worker() {
    while(cursor<result.rows.length) {
      const row=result.rows[cursor++];
      let quote={status:"unknown",origin:null};
      try {
        const input=destinationQuoteInput(row.market_data);
        quote=await calculateDestinationQuote({productId:extractAliExpressProductId(row.product_url),
          country:row.country,quantity:row.quantity,...input},credentials);
      } catch(error) {
        console.warn("AliExpress destination quote unavailable:",error.code||error.message);
      }
      await pool.query(`INSERT INTO supplier_destination_quotes(supplier_id,country,quantity,status,item_price,shipping_total,currency,origin,service,checked_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
        ON CONFLICT(supplier_id,country,quantity) DO UPDATE SET status=EXCLUDED.status,item_price=EXCLUDED.item_price,
          shipping_total=EXCLUDED.shipping_total,currency=EXCLUDED.currency,origin=EXCLUDED.origin,service=EXCLUDED.service,checked_at=NOW()`,
        [row.id,row.country,row.quantity,quote.status,quote.itemPrice??null,quote.shippingTotal??null,
          quote.currency??null,quote.origin??null,quote.service??null]);
      updated++;
    }
  }
  await Promise.all(Array.from({length:Math.min(3,result.rows.length)},worker));
  return {updated};
}
