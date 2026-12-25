import { pool } from "./db/index.js";
import { sendDiscordAlert } from "./discord.js";

export async function syncSupplierPriceAlerts(userId, shopId, productId = null) {
  try {
    const result = await pool.query(`SELECT p.id AS product_id,p.name AS product_name,p.selected_supplier_id,
      f.id,f.name,f.blocked,f.is_simulated,f.item_price+f.shipping_price AS total
      FROM products p JOIN suppliers f ON f.product_id=p.id
      WHERE p.shop_id=$1 AND ($2::bigint IS NULL OR p.id=$2) ORDER BY p.id,f.item_price+f.shipping_price,f.id`, [shopId,productId]);
    const groups = new Map();
    for (const row of result.rows) {
      if (!groups.has(row.product_id)) groups.set(row.product_id, []);
      groups.get(row.product_id).push(row);
    }
    const active = [];
    for (const [id, suppliers] of groups) {
      const available = suppliers.filter(s => !s.blocked), cheapest = available[0];
      const chosen = suppliers.find(s => String(s.id) === String(s.selected_supplier_id));
      if (!cheapest || (chosen ? Number(cheapest.total) >= Number(chosen.total)-0.005 : available.length < 2)) continue;
      active.push(id);
      const signature = JSON.stringify([String(cheapest.id),chosen ? String(chosen.id) : null,Number(cheapest.total),chosen ? Number(chosen.total) : null]);
      const claim = await pool.query(`INSERT INTO supplier_price_alerts(product_id,signature) VALUES($1,$2)
        ON CONFLICT(product_id) DO UPDATE SET signature=EXCLUDED.signature,claimed_at=NOW(),notified_at=NULL
        WHERE supplier_price_alerts.signature<>EXCLUDED.signature OR
          (supplier_price_alerts.notified_at IS NULL AND supplier_price_alerts.claimed_at<NOW()-INTERVAL '2 minutes')
        RETURNING product_id`,[id,signature]);
      if (!claim.rowCount) continue;
      const simulated = cheapest.is_simulated || chosen?.is_simulated;
      const euros = amount => new Intl.NumberFormat("fr-FR",{style:"currency",currency:"EUR"}).format(Number(amount));
      const delivered = await sendDiscordAlert(userId,"supplier_prices",{
        title:"Fournisseur moins cher disponible",
        description:simulated ? "Comparaison issue de la simulation AliExpress. Prix port inclus." : "Prix port inclus.",
        fields:[
          {name:"Produit",value:cheapest.product_name},
          {name:"Meilleur prix",value:`${cheapest.name} · ${euros(cheapest.total)}`},
          {name:"Fournisseur sélectionné",value:chosen ? `${chosen.name} · ${euros(chosen.total)}` : "Aucun"},
          ...(chosen ? [{name:"Économie par unité",value:euros(Number(chosen.total)-Number(cheapest.total))}] : [])
        ],
        color:simulated ? 0xf0b232 : 0x57f287
      });
      if (delivered) await pool.query("UPDATE supplier_price_alerts SET notified_at=NOW() WHERE product_id=$1 AND signature=$2",[id,signature]);
      else await pool.query("DELETE FROM supplier_price_alerts WHERE product_id=$1 AND signature=$2 AND notified_at IS NULL",[id,signature]);
    }
    await pool.query(`DELETE FROM supplier_price_alerts a USING products p WHERE a.product_id=p.id AND p.shop_id=$1
      AND ($2::bigint IS NULL OR p.id=$2) AND NOT (p.id=ANY($3::bigint[]))`,[shopId,productId,active]);
    return true;
  } catch (error) {
    console.error("Supplier price alert refresh failed:",error.message);
    return false;
  }
}
