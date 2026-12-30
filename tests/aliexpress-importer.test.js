import test from "node:test";
import assert from "node:assert/strict";
import { extractAliExpressProductId, normalizeImportedProduct } from "../server/aliexpress/product.js";

test("accepts only AliExpress product links", () => {
  assert.equal(extractAliExpressProductId("https://www.aliexpress.us/item/123456789012.html?sku_id=3"), "123456789012");
  assert.throws(() => extractAliExpressProductId("https://aliexpress.com.example.org/item/123456789012.html"));
  assert.throws(() => extractAliExpressProductId("http://www.aliexpress.com/item/123456789012.html"));
});

test("normalizes imported variants and leaves missing data unknown", () => {
  const result = normalizeImportedProduct({ product: {
    id: 123456789012, name: "Article", currency: "EUR", shipping_fee: 2,
    images: ["//example.com/image.jpg"], props: [{name:"Color"}],
    skus: [{id:1,calculated_price:10,full_price:20,available_count:3,prop_values:[]}]
  }, raw: {} }, "123456789012");
  assert.equal(result.price, 10);
  assert.equal(result.discountPercent, 50);
  assert.equal(result.shippingFee, 2);
  assert.equal(result.name, null);
  assert.equal(result.markets[0].country, "Destination du navigateur");
  assert.equal(result.productDetails.variants[0].stock, 3);
  assert.equal(result.image, "https://example.com/image.jpg");
});

test("does not invent a shipping fee or a price", () => {
  const result = normalizeImportedProduct({product:{name:"Article",currency:"USD",skus:[]}}, "123456789012");
  assert.equal(result.shippingFee, null);
  assert.equal(result.price, null);
  assert.throws(() => normalizeImportedProduct({}, "123456789012"));
});
