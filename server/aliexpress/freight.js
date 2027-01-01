import { callAliExpress } from "./top-client.js";

export async function getAliFreight(productId, quantity, country, origin, credentials, call = callAliExpress, priceInfo = {}) {
  if (!/^\d{8,24}$/.test(String(productId)) || !Number.isSafeInteger(quantity) || quantity < 1 ||
      !/^[A-Z]{2}$/.test(country) || !/^[A-Z]{2}$/.test(origin)) throw new Error("Pays ou quantité invalide.");
  const json = JSON.stringify({country_code:country,send_goods_country_code:origin,product_id:String(productId),product_num:quantity,...priceInfo})
    .replace(/"product_id":"(\d+)"/, '"product_id":$1');
  const response = await call("aliexpress.logistics.buyer.freight.calculate", {
    param_aeop_freight_calculate_for_buyer_d_t_o:json
  },credentials);
  if (response.result?.success === false) throw new Error("AliExpress n’a pas pu calculer la livraison.");
  const list = response.result?.aeop_freight_calculate_result_for_buyer_d_t_o_list;
  if (!list || !Object.hasOwn(list,"aeop_freight_calculate_result_for_buyer_dto"))
    throw new Error("AliExpress n’a pas fourni de résultat de livraison exploitable.");
  const rows = list.aeop_freight_calculate_result_for_buyer_dto;
  const entries = Array.isArray(rows) ? rows : rows ? [rows] : [];
  if (!entries.length && response.result?.error_desc)
    throw new Error("AliExpress n’a pas confirmé la disponibilité de la livraison.");
  if (entries.length && entries.every(row => row.success === false || (row.error_code != null && String(row.error_code) !== "0")))
    throw new Error("AliExpress a refusé le calcul de livraison.");
  return entries.filter(row =>
    (row.error_code == null || String(row.error_code) === "0") && row.success !== false && row.service_name
  ).map(row => ({service:row.service_name,amount:row.freight?.amount ?? null,
    currency:row.freight?.currency_code || null,estimatedDelivery:row.estimated_delivery_time || null}));
}

export async function getSupplierFreightQuote({ productId, country, origin, price, currency }, credentials, call = callAliExpress) {
  const validPrice = price !== null && price !== undefined && String(price).trim() !== "" &&
    Number.isFinite(Number(price)) && Number(price) >= 0;
  const priceInfo = validPrice && /^[A-Z]{3}$/.test(String(currency || ""))
    ? { price: String(price), price_currency: currency } : {};
  const offers = await getAliFreight(productId, 1, country, origin, credentials, call, priceInfo);
  const usable = offers.filter(offer => offer.amount !== null && offer.amount !== undefined &&
    String(offer.amount).trim() !== "" && Number.isFinite(Number(offer.amount)) && Number(offer.amount) >= 0 && offer.currency);
  const euro = usable.filter(offer => offer.currency.toUpperCase() === "EUR");
  const selected = (euro.length ? euro : usable.filter(offer => offer.currency === usable[0]?.currency))
    .sort((a,b) => Number(a.amount) - Number(b.amount))[0] || null;
  return {country, origin, quantity:1, offers:usable, selected};
}
