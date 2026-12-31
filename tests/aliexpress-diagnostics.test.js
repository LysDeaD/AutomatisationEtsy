import test from "node:test";
import assert from "node:assert/strict";
import { fetchProductMetadata, AliExpressPageError, parseProductMetadata } from "../server/aliexpress/page-metadata.js";

test("reports access limits without pretending a product was read", async () => {
  await assert.rejects(
    fetchProductMetadata("123456789012", "fr.aliexpress.com", async () => new Response("", {status:403})),
    error => error instanceof AliExpressPageError && error.code === "access_limited" && error.message.includes("403")
  );
});

test("distinguishes network errors and a page without product metadata", async () => {
  await assert.rejects(
    fetchProductMetadata("123456789012", "fr.aliexpress.com", async () => { throw new Error("network"); }),
    error => error.code === "network"
  );
  assert.throws(() => parseProductMetadata("<html>Verification</html>", "123456789012"),
    error => error.code === "no_product");
});

test("accepts a verified product page URL when og:url is absent", () => {
  const html = '<meta property="og:type" content="product"><meta property="og:title" content="Article">';
  const result = parseProductMetadata(html, "123456789012", "https://fr.aliexpress.com/item/123456789012.html");
  assert.equal(result.productDetails.title, "Article");
  assert.throws(() => parseProductMetadata(html, "123456789012", "https://fr.aliexpress.com/item/999999999999.html"));
});
