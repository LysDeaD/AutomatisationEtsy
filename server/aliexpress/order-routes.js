import { pool } from "../db/index.js";
import { requireApiActive } from "../auth.js";
import { logUserAction } from "../audit.js";
import { getAliExpressCredentials } from "./oauth-routes.js";
import { extractAliExpressProductId } from "./product.js";
import { lookupAliExpressCountry } from "./official-product.js";
import { getAliFreight } from "./freight.js";
import { getAliOrder, placeAliOrder, validAliOrderId, buildPlaceOrder } from "./orders.js";

async function orderLine(shopId, orderId, transactionId) {
  const result = await pool.query(`
    SELECT l.transaction_id,l.quantity,p.name,f.name AS supplier_name,f.product_url,
      o.status,o.supplier_order_reference,o.external_order_id,
      a.state,a.product_id AS linked_product_id,a.external_ids,a.snapshots,a.updated_at
    FROM orders o JOIN etsy_order_lines l ON l.order_id=o.id AND l.shop_id=o.shop_id
    LEFT JOIN products p ON p.shop_id=o.shop_id AND p.etsy_listing_id=l.listing_id
    LEFT JOIN LATERAL (
      SELECT s.name,s.product_url FROM suppliers s WHERE s.product_id=p.id AND NOT s.blocked AND NOT s.is_simulated
        AND (s.id=p.selected_supplier_id OR (p.selected_supplier_id IS NULL AND
          (SELECT count(*) FROM suppliers x WHERE x.product_id=p.id AND NOT x.blocked AND NOT x.is_simulated)=1))
      ORDER BY s.id LIMIT 1
    ) f ON true
    LEFT JOIN aliexpress_order_links a ON a.order_id=o.id AND a.transaction_id=l.transaction_id
    WHERE o.shop_id=$1 AND o.id=$2 AND l.transaction_id=$3`, [shopId,orderId,transactionId]);
  return result.rows[0] || null;
}

function productIdFor(line) {
  if (!line?.product_url) throw new Error("Choisis un fournisseur AliExpress pour ce produit.");
  return extractAliExpressProductId(line.product_url);
}

export function registerAliOrderRoutes(router) {
  const base = "/shops/:shopId/orders/:orderId/aliexpress";
  router.get(base, async (req,res) => {
    try {
      const result = await pool.query(`
        SELECT l.transaction_id FROM orders o JOIN etsy_order_lines l ON l.order_id=o.id AND l.shop_id=o.shop_id
        WHERE o.shop_id=$1 AND o.id=$2 ORDER BY l.transaction_id`, [req.params.shopId,req.params.orderId]);
      const rows = await Promise.all(result.rows.map(row => orderLine(req.params.shopId,req.params.orderId,row.transaction_id)));
      res.json(rows.map(line => {
        let productId = null;
        try { productId = productIdFor(line); } catch {}
        return { transactionId:line.transaction_id, name:line.name || "Produit Etsy", quantity:line.quantity,
          supplier:line.supplier_name, productId, state:line.state || null,
          externalIds:line.external_ids || [], snapshots:line.snapshots || [], orderStatus:line.status,
          legacyReference:line.supplier_order_reference || null };
      }));
    } catch (error) {
      console.error("AliExpress order list failed:", error.message);
      res.status(503).json({error:"Commandes AliExpress indisponibles. Vérifie la migration 027."});
    }
  });

  router.post(base + "/options", requireApiActive, async (req,res) => {
    try {
      const line = await orderLine(req.params.shopId,req.params.orderId,String(req.body?.transactionId || ""));
      if (!line) return res.status(404).json({error:"Ligne introuvable."});
      const productId = productIdFor(line);
      const country = String(req.body?.country || "").toUpperCase();
      if (!/^[A-Z]{2}$/.test(country)) return res.status(400).json({error:"Indique le code pays ISO à deux lettres."});
      const credentials = await getAliExpressCredentials(req.user.id);
      const product = await lookupAliExpressCountry(productId,country,credentials);
      res.json({variants:product.productDetails.variants});
    } catch (error) { res.status(502).json({error:error.message}); }
  });

  router.post(base + "/freight", requireApiActive, async (req,res) => {
    try {
      const line = await orderLine(req.params.shopId,req.params.orderId,String(req.body?.transactionId || ""));
      if (!line) return res.status(404).json({error:"Ligne introuvable."});
      const credentials = await getAliExpressCredentials(req.user.id);
      const freight = await getAliFreight(productIdFor(line),Number(line.quantity),String(req.body.country || "").toUpperCase(),String(req.body.origin || "").toUpperCase(),credentials);
      res.json({freight});
    } catch (error) { res.status(502).json({error:error.message}); }
  });

  router.post(base + "/place", requireApiActive, async (req,res) => {
    const transactionId = String(req.body?.transactionId || "");
    if (req.body?.confirmed !== true) return res.status(400).json({error:"Confirme explicitement la commande."});
    let reserved = false;
    try {
      const line = await orderLine(req.params.shopId,req.params.orderId,transactionId);
      if (!line) return res.status(404).json({error:"Ligne introuvable."});
      if (line.status !== "received" || line.supplier_order_reference) return res.status(409).json({error:"Commande déjà traitée. Vérifie les références existantes."});
      const productId = productIdFor(line);
      const input = {productId,quantity:Number(line.quantity),skuAttr:String(req.body.skuAttr || ""),
        shippingService:String(req.body.shippingService || "").trim(),address:req.body.address};
      buildPlaceOrder(input);
      if (!input.shippingService || !/^[A-Z]{2}$/.test(String(req.body.origin || ""))) return res.status(400).json({error:"Choisis un service de livraison et le pays de départ."});
      const credentials = await getAliExpressCredentials(req.user.id);
      const product = await lookupAliExpressCountry(productId,String(input.address.country).toUpperCase(),credentials);
      const freight = await getAliFreight(productId, input.quantity, String(input.address.country).toUpperCase(), req.body.origin, credentials);
      if (!freight.some(f => f.service === input.shippingService)) return res.status(409).json({error:"Le service de livraison n’est plus disponible. Recharge les frais."});
      const variants = product.productDetails.variants;
      if (!variants.length) return res.status(400).json({error:"AliExpress n’a renvoyé aucune variante."});
      if ((input.skuAttr && !variants.some(v => v.skuAttr === input.skuAttr)) ||
          (!input.skuAttr && variants.some(v => v.options.length > 0))) {
        return res.status(400).json({error:"Choisis une variante renvoyée par AliExpress pour ce pays."});
      }
      const claim = await pool.query(`
        INSERT INTO aliexpress_order_links(order_id,transaction_id,product_id,state)
        SELECT $1,$2,$3,'pending' FROM orders WHERE id=$1 AND shop_id=$4 AND status='received' AND supplier_order_reference IS NULL
        ON CONFLICT(order_id,transaction_id) DO UPDATE SET state='pending',product_id=EXCLUDED.product_id,updated_at=NOW()
        WHERE aliexpress_order_links.state='rejected' RETURNING order_id`,
        [req.params.orderId,transactionId,productId,req.params.shopId]);
      if (!claim.rowCount) return res.status(409).json({error:"Une commande existe déjà ou son résultat est incertain. Vérifie son état avant de recommencer."});
      reserved = true;
      const ids = await placeAliOrder(input,credentials);
      await pool.query(`UPDATE aliexpress_order_links SET state='linked',external_ids=$1::jsonb,updated_at=NOW()
        WHERE order_id=$2 AND transaction_id=$3`,[JSON.stringify(ids),req.params.orderId,transactionId]);
      await logUserAction(req.user.id,`Commande AliExpress créée pour Etsy #${line.external_order_id} : ${ids.join(", ")}`,req.params.shopId);
      res.json({ids});
    } catch (error) {
      if (reserved) {
        const state = "uncertain";
        try { await pool.query("UPDATE aliexpress_order_links SET state=$1,updated_at=NOW() WHERE order_id=$2 AND transaction_id=$3 AND state='pending'",
          [state,req.params.orderId,transactionId]); } catch {}
      }
      res.status(502).json({error:reserved
        ? "Résultat incertain. Vérifie tes commandes AliExpress et associe le numéro avant de réessayer." : error.message});
    }
  });

  router.post(base + "/sync", requireApiActive, async (req,res) => {
    try {
      const line = await orderLine(req.params.shopId,req.params.orderId,String(req.body?.transactionId || ""));
      if (!line || line.state !== "linked") return res.status(404).json({error:"Aucune commande AliExpress liée."});
      const credentials = await getAliExpressCredentials(req.user.id);
      const snapshots = await Promise.all(line.external_ids.map(id => getAliOrder(id,credentials)));
      await pool.query("UPDATE aliexpress_order_links SET snapshots=$1::jsonb,updated_at=NOW() WHERE order_id=$2 AND transaction_id=$3",
        [JSON.stringify(snapshots),req.params.orderId,line.transaction_id]);
      await logUserAction(req.user.id,`Suivi AliExpress actualisé pour Etsy #${line.external_order_id}.`,req.params.shopId);
      res.json({snapshots});
    } catch (error) { res.status(502).json({error:error.message}); }
  });

  router.post(base + "/link", requireApiActive, async (req,res) => {
    try {
      const line = await orderLine(req.params.shopId,req.params.orderId,String(req.body?.transactionId || ""));
      if (!line) return res.status(404).json({error:"Ligne introuvable."});
      const productId = productIdFor(line);
      const ids = [...new Set(String(req.body?.ids || "").split(/[,\s]+/).filter(Boolean))];
      if (!ids.length || ids.length > 20 || ids.some(id => !validAliOrderId(id))) return res.status(400).json({error:"Numéros AliExpress invalides."});
      const credentials = await getAliExpressCredentials(req.user.id);
      const snapshots = await Promise.all(ids.map(id => getAliOrder(id,credentials)));
      const items = snapshots.flatMap(order => order.items);
      if (!items.length || items.some(item => item.productId !== productId) ||
          items.reduce((sum,item) => sum + item.quantity,0) !== Number(line.quantity)) {
        return res.status(409).json({error:"Le produit ou la quantité ne correspond pas à cette ligne."});
      }
      const result = await pool.query(`
        INSERT INTO aliexpress_order_links(order_id,transaction_id,product_id,state,external_ids,snapshots)
        VALUES($1,$2,$3,'linked',$4::jsonb,$5::jsonb)
        ON CONFLICT(order_id,transaction_id) DO UPDATE SET state='linked',product_id=EXCLUDED.product_id,
          external_ids=EXCLUDED.external_ids,snapshots=EXCLUDED.snapshots,updated_at=NOW()
        WHERE aliexpress_order_links.state IN ('uncertain','rejected') OR
          (aliexpress_order_links.state='pending' AND aliexpress_order_links.updated_at < NOW()-INTERVAL '2 minutes')
        RETURNING order_id`,[req.params.orderId,line.transaction_id,productId,JSON.stringify(ids),JSON.stringify(snapshots)]);
      if (!result.rowCount) return res.status(409).json({error:"Une commande est déjà liée ou en cours."});
      await logUserAction(req.user.id,`Commande AliExpress liée à Etsy #${line.external_order_id} : ${ids.join(", ")}`,req.params.shopId);
      res.json({ids,snapshots});
    } catch (error) { res.status(502).json({error:error.message}); }
  });

  router.post(base + "/reset", requireApiActive, async (req,res) => {
    if (req.body?.verifiedNoOrder !== true) return res.status(400).json({error:"Vérifie d’abord qu’aucune commande n’existe sur AliExpress."});
    try {
      const line = await orderLine(req.params.shopId,req.params.orderId,String(req.body?.transactionId || ""));
      if (!line) return res.status(404).json({error:"Ligne introuvable."});
      const result = await pool.query(`UPDATE aliexpress_order_links SET state='rejected',updated_at=NOW()
        WHERE order_id=$1 AND transaction_id=$2 AND (state='uncertain' OR (state='pending' AND updated_at<NOW()-INTERVAL '2 minutes')) RETURNING order_id`,
        [req.params.orderId,line.transaction_id]);
      if (!result.rowCount) return res.status(409).json({error:"Cette commande ne peut pas être réinitialisée."});
      await logUserAction(req.user.id,`Résultat AliExpress réinitialisé après vérification pour Etsy #${line.external_order_id}.`,req.params.shopId);
      res.json({ok:true});
    } catch (error) { res.status(503).json({error:"Réinitialisation impossible."}); }
  });
}
