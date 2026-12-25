const ORDER_DAY = 86400000;
function orderTimestamp(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value * 1000 : Date.parse(value);
  return Number.isFinite(n) ? n : null;
}
function orderDayEnd(timestamp) {
  const d = new Date(timestamp);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - 1;
}
function estimatedOrderDeadline(purchaseDate, days) {
  const start = orderTimestamp(purchaseDate);
  if (start === null || days === null || days === undefined || !Number.isInteger(Number(days)) || days < 0 || days > 3650) return null;
  const d = new Date(start);
  let remaining = Number(days);
  while (remaining > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) remaining--;
  }
  return orderDayEnd(d.getTime());
}
function orderPhysicalLines(order) {
  return (order.details?.transactions || []).filter(line => line.isDigital !== true);
}
function orderLineDeadline(order, line) {
  const official = orderTimestamp(line.expectedShipAt);
  if (official !== null) return { at: orderDayEnd(official), estimated: false };
  const estimate = estimatedOrderDeadline(order.purchaseDate, line.maxProcessingDays);
  return estimate === null ? null : { at: estimate, estimated: true };
}
function orderDeadlineInfo(order, now = Date.now()) {
  const lines = orderPhysicalLines(order);
  const deadlines = lines.map(line => orderLineDeadline(order, line)).filter(Boolean);
  if (!deadlines.length) return null;
  const first = deadlines.reduce((a,b) => a.at <= b.at ? a : b);
  const finished = order.isCompleted || ['Expédiée','Livrée','Annulée'].includes(order.statut) || Boolean(order.shippedAt);
  return { ...first, incomplete: deadlines.length < lines.length, finished,
    state: finished ? 'finished' : now > first.at ? 'late' : first.at-now <= 2*ORDER_DAY ? 'soon' : 'normal' };
}
function orderCountryCode(order) {
  const code = String(order.details?.country || '').toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : '';
}
function orderCountryName(code) {
  if (!code) return 'Pays non communiqué';
  try { return new Intl.DisplayNames(['fr'], { type:'region' }).of(code) || code; } catch { return code; }
}
function orderDateLabel(timestamp) {
  return new Date(timestamp).toLocaleDateString('fr-FR',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
}
function orderDeadlineLabel(order, now = Date.now()) {
  const info = orderDeadlineInfo(order, now);
  if (!info) return '<span class="note">Date limite non communiquée</span>';
  const hours = Math.max(1,Math.ceil(Math.abs(info.at-now)/3600000));
  const duration = hours >= 24 ? Math.ceil(hours/24)+' j' : hours+' h';
  const status = info.finished ? (order.statut==='Annulée'?'Annulée':'Traitée') : info.state === 'late' ? 'En retard de '+duration : 'Reste '+duration;
  const tone = info.state === 'late' ? 'bad' : info.state === 'soon' ? 'warn' : 'neutral';
  return '<span class="badge '+tone+'">'+status+'</span> <small>Limite '+orderDateLabel(info.at)+
    (info.estimated?' · estimée':' · Etsy')+(info.incomplete?' · certaines lignes sans date':'')+'</small>';
}
function orderDeadlineAlertPanel(orders) {
  const issues = orders.map(order=>({order,info:orderDeadlineInfo(order)}))
    .filter(item=>item.info && ['soon','late'].includes(item.info.state)).sort((a,b)=>a.info.at-b.info.at);
  if (!issues.length) return '<div data-order-deadline-alert></div>';
  return '<div data-order-deadline-alert><section class="card"><h2>Dates d’expédition à surveiller</h2>'+
    '<p class="note">Alerte dans les 48 heures précédant la limite, puis en cas de retard.</p>'+
    table(['Commande','Boutique','Date limite','État'],issues.map(({order,info})=>[
      '<button class="btn small" type="button" data-v="orders">#'+esc(order.num)+'</button>',esc(order.shopName||'—'),
      orderDateLabel(info.at)+(info.estimated?' · estimée':''),orderDeadlineLabel(order)
    ]))+'</section></div>';
}
function orderTrackingPresent(order) {
  return Boolean(String(order.trackingCode||'').trim() || (order.details?.shipments||[]).some(s=>String(s.trackingCode||'').trim()));
}
function orderDispatchStats(orders) {
  const eligible = orders.filter(o=>o.statut!=='Annulée' && (orderPhysicalLines(o).length || !(o.details?.transactions||[]).length));
  const tracked = eligible.filter(orderTrackingPresent).length;
  let onTime=0, late=0, estimatedOnTime=0, unknown=0, shipped=0;
  for (const order of eligible) {
    const lines=orderPhysicalLines(order), shipments=order.details?.shipments||[];
    const notified=shipments.map(s=>orderTimestamp(s.notifiedAt)).filter(t=>t!==null);
    const local=orderTimestamp(order.shippedAt);
    const isShipped=Boolean(local!==null || order.details?.isShipped || ['Expédiée','Livrée'].includes(order.statut) ||
      lines.some(l=>orderTimestamp(l.shippedAt)!==null) || notified.length);
    if (!isShipped) continue;
    shipped++;
    if (!lines.length) { unknown++; continue; }
    const comparisons=lines.map(line=>{
      const deadline=orderLineDeadline(order,line);
      const shippedAt=orderTimestamp(line.shippedAt) ?? local ?? (notified.length?Math.max(...notified):null);
      return deadline && shippedAt!==null ? { onTime:shippedAt<=deadline.at, estimated:deadline.estimated } : null;
    });
    if (comparisons.some(x=>!x)) { unknown++; continue; }
    if (comparisons.some(x=>x.estimated)) {
      if (comparisons.every(x=>x.onTime)) estimatedOnTime++;
      else unknown++;
    } else if (comparisons.every(x=>x.onTime)) onTime++;
    else late++;
  }
  return {total:eligible.length,tracked,shipped,onTime,late,estimatedOnTime,unknown};
}
let orderStatsChartMode='revenue',orderStatsCurrency='';
function orderStatsPieRows(rows,heading,firstLabel,valueLabel,formatValue) {
  const colors=['#2563eb','#10b981','#f59e0b','#e11d48','#8b5cf6','#06b6d4','#f97316','#84cc16','#64748b'];
  const sorted=rows.filter(row=>Number.isFinite(row.value)&&row.value>0).sort((a,b)=>b.value-a.value);
  const items=sorted.length>8?[...sorted.slice(0,8),{label:'Autres',value:sorted.slice(8).reduce((n,r)=>n+r.value,0)}]:sorted;
  const total=items.reduce((n,row)=>n+row.value,0);
  if(!total)return '<p class="note">Aucune donnée disponible pour cette répartition.</p>';
  let position=0;
  const segments=items.map((item,i)=>{const start=position;position+=item.value/total*100;return colors[i]+' '+start+'% '+position+'%'});
  return '<h3>'+esc(heading)+'</h3><div class="pie" role="img" aria-label="'+esc(heading)+'" style="background:conic-gradient('+segments.join(',')+')"></div>'+
    table([firstLabel,valueLabel,'Part'],items.map((item,i)=>[
      '<i style="background:'+colors[i]+'"></i>'+esc(item.label),formatValue(item.value),(100*item.value/total).toFixed(1)+' %'
    ]));
}
function orderStatsRevenueRows() {
  const sources=allShopsMode?allShopFinance.map(item=>({data:item.data,shop:item.shop})):
    financeData&&financeDataShopId===activeShopId?[{data:financeData,shop:liveShops.find(shop=>Number(shop.id)===Number(activeShopId))}]:[];
  const currencies=new Map();
  for(const {data,shop} of sources)for(const payment of data.payments?.results||[]){
    const currency=payment.shop_currency||payment.currency||shop?.currency;
    const value=financeAmount(payment.posted_gross??payment.amount_gross);
    if(!currency||value===null||value<=0)continue;
    if(!currencies.has(currency))currencies.set(currency,new Map());
    const rows=currencies.get(currency),key=String(shop?.id)+':'+String(payment.receipt_id??payment.payment_id);
    const current=rows.get(key)||{label:(allShopsMode&&shop?shop.name+' · ':'')+(payment.receipt_id?'#'+payment.receipt_id:'Paiement #'+(payment.payment_id??'—')),value:0};
    current.value+=value;rows.set(key,current);
  }
  return currencies;
}
function orderStatisticsChart(orders) {
  const next=orderStatsChartMode==='revenue'?'countries':'revenue';
  const button='<button class="btn small" type="button" data-stat-pie="'+next+'">Afficher '+(next==='countries'?'les pays':'le CA')+'</button>';
  let content='';
  if(orderStatsChartMode==='countries'){
    const countries=new Map();let missing=0;
    for(const order of orders.filter(o=>o.statut!=='Annulée')){
      const code=orderCountryCode(order);
      if(!code){missing++;continue}
      countries.set(code,(countries.get(code)||0)+1);
    }
    content=orderStatsPieRows([...countries].map(([code,value])=>({label:orderCountryName(code),value})),
      'Commandes par pays de livraison','Pays','Commandes',value=>value.toLocaleString('fr-FR'))+
      '<p class="note">Commandes synchronisées hors annulations.</p>'+(missing?'<p class="note">'+missing+' commande(s) sans pays communiqué, exclues du graphique.</p>':'');
  }else{
    const currencies=orderStatsRevenueRows(),codes=[...currencies.keys()];
    if(!codes.includes(orderStatsCurrency))orderStatsCurrency=codes[0]||'';
    const selector=codes.length>1?'<label>Devise <select class="input-mini" data-stat-currency>'+codes.map(code=>
      '<option value="'+esc(code)+'" '+(code===orderStatsCurrency?'selected':'')+'>'+esc(code)+'</option>').join('')+'</select></label>':'';
    const rows=[...(currencies.get(orderStatsCurrency)?.values()||[])];
    content=selector+orderStatsPieRows(rows,'CA brut posté par commande','Commande','Montant',value=>financeMoney(value*100,orderStatsCurrency))+
      '<p class="note">Montants bruts des paiements Etsy chargés sur la période financière.</p>';
  }
  return '<section class="card order-insights"><div class="section-row"><h2>Répartition</h2><div role="group" aria-label="Choisir le graphique">'+
    button+'</div></div><div id="orderStatsChartContent">'+content+'</div></section>';
}
function orderInsightsAnalytics(orders) {
  const stats=orderDispatchStats(orders);
  return '<section class="card order-insights"><h2>Expéditions</h2><div class="grid grid-3">'+
    kpi('Commandes avec suivi',stats.total?(100*stats.tracked/stats.total).toFixed(1)+' %':'—')+
    kpi('Expédiées à temps · dates Etsy',stats.onTime)+kpi('Expédiées en retard · dates Etsy',stats.late)+
    '</div><p class="note">'+stats.tracked+' / '+stats.total+' commandes non annulées, hors articles numériques. '+
    stats.shipped+' expédiées. '+stats.estimatedOnTime+' à temps selon un délai estimé ; '+stats.unknown+' sans comparaison fiable. La date de notification Etsy peut servir de date d’expédition lorsque la date par article est absente.</p></section>'+
    orderStatisticsChart(orders);
}
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-stat-pie]');
  if(!button)return;
  event.preventDefault();orderStatsChartMode=button.dataset.statPie;
  const section=button.closest('.order-insights');
  if(section)section.outerHTML=orderStatisticsChart(D.cmd);
});
document.addEventListener('change',event=>{
  if(!event.target.matches('[data-stat-currency]'))return;
  orderStatsCurrency=event.target.value;
  const section=event.target.closest('.order-insights');
  if(section)section.outerHTML=orderStatisticsChart(D.cmd);
});
function orderDetailsHtml(order) {
  const details=order.details, lines=details?.transactions||[], shipments=details?.shipments||[];
  const country=orderCountryName(orderCountryCode(order));
  const formatMoney=value=>value&&Number.isFinite(value.amount)?money(value.amount/(value.divisor||100),value.currency_code||'EUR'):'—';
  const totalLabels={subtotal:'Sous-total',grandtotal:'Total payé',total_shipping_cost:'Livraison',total_tax_cost:'Taxes',total_vat_cost:'TVA',discount_amt:'Réduction',gift_wrap_price:'Emballage cadeau'};
  return '<details class="finance-disclosure"><summary>Détails de la commande</summary>'+
    '<dl class="order-detail-facts"><div><dt>Pays de livraison</dt><dd>'+esc(country)+'</dd></div>'+
    '<div><dt>Paiement</dt><dd>'+esc(details?.paymentMethod||'Non communiqué')+'</dd></div>'+
    (details?.isPaid===null||details?.isPaid===undefined?'':'<div><dt>Payée</dt><dd>'+(details.isPaid?'Oui':'Non')+'</dd></div>')+
    (orderTimestamp(details?.updatedAt)===null?'':'<div><dt>Dernière mise à jour Etsy</dt><dd>'+orderDateLabel(orderTimestamp(details.updatedAt))+'</dd></div>')+
    Object.entries(totalLabels).filter(([key])=>details?.totals?.[key]).map(([key,label])=>'<div><dt>'+label+'</dt><dd>'+formatMoney(details.totals[key])+'</dd></div>').join('')+'</dl>'+
    (lines.length?table(['Article','SKU','Quantité','Variations','Prix','Mode d’envoi','Préparation','Expédition prévue'],lines.map(line=>{
      const deadline=orderLineDeadline(order,line);
      return [esc(line.title||'—'),esc(line.sku||'—'),line.quantity??'—',
        esc((line.variations||[]).map(v=>v.name+': '+v.value).join(' · ')||'—'),formatMoney(line.price),esc(line.shippingMethod||'—'),line.maxProcessingDays==null?'—':(line.minProcessingDays??'—')+'–'+line.maxProcessingDays+' j',
        deadline?orderDateLabel(deadline.at)+(deadline.estimated?' · estimée':''):'—'];
    })):'<p class="note">Détails des articles non communiqués. Synchronise les commandes pour les actualiser.</p>')+
    (shipments.length?table(['Transporteur','Suivi','Notification'],shipments.map(s=>[
      esc(s.carrier||'—'),esc(s.trackingCode||'—'),orderTimestamp(s.notifiedAt)!==null?orderDateLabel(orderTimestamp(s.notifiedAt)):'—'
    ])):'')+
    [['Message de l’acheteur',details?.buyerMessage],['Message du vendeur',details?.sellerMessage],['Message cadeau',details?.giftMessage]]
      .filter(([,value])=>value).map(([label,value])=>'<p><strong>'+label+'</strong> '+esc(value)+'</p>').join('')+'</details>';
}
setInterval(()=>{
  if(document.hidden)return;
  if(typeof D!=='undefined'&&typeof view!=='undefined'&&['overview','alerts','orders'].includes(view)){
    document.querySelectorAll('[data-order-deadline-alert]').forEach(node=>{node.outerHTML=orderDeadlineAlertPanel(D.cmd)});
  }
  document.querySelectorAll('[data-order-deadline]').forEach(node=>{
    try{node.innerHTML=orderDeadlineLabel(JSON.parse(node.dataset.orderDeadline))}catch{}
  });
},60000);
