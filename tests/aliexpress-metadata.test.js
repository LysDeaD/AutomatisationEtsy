import test from "node:test";
import assert from "node:assert/strict";
import { parseProductMetadata } from "../server/aliexpress/page-metadata.js";

test("reads public product metadata without inventing a price", () => {
  const html = `<meta property="og:url" content="//fr.aliexpress.com/item/1005011543473633.html">
    <meta property="og:type" content="product">
    <meta property="og:title" content="Article &amp; accessoires - AliExpress 26">
    <meta property="og:image" content="https://example.com/image.jpg">`;
  const result = parseProductMetadata(html, "1005011543473633");
  assert.equal(result.productDetails.title, "Article & accessoires");
  assert.equal(result.price, null);
  assert.equal(result.shippingFee, null);
  assert.equal(result.image, "https://example.com/image.jpg");
  assert.ok(result.warning);
  assert.throws(() => parseProductMetadata(html, "123456789012"));
});

test("uses a price only when the page explicitly supplies currency and amount", () => {
  const html = `<meta property="og:url" content="https://www.aliexpress.com/item/123456789012.html">
    <meta property="og:type" content="product"><meta property="og:title" content="Article">
    <meta property="product:price:amount" content="12.50"><meta property="product:price:currency" content="EUR">`;
  assert.equal(parseProductMetadata(html, "123456789012").price, 12.5);
});
