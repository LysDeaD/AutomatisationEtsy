import test from "node:test";
import assert from "node:assert/strict";
import { getSupplierFreightQuote } from "../server/aliexpress/freight.js";

const input = {productId:"3256811977026013",country:"FR",origin:"CN",price:11.09,currency:"EUR"};
function response(rows) {
  return {result:{success:true,aeop_freight_calculate_result_for_buyer_d_t_o_list:{
    aeop_freight_calculate_result_for_buyer_dto:rows
  }}};
}
test("quotes one unit with destination, origin and price, selecting cheapest EUR including free shipping", async () => {
  const quote = await getSupplierFreightQuote(input,{},async (method,params)=>{
    assert.equal(method,"aliexpress.logistics.buyer.freight.calculate");
    const request = JSON.parse(params.param_aeop_freight_calculate_for_buyer_d_t_o);
    assert.equal(request.country_code,"FR");
    assert.equal(request.send_goods_country_code,"CN");
    assert.equal(request.product_num,1);
    assert.equal(request.price_currency,"EUR");
    return response([
      {service_name:"A",freight:{amount:"4",currency_code:"EUR"}},
      {service_name:"B",freight:{amount:"0",currency_code:"EUR"}},
      {service_name:"C",freight:{amount:"1",currency_code:"USD"}},
      {service_name:"D",error_code:1,freight:{amount:"0",currency_code:"EUR"}}
    ]);
  });
  assert.equal(quote.selected.service,"B");
  assert.equal(quote.selected.amount,"0");
  assert.equal(quote.offers.length,3);
});
test("does not invent a shipping cost when the provider omits it", async () => {
  const quote = await getSupplierFreightQuote(input,{},async()=>response([
    {service_name:"A",freight:{currency_code:"EUR"}}
  ]));
  assert.equal(quote.selected,null);
});
test("keeps the original currency when EUR is unavailable", async () => {
  const quote = await getSupplierFreightQuote(input,{},async()=>response([
    {service_name:"A",freight:{amount:"3",currency_code:"USD"}}
  ]));
  assert.equal(quote.selected.currency,"USD");
});

test("does not interpret an incomplete or rejected response as an unavailable destination",async()=>{
  await assert.rejects(()=>getSupplierFreightQuote(input,{},async()=>({result:{success:true}})));
  await assert.rejects(()=>getSupplierFreightQuote(input,{},async()=>({result:{
    success:true,error_desc:"product id is needed.",
    aeop_freight_calculate_result_for_buyer_d_t_o_list:{aeop_freight_calculate_result_for_buyer_dto:[]}
  }})));
  await assert.rejects(()=>getSupplierFreightQuote(input,{},async()=>response([{error_code:1}])));
});
