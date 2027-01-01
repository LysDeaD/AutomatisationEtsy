import test from "node:test";
import assert from "node:assert/strict";
import { calculateDestinationQuote, destinationQuoteInput } from "../server/supplier-destinations.js";

const input={productId:"3256811977026013",country:"US",origin:"CN",quantity:3};
const product={price:10,currency:"EUR",productDetails:{variants:[
  {id:"sku-1",price:12,currency:"EUR"},{id:"sku-2",price:8,currency:"EUR"}
]}};

test("uses destination, quantity and selected variant for the full shipping quote",async()=>{
  const quote=await calculateDestinationQuote({...input,sku:"sku-1"},{},async(id,country)=>{
    assert.equal(country,"US");return product;
  },async(id,qty,country,origin,credentials,call,price)=>{
    assert.equal(qty,3);assert.equal(origin,"CN");assert.equal(price.price,"12");
    return [{service:"A",amount:5,currency:"EUR"},{service:"B",amount:3,currency:"EUR"}];
  });
  assert.deepEqual(quote,{status:"available",origin:"CN",itemPrice:12,shippingTotal:3,currency:"EUR",service:"B"});
});

test("distinguishes no shipping from unknown prices and currencies",async()=>{
  const lookup=async()=>product;
  assert.equal((await calculateDestinationQuote(input,{},lookup,async()=>[])).status,"unavailable");
  assert.equal((await calculateDestinationQuote(input,{},lookup,async()=>[{amount:2,currency:"USD"}])).status,"unknown");
  assert.equal((await calculateDestinationQuote({...input,sku:"missing"},{},lookup,async()=>{throw Error("unexpected")})).status,"unknown");
  await assert.rejects(()=>calculateDestinationQuote(input,{},lookup,async()=>{throw Error("API down")}));
});

test("reads saved origin and SKU without guessing a destination",()=>{
  assert.deepEqual(destinationQuoteInput([{shippingQuote:{origin:"PL"},selectedSkuId:"123"}]),{origin:"PL",sku:"123"});
  assert.deepEqual(destinationQuoteInput([]),{origin:"CN",sku:null});
});
