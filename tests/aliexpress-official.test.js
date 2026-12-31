import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { callAliExpress } from "../server/aliexpress/top-client.js";
import { lookupSupplierProduct } from "../server/aliexpress/supplier-lookup.js";
import { lookupOfficialAliExpressProduct } from "../server/aliexpress/official-product.js";
import { extractAliExpressProductId } from "../server/aliexpress/product.js";
import { buildPlaceOrder, placeAliOrder, getAliOrder } from "../server/aliexpress/orders.js";
import { getAliFreight } from "../server/aliexpress/freight.js";

const credentials = {appKey:"key",appSecret:"secret",accessToken:"token"};
const url = "https://fr.aliexpress.com/item/1005011543473633.html?foo=bar";
const address = {name:"Test",address:"1 rue",city:"Paris",zip:"75001",country:"FR",phone:"+33123456789"};
const input = {productId:"1005011543473633",quantity:2,skuAttr:"14:70221",shippingService:"CAINIAO_STANDARD",address};

test("only HTTPS AliExpress product URLs are accepted", () => {
  assert.equal(extractAliExpressProductId(url),input.productId);
  for (const bad of ["http://www.aliexpress.com/item/1005011543473633.html",
    "https://aliexpress.com.evil.test/item/1005011543473633.html"]) assert.throws(() => extractAliExpressProductId(bad));
});
test("official requests are signed and no page reader is used", async () => {
  await callAliExpress("aliexpress.ds.product.get",{product_id:input.productId},credentials,async (endpoint,options) => {
    const url = new URL(endpoint);
    assert.equal(url.origin + url.pathname,"https://api-sg.aliexpress.com/sync");
    const params = Object.fromEntries(url.searchParams);
    assert.equal(params.sign_method,"sha256");
    assert.match(params.timestamp,/^\d{13}$/);
    const signature = params.sign; delete params.sign;
    const source = Object.keys(params).sort().map(k=>k+params[k]).join("");
    assert.equal(signature,createHmac("sha256","secret").update(source).digest("hex").toUpperCase());
    return Response.json({aliexpress_ds_product_get_response:{result:{}}});
  });
  await assert.rejects(lookupSupplierProduct(url,async()=>null),/Connecte/);
  const result = await lookupSupplierProduct(url,async()=>credentials,async (link,creds)=>({link,creds}));
  assert.equal(result.creds,credentials);
});
test("maps official product and reference markets", async () => {
  const result = await lookupOfficialAliExpressProduct(url,credentials,async () => Response.json({
    aliexpress_ds_product_get_response:{result:{
      ae_item_base_info_dto:{subject:"Article",product_id:input.productId,currency_code:"EUR"},
      ae_item_sku_info_dtos:{ae_item_sku_info_d_t_o:[{id:"14:70221",sku_price:"12",offer_sale_price:"10",currency_code:"EUR"}]},
      ae_store_info:{store_name:"Boutique"},ae_multimedia_info_dto:{image_urls:"https://example.com/image.jpg"}
    }}
  }));
  assert.equal(result.price,10);
  assert.equal(result.markets.length,5);
  assert.equal(result.productDetails.variants[0].skuAttr,"14:70221");
});
test("order payload validates address and preserves numeric IDs", async () => {
  const payload = buildPlaceOrder(input);
  const parsed = JSON.parse(payload.param_place_order_request4_open_api_d_t_o);
  assert.equal(parsed.product_items[0].sku_attr,"14:70221");
  assert.equal(parsed.logistics_address.country,"FR");
  assert.throws(()=>buildPlaceOrder({...input,address:{...address,zip:""}}));
  const ids = await placeAliOrder(input,credentials,async (method,params)=>{
    assert.equal(method,"aliexpress.trade.buy.placeorder");
    assert.ok(params.param_place_order_request4_open_api_d_t_o);
    return {result:{is_success:true,order_list:{number:["1234567890123456789"]}}};
  });
  assert.deepEqual(ids,["1234567890123456789"]);
  await assert.rejects(placeAliOrder(input,credentials,async()=>({result:{is_success:true}})),e=>e.uncertain);
});
test("reads order tracking and freight from official responses", async () => {
  const order = await getAliOrder("123456789",credentials,async()=>({result:{
    order_status:"FINISH",child_order_list:{aeop_child_order_info:[{product_id:input.productId,product_count:2}]},
    logistics_info_list:{ae_order_logistics_info:[{logistics_no:"TRACK",logistics_service:"EMS"}]}
  }}));
  assert.equal(order.items[0].quantity,2);
  assert.equal(order.shipments[0].trackingCode,"TRACK");
  const freight = await getAliFreight(input.productId,2,"FR","CN",credentials,async()=>({result:{
    success:true,aeop_freight_calculate_result_for_buyer_d_t_o_list:{aeop_freight_calculate_result_for_buyer_dto:[{error_code:0,service_name:"EMS",freight:{amount:"3",currency_code:"EUR"}}]}
  }}));
  assert.equal(freight[0].amount,"3");
});
test("preserves large numeric IDs returned by TOP", async () => {
  const body = await callAliExpress("aliexpress.ds.trade.order.get",{order_id:"123456789"},credentials,async()=>
    new Response('{"aliexpress_ds_trade_order_get_response":{"result":{"id":1234567890123456789}}}'));
  assert.equal(body.result.id,"1234567890123456789");
});

test("rejects an invalid app key without querying every country", async () => {
  let calls = 0;
  await assert.rejects(lookupOfficialAliExpressProduct(
    "https://www.aliexpress.us/item/3256811977026013.html?gatewayAdapt=4itemAdapt", credentials,
    async () => {
      calls++;
      return Response.json({error_response:{code:29,msg:"Invalid app Key"}});
    }), error => error.code === "invalid_app_key" && !error.message.includes("secret"));
  assert.equal(calls,1);
});

test("keeps delivery addresses out of the gateway URL for order placement", async () => {
  await callAliExpress("aliexpress.trade.buy.placeorder", {
    param_place_order_request4_open_api_d_t_o:'{"address":"private address"}'
  }, credentials, async (endpoint, options) => {
    assert.equal(new URL(endpoint).search,"");
    assert.ok(options.body.get("param_place_order_request4_open_api_d_t_o").includes("private address"));
    return Response.json({aliexpress_trade_buy_placeorder_response:{result:{is_success:true}}});
  });
});
