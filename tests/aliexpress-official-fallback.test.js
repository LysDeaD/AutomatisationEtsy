import test from "node:test";
import assert from "node:assert/strict";
import { AliExpressPageError } from "../server/aliexpress/page-metadata.js";
import { lookupSupplierProduct } from "../server/aliexpress/supplier-lookup.js";
import { lookupOfficialAliExpressProduct } from "../server/aliexpress/official-product.js";

const url = "https://fr.aliexpress.com/item/1005011543473633.html";
const credentials = {appKey:"test-key",appSecret:"test-secret",accessToken:"test-token"};
const blocked = async () => { throw new AliExpressPageError("no_product", "Page inaccessible"); };

test("uses official connection when the page is unavailable", async () => {
  const result = await lookupSupplierProduct(url, async () => credentials, {
    readPage:blocked, readOfficial:async (link, config) => {
      assert.equal(link, url); assert.equal(config, credentials);
      return {productDetails:{source:"official-api"}};
    }
  });
  assert.equal(result.productDetails.source, "official-api");
});

test("keeps partial data when no official connection exists", async () => {
  const partial = {price:null, warning:"Lecture partielle"};
  assert.equal(await lookupSupplierProduct(url, async () => null, {readPage:async () => partial}), partial);
});

test("reports missing connection and preserves normal page reads", async () => {
  await assert.rejects(lookupSupplierProduct(url, async () => null, {readPage:blocked}),
    error => error.code === "no_product" && error.message.includes("Connexion API"));
  const page = {price:12, name:"Boutique"};
  assert.equal(await lookupSupplierProduct(url, async () => { throw Error("unexpected"); }, {readPage:async () => page}), page);
});

test("maps the official product response and market prices", async () => {
  const result = await lookupOfficialAliExpressProduct(url, credentials, async (_endpoint, options) => {
    const params = options.body;
    assert.equal(params.get("method"), "aliexpress.ds.product.get");
    assert.equal(params.get("product_id"), "1005011543473633");
    assert.ok(params.get("sign"));
    return Response.json({aliexpress_ds_product_get_response:{result:{
      ae_item_base_info_dto:{subject:"Article",product_id:"1005011543473633",currency_code:"EUR"},
      ae_item_sku_info_dtos:{ae_item_sku_info_d_t_o:[{sku_code:"sku",sku_price:"12",offer_sale_price:"10",currency_code:"EUR"}]},
      ae_store_info:{store_name:"Boutique"},ae_multimedia_info_dto:{image_urls:"https://example.com/image.jpg"}
    }}});
  });
  assert.equal(result.price, 10);
  assert.equal(result.name, "Boutique");
  assert.equal(result.markets.length, 5);
  assert.equal(result.productDetails.source, "official-api");
});
