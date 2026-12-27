import test from "node:test";
import assert from "node:assert/strict";
import { summarizeSkuPrices } from "../server/aliexpress/prices.js";
import { lookupAliExpressProduct } from "../server/aliexpress/product.js";

test("discount uses the original price of the same variant", () => {
  assert.deepEqual(summarizeSkuPrices([
    { offer_sale_price: "10", sku_price: "20", currency_code: "EUR" },
    { offer_sale_price: "11", sku_price: "12", currency_code: "EUR" }
  ]), { price: 10, originalPrice: 20, currency: "EUR", discountPercent: 50 });
});

test("missing prices are not converted to zero and currencies are not mixed", () => {
  assert.equal(summarizeSkuPrices([{ sku_price: null }]).price, null);
  assert.equal(summarizeSkuPrices([
    { sku_price: "1", currency_code: "USD" },
    { sku_price: "8", currency_code: "EUR" }
  ]).price, 8);
});

test("lookup without configuration fails instead of producing sample data", async () => {
  await assert.rejects(lookupAliExpressProduct("https://www.aliexpress.com/item/123456789012.html"), /Configure/);
});
