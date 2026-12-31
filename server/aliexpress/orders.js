import { callAliExpress, AliExpressApiError } from "./top-client.js";

const list = value => Array.isArray(value) ? value : value ? [value] : [];
export function validAliOrderId(value) { return /^\d{8,24}$/.test(String(value || "")); }

export function buildPlaceOrder({ productId, quantity, skuAttr, shippingService, address }) {
  if (!validAliOrderId(productId) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 9999) {
    throw new Error("Produit ou quantité invalide.");
  }
  if (skuAttr && !/^\d+:\d+(?:;\d+:\d+)*$/.test(skuAttr)) throw new Error("Variante AliExpress invalide.");
  if (shippingService && !/^[\w .-]{1,100}$/.test(shippingService)) throw new Error("Transport AliExpress invalide.");
  const clean = value => String(value || "").trim();
  const destination = {
    full_name: clean(address?.name), contact_person: clean(address?.name),
    address: clean(address?.address), address2: clean(address?.address2),
    city: clean(address?.city), province: clean(address?.province),
    zip: clean(address?.zip), country: clean(address?.country).toUpperCase(),
    mobile_no: clean(address?.phone)
  };
  if (!destination.full_name || !destination.address || !destination.city || !destination.zip ||
      !destination.mobile_no || !/^[A-Z]{2}$/.test(destination.country) ||
      Object.values(destination).some(value => value.length > 200)) {
    throw new Error("Complète le nom, l’adresse, la ville, le code postal, le pays et le téléphone.");
  }
  const item = { product_id: String(productId), product_count: quantity };
  if (skuAttr) item.sku_attr = skuAttr;
  if (shippingService) item.logistics_service_name = shippingService;
  // Serialize the product ID as a JSON number without losing integer precision.
  const json = JSON.stringify({ logistics_address: destination, product_items: [item] })
    .replace(/"product_id":"(\d+)"/, '"product_id":$1');
  return { param_place_order_request4_open_api_d_t_o: json };
}

export async function placeAliOrder(input, credentials, call = callAliExpress) {
  const response = await call("aliexpress.trade.buy.placeorder", buildPlaceOrder(input), credentials);
  const result = response.result;
  if (result?.is_success === false || String(result?.is_success) === "false") {
    throw new AliExpressApiError("AliExpress : " + String(result.error_msg || result.error_code || "commande refusée").slice(0, 300));
  }
  const ids = list(result?.order_list?.number ?? result?.order_list).map(String);
  if (!ids.length || ids.some(id => !validAliOrderId(id))) {
    throw new AliExpressApiError("AliExpress n’a pas confirmé les numéros de commande. Vérifie ton compte avant toute nouvelle tentative.", { uncertain: true });
  }
  return ids;
}

export async function getAliOrder(orderId, credentials, call = callAliExpress) {
  if (!validAliOrderId(orderId)) throw new Error("Numéro de commande AliExpress invalide.");
  const response = await call("aliexpress.ds.trade.order.get", { order_id: String(orderId) }, credentials);
  if (!response.result) throw new Error("AliExpress n’a pas renvoyé la commande.");
  const result = response.result;
  return {
    id: String(orderId), status: result.order_status || null, logisticsStatus: result.logistics_status || null,
    amount: result.order_amount?.amount ?? null, currency: result.order_amount?.currency_code || null,
    items: list(result.child_order_list?.aeop_child_order_info).map(item => ({
      productId: String(item.product_id || ""), quantity: Number(item.product_count) || 0
    })),
    shipments: list(result.logistics_info_list?.ae_order_logistics_info).map(item => ({
      trackingCode: item.logistics_no || "", service: item.logistics_service || ""
    }))
  };
}
