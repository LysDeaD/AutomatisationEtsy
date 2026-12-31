import { callAliExpress } from "./top-client.js";

export async function getAliFreight(productId, quantity, country, origin, credentials, call = callAliExpress) {
  if (!/^\d{8,24}$/.test(String(productId)) || !Number.isSafeInteger(quantity) || quantity < 1 ||
      !/^[A-Z]{2}$/.test(country) || !/^[A-Z]{2}$/.test(origin)) throw new Error("Pays ou quantité invalide.");
  const json = JSON.stringify({country_code:country,send_goods_country_code:origin,product_id:String(productId),product_num:quantity})
    .replace(/"product_id":"(\d+)"/, '"product_id":$1');
  const response = await call("aliexpress.logistics.buyer.freight.calculate", {
    param_aeop_freight_calculate_for_buyer_d_t_o:json
  },credentials);
  if (response.result?.success === false) throw new Error("AliExpress n’a pas pu calculer la livraison.");
  const rows = response.result?.aeop_freight_calculate_result_for_buyer_d_t_o_list?.aeop_freight_calculate_result_for_buyer_dto;
  return (Array.isArray(rows) ? rows : rows ? [rows] : []).filter(row =>
    (row.error_code == null || String(row.error_code) === "0") && row.success !== false && row.service_name
  ).map(row => ({service:row.service_name,amount:row.freight?.amount ?? null,
    currency:row.freight?.currency_code || null,estimatedDelivery:row.estimated_delivery_time || null}));
}
