export function summarizeSkuPrices(skus, fallbackCurrency = "EUR") {
  const amount = value => {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  };
  const rows = skus.map(sku => ({
    price: amount(sku.offer_sale_price ?? sku.sku_price),
    originalPrice: amount(sku.sku_price),
    currency: sku.currency_code || fallbackCurrency,
  })).filter(row => row.price !== null);
  const preferred = rows.filter(row => row.currency === fallbackCurrency);
  const candidates = preferred.length ? preferred : rows.filter(row => row.currency === rows[0]?.currency);
  const cheapest = candidates.reduce((best, row) => !best || row.price < best.price ? row : best, null);
  const price = cheapest?.price ?? null;
  const originalPrice = cheapest?.originalPrice ?? null;
  return {
    price, originalPrice, currency: cheapest?.currency || fallbackCurrency,
    discountPercent: originalPrice && price !== null && originalPrice > price
      ? Math.round((1 - price / originalPrice) * 100) : 0,
  };
}
