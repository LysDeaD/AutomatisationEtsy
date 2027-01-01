const positiveTimestamp = value => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n < 253402300800 ? n : null;
};
const amount = value => value && typeof value === "object"
  ? { amount: Number(value.amount), divisor: Number(value.divisor) || 100, currency_code: String(value.currency_code || "") }
  : null;
const text = (value, max = 2000) => typeof value === "string" ? value.slice(0, max) : "";
const days = value => value !== null && value !== undefined && Number.isInteger(Number(value)) && Number(value) >= 0
  ? Number(value) : null;

export function receiptPurchaseDate(receipt) {
  const timestamp = positiveTimestamp(receipt?.create_timestamp ?? receipt?.created_timestamp);
  if (timestamp !== null) return new Date(timestamp * 1000).toISOString();
  for (const candidate of [receipt?.create_date, receipt?.created_at]) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const parsed = new Date(candidate);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

export function orderDetailsFromReceipt(receipt) {
  const transactions = (Array.isArray(receipt.transactions) ? receipt.transactions : []).map(line => ({
    transactionId: line.transaction_id == null ? null : String(line.transaction_id),
    listingId: line.listing_id == null ? null : String(line.listing_id),
    title: text(line.title, 300), sku: text(line.sku, 200),
    quantity: days(line.quantity), isDigital: typeof line.is_digital === "boolean" ? line.is_digital : null,
    price: amount(line.price), shippingCost: amount(line.shipping_cost),
    variations: (Array.isArray(line.variations) ? line.variations : []).map(v => ({
      name: text(v.formatted_name || v.property_name, 200),
      value: text(v.formatted_value || (Array.isArray(v.values) ? v.values.join(", ") : ""), 500)
    })),
    minProcessingDays: days(line.min_processing_days), maxProcessingDays: days(line.max_processing_days),
    expectedShipAt: positiveTimestamp(line.expected_ship_date),
    shippedAt: positiveTimestamp(line.shipped_timestamp),
    shippingMethod: text(line.shipping_method, 200)
  }));
  const shipments = (Array.isArray(receipt.shipments) ? receipt.shipments : []).map(shipment => ({
    carrier: text(shipment.carrier_name, 200), trackingCode: text(shipment.tracking_code, 200),
    notifiedAt: positiveTimestamp(shipment.shipment_notification_timestamp)
  }));
  const country = String(receipt.country_iso || "").toUpperCase();
  return {
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    updatedAt: positiveTimestamp(receipt.update_timestamp ?? receipt.updated_timestamp),
    paymentMethod: text(receipt.payment_method, 80),
    isPaid: typeof receipt.is_paid === "boolean" ? receipt.is_paid : null,
    isShipped: typeof receipt.is_shipped === "boolean" ? receipt.is_shipped : null,
    totals: Object.fromEntries(["subtotal","grandtotal","total_price","total_shipping_cost","total_tax_cost","total_vat_cost","discount_amt","gift_wrap_price"].map(key => [key, amount(receipt[key])])),
    buyerMessage: text(receipt.message_from_buyer), sellerMessage: text(receipt.message_from_seller),
    giftMessage: text(receipt.gift_message), transactions, shipments
  };
}
