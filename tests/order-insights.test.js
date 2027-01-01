import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { orderDetailsFromReceipt, receiptPurchaseDate } from "../server/order-insights.js";

test("uses Etsy creation timestamp and safe receipt date fallbacks", () => {
  assert.equal(receiptPurchaseDate({create_timestamp:1799990000}),new Date(1799990000*1000).toISOString());
  assert.equal(receiptPurchaseDate({create_timestamp:null,create_date:"2026-12-30T12:00:00Z"}),"2026-12-30T12:00:00.000Z");
  assert.equal(receiptPurchaseDate({create_timestamp:0,create_date:"not-a-date"}),null);
});

test("captures Etsy order details without address lines", () => {
  const details = orderDetailsFromReceipt({
    country_iso:"FR", first_line:"private", is_paid:true,
    transactions:[{transaction_id:1,listing_id:2,quantity:3,expected_ship_date:1800000000,
      max_processing_days:5,sku:"A",variations:[{formatted_name:"Size",formatted_value:"M"}]}],
    shipments:[{carrier_name:"Carrier",tracking_code:"ABC",shipment_notification_timestamp:1799990000}]
  });
  assert.equal(details.country,"FR");
  assert.equal(details.transactions[0].expectedShipAt,1800000000);
  assert.equal(details.transactions[0].variations[0].value,"M");
  assert.equal(details.shipments[0].trackingCode,"ABC");
  assert.equal(JSON.stringify(details).includes("private"),false);
});

const context = vm.createContext({document:{addEventListener(){}},setInterval(){},Date,Intl});
vm.runInContext(readFileSync(new URL("../js/order-insights.js",import.meta.url),"utf8"),context);
test("deadlines use Etsy date first and label working-day estimates", () => {
  const result=context.orderLineDeadline({purchaseDate:"2026-12-18T12:00:00Z"},
    {expectedShipAt:null,maxProcessingDays:1});
  assert.equal(result.estimated,true);
  assert.equal(new Date(result.at).toISOString(),"2026-12-21T23:59:59.999Z");
  const official=context.orderLineDeadline({purchaseDate:"2026-12-18T12:00:00Z"},
    {expectedShipAt:Date.parse("2026-12-20T00:00:00Z")/1000,maxProcessingDays:8});
  assert.equal(official.estimated,false);
  assert.equal(new Date(official.at).toISOString(),"2026-12-20T23:59:59.999Z");
});
test("counts tracking and compares shipped lines without counting digital orders", () => {
  const deadline=Date.parse("2026-12-20T00:00:00Z")/1000;
  const stats=context.orderDispatchStats([
    {statut:"Expédiée",details:{transactions:[{expectedShipAt:deadline,shippedAt:deadline+3600}],shipments:[{trackingCode:"A"}]}},
    {statut:"Expédiée",details:{transactions:[{expectedShipAt:deadline,shippedAt:deadline+86400}]}},
    {statut:"Expédiée",details:{transactions:[{isDigital:true}]}},
    {statut:"Annulée",details:{transactions:[{isDigital:false}]}}
  ]);
  assert.equal(stats.total,2);assert.equal(stats.tracked,1);
  assert.equal(stats.onTime,1);assert.equal(stats.late,1);
});
test("alerts exclude completed orders and unknown deadlines", () => {
  const at=Date.parse("2026-12-20T00:00:00Z")/1000;
  const order={details:{transactions:[{expectedShipAt:at}]}};
  assert.equal(context.orderDeadlineInfo(order,Date.parse("2026-12-19T12:00:00Z")).state,"soon");
  assert.equal(context.orderDeadlineInfo(order,Date.parse("2026-12-22T00:00:00Z")).state,"late");
  assert.equal(context.orderDeadlineInfo({...order,isCompleted:true}).state,"finished");
  assert.equal(context.orderDeadlineInfo({details:null}),null);
});

test("keeps the existing revenue chart and switches to countries", () => {
  Object.assign(context,{
    allShopsMode:false,
    chart:()=>'<div class="card chart-layout"><div role="img"></div><h3>CA brut posté par commande</h3></div>',
    esc:value=>String(value),table:(headers,rows)=>JSON.stringify([headers,rows])
  });
  const orders=[{details:{country:"FR"}},{details:{country:"DE"}}];
  const revenue=context.orderStatisticsChart(orders);
  assert.match(revenue,/card chart-layout/);
  assert.match(revenue,/data-stat-pie="countries"/);
  assert.equal((revenue.match(/role="img"/g)||[]).length,1);
  vm.runInContext("orderStatsChartMode='countries'",context);
  const countries=context.orderStatisticsChart(orders);
  assert.match(countries,/Commandes par pays/);
  assert.match(countries,/data-stat-pie="revenue"/);
  assert.match(countries,/card chart-layout/);
  assert.ok(countries.includes('</div><div><h3>Commandes par pays'));
  assert.equal((countries.match(/role="img"/g)||[]).length,1);
});
