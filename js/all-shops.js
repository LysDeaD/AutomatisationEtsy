V.allProductDetail=['Fiche produit',()=> ''];
let allShopLoading=false,allShopFinanceError='',allProductDetails=null,allProductDetailsError='',allProductDetailsRequest=0;
let allSearch='',allShopFilter='all';

async function readAllShopJson(url){
  const response=await fetch(url),result=await response.json();
  if(!response.ok)throw Error(result.error||'Lecture impossible.');
  return result;
}
async function selectAllShops(){
  const request=++allShopRequest;
  allShopsMode=true;activeShopId=null;currentStore='all';localStorage.setItem('dc_shop_id','all');
  financeRequestId++;financeLoading=false;financeData=null;financeDataShopId=null;financeDataPeriod='';
  allShopData=[];allShopFinance=[];allShopFinancePeriod='365';allShopFinanceLoading=false;allShopFinanceError='';
  allShopLoading=true;allShopLoadError='';allSelectedProduct=null;allProductDetails=null;allSearch='';allShopFilter='all';orderPage=1;
  D.prod=[];D.cmd=[];D.four=[];
  if(['productDetail','editProduct','createProduct','allProductDetail'].includes(view))view='products';
  $('storeSelect').value='all';$('storeSelect').disabled=true;draw();
  try{
    const results=await Promise.allSettled(liveShops.map(async shop=>{
      const id=Number(shop.id);
      const [products,orders,suppliers]=await Promise.all(['products','orders','suppliers'].map(path=>readAllShopJson('/api/shops/'+id+'/'+path)));
      const annotate=items=>items.map(item=>({...item,shopId:id,shopName:shop.name,shopCurrency:shop.currency||'EUR'}));
      return{shop,products:annotate(mapShopProducts(products)),orders:annotate(mapShopOrders(orders)),suppliers:annotate(mapShopSuppliers(suppliers))};
    }));
    if(request!==allShopRequest)return;
    allShopData=results.filter(item=>item.status==='fulfilled').map(item=>item.value);
    const failed=results.flatMap((item,i)=>item.status==='rejected'?[liveShops[i].name]:[]);
    allShopLoadError=failed.length?'Données indisponibles pour : '+failed.join(', ')+'. Les totaux affichés sont partiels.':'';
    D.prod=allShopData.flatMap(item=>item.products);D.cmd=allShopData.flatMap(item=>item.orders);D.four=allShopData.flatMap(item=>item.suppliers);
    void refreshAllDestinations(allShopData,request);
  }catch(error){if(request===allShopRequest)allShopLoadError=error.message}
  finally{if(request===allShopRequest){allShopLoading=false;$('storeSelect').disabled=false;draw()}}
}
async function refreshAllDestinations(items,request){
  for(const item of items){
    if(!allShopsMode||request!==allShopRequest)return;
    await refreshAllShopDestinations(item,request);
  }
}
async function refreshAllShopDestinations(item,request){
  try{
    await loadSupplierDestinations(item.shop.id,true);
    const orders=await readAllShopJson('/api/shops/'+item.shop.id+'/orders');
    if(!allShopsMode||request!==allShopRequest)return;
    item.orders=mapShopOrders(orders).map(order=>({...order,shopId:Number(item.shop.id),shopName:item.shop.name,shopCurrency:item.shop.currency||'EUR'}));
    D.cmd=allShopData.flatMap(entry=>entry.orders);
    if(!$('dlg')?.open)draw();
  }catch(error){console.warn('Actualisation des coûts fournisseurs indisponible.',error.message)}
}
async function loadAllShopFinances(period='365'){
  if(!allShopsMode||allShopFinanceLoading||paused)return;
  const request=allShopRequest;
  allShopFinancePeriod=period;allShopFinanceLoading=true;allShopFinance=[];allShopFinanceError='';
  const now=Math.floor(Date.now()/1000),start=period==='ytd'?Math.floor(new Date(new Date().getFullYear(),0,1).getTime()/1000):now-Number(period)*86400;
  draw();
  const results=await Promise.allSettled(liveShops.map(async shop=>({shop,data:await readAllShopJson('/api/shops/'+shop.id+'/etsy-finances?min_created='+start+'&max_created='+now)})));
  if(request!==allShopRequest||!allShopsMode)return;
  allShopFinance=results.filter(item=>item.status==='fulfilled').map(item=>item.value);
  const failed=results.flatMap((item,i)=>item.status==='rejected'?[liveShops[i].name]:[]);
  allShopFinanceError=failed.length?'Finances indisponibles pour : '+failed.join(', ')+'. Les montants sont partiels.':'';
  allShopFinanceLoading=false;draw();
}
function allShopTotals(){
  const groups=new Map();
  for(const {shop,data} of allShopFinance){
    const currency=shop.currency||'EUR',totals=financeAccountBreakdowns(currency,true,data);
    if(!totals)continue;
    const min=Number(data.minCreated)||0,max=Number(data.maxCreated)||Infinity;
    const orders=(allShopData.find(item=>Number(item.shop.id)===Number(shop.id))?.orders||[]).filter(order=>{
      const date=new Date(order.purchaseDate).getTime()/1000;
      return order.purchaseDate&&Number.isFinite(date)&&date>=min&&date<=max&&(order.statut!=='Annulée'||order.supplierOrderReference);
    });
    const cost=orders.reduce((sum,order)=>sum+order.supplierCost,0);
    const uncosted=orders.reduce((sum,order)=>sum+(order.uncostedUnits||0),0);
    const group=groups.get(currency)||{currency,gross:0,refundTotal:0,salesNet:0,feesNet:0,marketingNet:0,etsyNet:0,supplierCost:0,profit:0,uncosted:0,shops:[],truncated:false};
    for(const key of ['gross','refundTotal','salesNet','feesNet','marketingNet','etsyNet'])group[key]+=totals[key]||0;
    group.supplierCost+=cost;group.profit+=totals.etsyNet-cost;group.uncosted+=uncosted;
    group.shops.push({name:shop.name,...totals,supplierCost:cost,profit:totals.etsyNet-cost,uncosted});
    group.truncated ||= Boolean(data.payments?.truncated||data.ledger?.truncated);
    groups.set(currency,group);
  }
  return [...groups.values()];
}
function ensureAllShopFinance(){
  if(!allShopsMode||allShopLoading||allShopFinanceLoading||paused||!['overview','analytics','finance'].includes(view))return;
  if(!allShopFinance.length&&!allShopFinanceError)void loadAllShopFinances(allShopFinancePeriod);
}
function allFinanceCards(){
  if(allShopFinanceLoading)return '<p class="note" role="status">Chargement des finances des boutiques…</p>';
  const groups=allShopTotals();
  return (allShopFinanceError?'<p class="note" role="alert">'+esc(allShopFinanceError)+'</p>':'')+
    (!groups.length?'<p class="note">'+(paused?'API en pause.':'Aucune donnée financière disponible.')+'</p>':'')+
    groups.map(group=>'<section class="card"><h2>Finances · '+esc(group.currency)+'</h2><div class="grid grid-3">'+
      kpi('Total des ventes',financeMoney(group.gross*100,group.currency),'text','finance')+
      kpi('Total ventes - frais Etsy',financeMoney(group.etsyNet*100,group.currency),'text','finance')+
      kpi('Marge nette estimée',group.uncosted?'Incomplète':financeMoney(group.profit*100,group.currency),'text','finance')+
      '</div>'+(group.truncated?'<p class="note">Etsy a plafonné une partie des données financières.</p>':'')+
      (view==='finance'?'<details class="finance-disclosure"><summary>Ventes, remboursements et frais</summary>'+
        table(['Poste','Montant'],[['Ventes',financeMoney(group.gross*100,group.currency)],['Remboursements',financeMoney(group.refundTotal*100,group.currency)],['Ventes après taxes et remboursements',financeMoney(group.salesNet*100,group.currency)],['Frais Etsy',financeMoney(group.feesNet*100,group.currency)],['Marketing',financeMoney(group.marketingNet*100,group.currency)],['Coûts fournisseurs',financeMoney(-group.supplierCost*100,group.currency)]])+
        '</details>'+allFinanceDetails(group)+allFinanceHistory(group)+'<details class="finance-disclosure"><summary>Répartition par boutique</summary>'+
        table(['Boutique','Ventes','Après frais Etsy','Coûts fournisseurs','Marge estimée'],group.shops.map(shop=>[esc(shop.name),financeMoney(shop.gross*100,group.currency),financeMoney(shop.etsyNet*100,group.currency),financeMoney(-shop.supplierCost*100,group.currency),shop.uncosted?'Incomplète':financeMoney(shop.profit*100,group.currency)]))+'</details>':'')+'</section>').join('');
}
function allShopBreakdown(){
  return table(['Boutique','Produits','Commandes','Vues cumulées','Unités vendues'],allShopData.map(item=>[
    esc(item.shop.name),item.products.length,item.orders.length,item.products.reduce((n,p)=>n+(p.vues||0),0),item.products.reduce((n,p)=>n+p.ventes,0)
  ]));
}
function allShopFilterControls(){
  return '<div class="orders-controls"><label>Rechercher <input class="input-mini" id="allShopSearch" type="search" value="'+esc(allSearch)+'" placeholder="Rechercher…"></label>'+
    '<label>Boutique <select class="input-mini" id="allShopFilter"><option value="all">Toutes</option>'+
    liveShops.map(shop=>'<option value="'+shop.id+'" '+(String(shop.id)===allShopFilter?'selected':'')+'>'+esc(shop.name)+'</option>').join('')+'</select></label></div>';
}
function allMatches(item,text){
  return (allShopFilter==='all'||String(item.shopId)===allShopFilter)&&String(text||'').toLocaleLowerCase('fr').includes(allSearch.trim().toLocaleLowerCase('fr'));
}
function allShopList(){
  if(view==='products')return '<div class="pr-grid">'+D.prod.filter(p=>allMatches(p,p.nom)).map(p=>
    '<article class="pr-card"><div class="pr-photo">'+(p.imageUrl?'<img src="'+esc(p.imageUrl)+'" alt="" loading="lazy">':'<span>Sans photo</span>')+'</div>'+
    '<div class="pr-body">'+badge(p.shopName,'neutral')+'<h3>'+esc(p.nom)+'</h3><p class="pr-price">'+money(p.v,p.shopCurrency)+'</p>'+
    '<p class="pr-stats">Vendus : '+p.ventes+' · Vues : '+(p.vues??'—')+'</p>'+
    '<button class="btn small" type="button" data-all-product="'+p.id+'">Consulter</button></div></article>'
  ).join('')+'</div>';
  if(view==='orders'){
    const orders=[...D.cmd].filter(o=>allMatches(o,[o.num,o.client,o.produit,o.statut].join(' '))).sort((a,b)=>new Date(b.purchaseDate)-new Date(a.purchaseDate));
    const page=orderPageSlice(orders);
    return orderPaginationHtml(orders.length)+table(['Commande','Boutique','Pays','Date','Client','Produit','Statut','Avancement','Montant'],page.map(o=>[
      '#'+esc(o.num),esc(o.shopName),esc(orderCountryName(orderCountryCode(o))),o.purchaseDate?new Date(o.purchaseDate).toLocaleDateString('fr-FR'):'—',esc(o.client),esc(o.produit),esc(o.statut),
      esc(o.isCompleted?'Terminée':o.progressStepName||({new:'Nouvelle',problems:'Problèmes',completed:'Terminée'})[o.progressBucket]||'—'),money(o.montant,o.shopCurrency)
    ]));
  }
  if(view==='suppliers')return table(['Boutique','Produit','Fournisseur','Prix','Port','Sélectionné'],
    D.four.filter(f=>!f.simulated&&allMatches(f,[f.produit,f.nom].join(' '))).map(f=>[esc(f.shopName),esc(f.produit),esc(f.nom),money(f.prix,f.shopCurrency),money(f.port,f.shopCurrency),f.selected?'Oui':'Non']));
  if(view==='alerts'){
    const issues=D.cmd.filter(o=>o.progressBucket==='problems'&&!o.isCompleted).map(o=>[esc(o.shopName),'Commande #'+esc(o.num),'Problème de commande']);
    for(const p of D.prod){
      const suppliers=D.four.filter(f=>!f.simulated&&f.productId===p.id&&!f.bloque?.includes('Oui')),chosen=suppliers.find(f=>f.selected),cheapest=[...suppliers].sort((a,b)=>cost(a)-cost(b))[0];
      if(chosen&&cheapest&&cost(cheapest)<cost(chosen)-0.005)issues.push([esc(p.shopName),esc(p.nom),'Fournisseur moins cher : '+esc(cheapest.nom)]);
    }
    return table(['Boutique','Élément','Alerte'],issues);
  }
  return '';
}
function renderAllShopsView(){
  const note='<p class="note">Toutes les boutiques · consultation uniquement. Sélectionne une boutique pour modifier ses données.</p>';
  if(allShopLoading)return note+'<div class="card" role="status">Chargement des boutiques…</div>';
  const warning=allShopLoadError?'<p class="note" role="alert">'+esc(allShopLoadError)+'</p>':'';
  if(view==='allProductDetail'){
    const p=allSelectedProduct;
    if(!p)return note;
    return note+'<section class="card"><button class="btn small" type="button" data-all-back>← Tous les produits</button><h2>'+esc(p.nom)+'</h2>'+
      badge(p.shopName,'neutral')+'<p>'+money(p.v,p.shopCurrency)+' · Stock : '+(p.quantity??'—')+' · Vues : '+(p.vues??'—')+'</p>'+
      (p.imageUrl?'<img class="thumb" src="'+esc(p.imageUrl)+'" alt="">':'')+
      '<p><button class="btn primary" type="button" data-all-shop="'+p.shopId+'">Sélectionner '+esc(p.shopName)+'</button></p></section>'+
      (allProductDetails?productDetailsPanel(p).replace(/<button[^>]*data-a="retryProductDetails"[^>]*>.*?<\/button>/s,''):'<p class="note">'+esc(allProductDetailsError||(!p.etsyListingId?'Aucune fiche Etsy associée.':'Chargement des détails…'))+'</p>');
  }
  if(['products','orders','suppliers'].includes(view))return note+warning+allShopFilterControls()+'<div id="allShopList">'+allShopList()+'</div>';
  if(view==='alerts')return note+warning+orderDeadlineAlertPanel(D.cmd)+sec('Alertes des boutiques')+allShopList();
  if(['overview','analytics','finance'].includes(view)){
    const controls=view==='finance'?'<div class="finance-controls"><label>Période <select id="allFinancePeriod" class="input-mini">'+
      [['30','30 derniers jours'],['90','90 derniers jours'],['365','12 derniers mois'],['ytd','Depuis le début de l’année']].map(([value,label])=>'<option value="'+value+'" '+(allShopFinancePeriod===value?'selected':'')+'>'+label+'</option>').join('')+
      '</select></label><button class="btn small" type="button" data-all-refresh '+(paused||allShopFinanceLoading?'disabled':'')+'>Actualiser</button></div>':'';
    return note+warning+(view==='overview'?'<div class="grid grid-3">'+kpi('Commandes enregistrées',D.cmd.length,'text','orders')+kpi('Produits suivis',D.prod.length,'text','products')+kpi('Boutiques',allShopData.length)+'</div>':'')+
      controls+allFinanceCards()+(view==='analytics'?orderInsightsAnalytics(D.cmd):'')+(view==='overview'?orderDeadlineAlertPanel(D.cmd):'')+sec('Répartition par boutique')+allShopBreakdown();
  }
  if(['vocabulary','admin','integrations','addproduct'].includes(view))return note+V[view][1]();
  return note+'<div class="card"><h2>Sélectionne une boutique</h2><p>Cette rubrique permet de modifier les réglages ou les données d’une boutique précise.</p>'+
    liveShops.map(shop=>'<button class="btn small" type="button" data-all-shop="'+shop.id+'">'+esc(shop.name)+'</button>').join(' ')+'</div>';
}
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-all-shop],[data-all-product],[data-all-back],[data-all-refresh]');
  if(!button||!allShopsMode)return;
  event.preventDefault();event.stopImmediatePropagation();
  if(button.hasAttribute('data-all-shop')){await switchActiveShop(Number(button.dataset.allShop));return}
  if(button.hasAttribute('data-all-back')){allSelectedProduct=null;allProductDetailsRequest++;view='products';draw();return}
  if(button.hasAttribute('data-all-refresh')){await loadAllShopFinances(allShopFinancePeriod);return}
  const p=D.prod.find(item=>item.id===Number(button.dataset.allProduct));if(!p)return;
  allSelectedProduct=p;allProductDetails=null;allProductDetailsError='';view='allProductDetail';const request=++allProductDetailsRequest;draw();
  if(!p.etsyListingId||paused){allProductDetailsError=paused?'API en pause.':'Aucune fiche Etsy associée.';draw();return}
  try{const data=await readAllShopJson('/api/shops/'+p.shopId+'/products/'+p.id+'/etsy-details');if(request!==allProductDetailsRequest||!allShopsMode)return;
    allProductDetails=data;productDetailsCacheId=p.id;productDetailsCache=data;
  }catch(error){if(request===allProductDetailsRequest)allProductDetailsError=error.message}
  if(allShopsMode&&view==='allProductDetail'&&request===allProductDetailsRequest)draw();
},true);
document.addEventListener('input',event=>{if(allShopsMode&&event.target.id==='allShopSearch'){allSearch=event.target.value;if(view==='orders')orderPage=1;const list=$('allShopList');if(list)list.innerHTML=allShopList()}});
document.addEventListener('change',event=>{
  if(!allShopsMode)return;
  if(event.target.id==='allShopFilter'){allShopFilter=event.target.value;if(view==='orders')orderPage=1;const list=$('allShopList');if(list)list.innerHTML=allShopList()}
  if(event.target.id==='allFinancePeriod'&&!allShopFinanceLoading){allShopFinancePeriod=event.target.value;void loadAllShopFinances(allShopFinancePeriod)}
});

function allFinanceDetails(group){
  const buckets=key=>{
    const totals=new Map();
    for(const shop of group.shops)for(const [label,amount] of shop[key]||[]){
      const value=totals.get(label)||{fees:0,credits:0};
      value.fees+=amount.fees;value.credits+=amount.credits;totals.set(label,value);
    }
    return table(['Poste','Frais','Crédits'],[...totals].map(([label,value])=>[
      esc(label),financeMoney(value.fees*100,group.currency),financeMoney(value.credits*100,group.currency)
    ]));
  };
  return '<details class="finance-disclosure"><summary>Détail des frais Etsy et crédits</summary>'+buckets('feeBuckets')+'</details>'+
    '<details class="finance-disclosure"><summary>Marketing et publicité</summary>'+buckets('marketingBuckets')+'</details>';
}
function allFinanceHistory(group){
  const entries=allShopFinance.filter(item=>(item.shop.currency||'EUR')===group.currency).flatMap(({shop,data})=>
    (data.ledger?.results||[]).filter(entry=>entry.currency===group.currency).map(entry=>({shop,entry})));
  return '<details class="finance-disclosure"><summary>Historique des mouvements ('+entries.length+')</summary>'+
    table(['Boutique','Date','Type','Montant'],entries.map(({shop,entry})=>[
      esc(shop.name),financeDate(entry.create_date??entry.created_timestamp),esc(financeLabel(entry.description||entry.ledger_type)),financeMoney(entry.amount,entry.currency)
    ]))+'</details>';
}
