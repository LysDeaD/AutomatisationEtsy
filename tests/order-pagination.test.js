import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const app=readFileSync(new URL("../js/app.js",import.meta.url),"utf8");
const start=app.indexOf("function orderPageSlice("),end=app.indexOf("function orderRowsHtml()",start);
const context=vm.createContext({});
vm.runInContext("let orderPage=1,orderPageSize=10;"+app.slice(start,end),context);
test("pages contain ten orders by default and clamp after filtering",()=>{
  const orders=Array.from({length:24},(_,i)=>i);
  assert.equal(context.orderPageSlice(orders).length,10);
  vm.runInContext("orderPage=3",context);
  assert.equal(context.orderPageSlice(orders)[0],20);
  assert.equal(context.orderPageSlice(orders).length,4);
  assert.equal(context.orderPageSlice(orders.slice(0,3)).length,3);
  assert.equal(vm.runInContext("orderPage",context),1);
});
test("larger page sizes and empty lists are supported",()=>{
  vm.runInContext("orderPageSize=25;orderPage=2",context);
  assert.equal(context.orderPageSlice(Array.from({length:30},(_,i)=>i)).length,5);
  assert.equal(context.orderPageSlice([]).length,0);
  assert.match(context.orderPaginationHtml(0),/page 1\/1/);
  assert.match(context.orderPaginationHtml(30),/value="25" selected/);
});
