// Page Fournisseurs : une carte par produit, ses fournisseurs classés du moins cher au plus cher.
let supplierFilter='all',supplierPreset='';
const supplierDestinationData=new Map(),supplierDestinationJobs=new Map();
const destinationNames=new Intl.DisplayNames(['fr'],{type:'region'});
const destinationName=code=>{try{return destinationNames.of(code)||code}catch{return code}};

async function loadSupplierDestinations(shopId,refresh=false,force=false){
  if(!shopId)return;
  const key=String(shopId);
  if(supplierDestinationJobs.has(key))return supplierDestinationJobs.get(key);
  const job=(async()=>{
    const read=async()=>{
      const response=await fetch('/api/shops/'+shopId+'/supplier-destinations'),data=await response.json();
      if(!response.ok)throw Error(data.error||'Destinations indisponibles.');
      supplierDestinationData.set(key,data);
    };
    try{
      await read();
      if(refresh&&!paused){
        const response=await fetch('/api/shops/'+shopId+'/supplier-destinations/refresh',{method:'POST',
          headers:{'Content-Type':'application/json'},body:JSON.stringify({force})});
        const result=await response.json();
        if(!response.ok)throw Error(result.error||'Actualisation AliExpress impossible.');
        await read();
        if(Number(activeShopId)===Number(shopId))await loadLiveOrders();
      }
    }catch(error){
      supplierDestinationData.set(key,{...supplierDestinationData.get(key),error:error.message});
    }
    if(Number(activeShopId)===Number(shopId)&&!$('dlg')?.open&&['suppliers','finance','analytics','overview','alerts'].includes(view))draw();
  })().finally(()=>supplierDestinationJobs.delete(key));
  supplierDestinationJobs.set(key,job);
  return job;
}

function supplierDestinationRows(f,shopId=activeShopId){
  const data=supplierDestinationData.get(String(shopId));
  if(!data)return [];
  const grouped=new Map();
  for(const d of data.demand||[]){
    if(Number(d.product_id)!==Number(f.productId))continue;
    const row=grouped.get(d.country)||{country:d.country,orders:Number(d.country_orders)||0,quantities:[]};
    const quote=(data.quotes||[]).find(q=>Number(q.supplier_id)===Number(f.id)&&q.country===d.country&&Number(q.quantity)===Number(d.quantity));
    row.quantities.push({quantity:Number(d.quantity),quote});grouped.set(d.country,row);
  }
  return [...grouped.values()].sort((a,b)=>b.orders-a.orders||a.country.localeCompare(b.country));
}
function supplierDestinationAlerts(){
  return D.four.flatMap(f=>{
    const chosen=f.selected||!f.hasSelected&&(!f.bloque||f.bloque==='Non')&&D.four.filter(s=>s.productId===f.productId&&s.bloque!=='Oui').length===1;
    if(!chosen||f.bloque==='Oui')return [];
    return supplierDestinationRows(f,f.shopId||activeShopId).filter(r=>r.quantities.some(q=>!q.quote||q.quote.status!=='available'))
      .map(r=>({product:f.produit,supplier:f.nom,country:r.country,
        status:r.quantities.some(q=>q.quote?.status==='unavailable')?'unavailable':'unknown',
        quantities:r.quantities.filter(q=>!q.quote||q.quote.status!=='available').map(q=>q.quantity)}));
  });
}
function supplierDestinationsPanel(f){
  const rows=supplierDestinationRows(f),state=supplierDestinationData.get(String(activeShopId));
  if(!rows.length)return '<p class="note">'+esc(state?.error||'Aucune destination de commande connue pour ce produit. Synchronise les commandes Etsy pour afficher les pays.')+'</p>';
  return (state?.error?'<p class="note" role="alert">'+esc(state.error)+'</p>':'')+'<details class="sp-markets" open><summary>Livraison par pays · commandes Etsy</summary><ul>'+rows.map(r=>{
    const labels=r.quantities.map(({quantity,quote:q})=>{
      const status=q?.status==='available'?'Disponible · '+eur(q.item_price)+' / unité + '+eur(q.shipping_total)+' de port':q?.status==='unavailable'?'Non desservi':q?.status==='unknown'?'Prix ou port à vérifier':'Tarif non récupéré';
      return quantity+' unité(s) · '+status;
    }).join(' | ');
    return '<li><span><b>'+esc(destinationName(r.country))+'</b> · '+r.orders+' commande(s)</span><span>'+esc(labels)+'</span></li>';
  }).join('')+'</ul></details>';
}

const supplierChosen=(p,f)=>activeShopId?Boolean(f.selected):p.f===f.nom;

function supplierState(p){
  const list=fours(p),chosen=list.find(f=>supplierChosen(p,f)),cheapest=best(p);
  if(!list.length)return{todo:true,tone:'warn',label:'Aucun fournisseur'};
  if(!chosen)return{todo:true,tone:'warn',label:'Fournisseur à choisir'};
  if(chosen.bloque==='Oui')return{todo:true,tone:'bad',label:'Fournisseur bloqué',chosen};
  if(marge(p.v,cost(chosen)).pc<seuil())return{todo:true,tone:'bad',label:'Marge trop faible',chosen};
  if(cheapest&&cost(chosen)-cost(cheapest)>0.005)return{todo:true,tone:'warn',label:`${eur(cost(chosen)-cost(cheapest))} moins cher ailleurs`,chosen};
  return{todo:false,tone:'ok',label:'Tout est bon',chosen};
}

function supplierMarkets(f){
  if(!f.marketData?.length)return'';
  const quote=f.marketData.find(m=>m.shippingQuote)?.shippingQuote;
  const shipping=quote?.selected?'<p>Port pour 1 unité · '+esc(quote.origin)+' → '+esc(quote.country)+' · '+esc(quote.selected.service)+' · '+esc(quote.selected.amount)+' '+esc(quote.selected.currency)+'</p>':'';
  return `<details class="sp-markets"><summary>Prix et livraison importés</summary>${shipping}<ul>${f.marketData.map(m=>`<li><span>${esc(m.country)}</span><span>${m.price==null?'—':`${Number(m.price).toFixed(2)} ${esc(m.currency||'€')}`}${m.deliveryDays?`, ${esc(m.deliveryDays)} j`:''}</span></li>`).join('')}</ul></details>`;
}

function supplierImportedDetails(f){
  const d=f.marketData?.find(m=>m.productDetails)?.productDetails;if(!d)return "";
  const variants=(d.variants||[]).map(v=>"<li>"+esc(v.id)+" · "+(v.price==null?"Prix inconnu":esc(v.price)+" "+esc(d.currency||""))+" · Stock "+esc(v.stock??"inconnu")+"</li>").join("");
  const attributes=(d.attributes||[]).map(a=>"<li>"+esc(a.name)+" · "+(a.values||[{name:a.value}]).map(v=>esc(v.name)).join(", ")+"</li>").join("");
  return '<details class="sp-markets"><summary>Fiche AliExpress importée</summary><p>'+esc(d.title)+'</p><h4>Caractéristiques</h4>'+(attributes?'<ul>'+attributes+'</ul>':'<p>Non disponibles</p>')+'<h4>Variantes</h4>'+(variants?'<ul>'+variants+'</ul>':'<p>Non disponibles</p>')+'</details>';
}

function supplierRow(p,f){
  const i=D.four.indexOf(f),gain=marge(p.v,cost(f)),chosen=supplierChosen(p,f),blocked=f.bloque==='Oui';
  const link=/^https:/.test(f.url)?f.url:'https://www.aliexpress.com/wholesale?SearchText='+encodeURIComponent(p.nom+' '+f.nom);
  return `<li class="sp-row${chosen?' sp-chosen':''}${blocked?' sp-blocked':''}">
    <div class="sp-name">${thumb(f.nom,f.img)}<div><b>${esc(f.nom)}</b><div>${chosen?badge('Utilisé'):''} ${blocked?badge('Bloqué','bad'):''}</div></div></div>
    <dl class="sp-figures">
      <div><dt>Tu paies</dt><dd>${eur(cost(f))}</dd><small>${eur(f.prix)} + ${eur(f.port)} de port</small></div>
      <div><dt>Tu gagnes</dt><dd class="${gain.pc<seuil()?'sp-bad':'sp-good'}">${eur(gain.n)}</dd><small>${gain.pc.toFixed(1)} % du prix de vente</small></div>
      <div><dt>Livraison</dt><dd>${f.jours==null?'—':esc(f.jours)+' j'}</dd><small>${f.lit?esc(f.lit)+' % de litiges':'Aucun litige enregistré'}</small></div>
    </dl>
    <div class="sp-actions">${!chosen&&!blocked?B('Utiliser ce fournisseur','use',f.id,'primary'):''}${external(link,'Voir sur AliExpress')}${B('Modifier','edit','four:'+i)}${B('Supprimer','del','four:'+i,'danger')}</div>
    ${supplierDestinationsPanel(f)}${supplierMarkets(f)}${supplierImportedDetails(f)}</li>`;
}

function supplierProduct(p){
  const state=supplierState(p),list=[...fours(p)].sort((a,b)=>cost(a)-cost(b));
  return `<details class="sp-product"${state.todo?' open':''}>
    <summary>${thumb(p.nom,p.imageUrl)}<span class="sp-title"><b>${esc(p.nom)}</b><small>Vendu ${eur(p.v)}${state.chosen?` · acheté chez ${esc(state.chosen.nom)}`:''}</small></span>${badge(state.label,state.tone)}</summary>
    ${list.length?`<ul class="sp-list">${list.map(f=>supplierRow(p,f)).join('')}</ul>`:'<p class="note">Ajoute un fournisseur pour connaître ton coût et ton gain par vente.</p>'}
    <button class="btn small" type="button" data-a="edit" data-id="four:-1" data-product="${esc(p.nom)}">+ Ajouter un fournisseur</button></details>`;
}

V.suppliers=['Fournisseurs',()=>{
  const todo=D.prod.filter(p=>supplierState(p).todo),shown=supplierFilter==='todo'?todo:D.prod;
  const tab=(key,label)=>`<button type="button" class="btn small${supplierFilter===key?' primary':''}" data-sf="${key}" aria-pressed="${supplierFilter===key}">${label}</button>`;
  return `<div class="sp-page"><p class="sp-lead">Pour chaque produit, choisis chez qui l’acheter. Les destinations sont classées selon les commandes Etsy du produit. Les montants par pays sont des estimations AliExpress.</p>
    <div class="card"><h3>Connexion du compte AliExpress</h3><p id="aliSettingsState" class="note">Vérification de la connexion…</p><p class="note">Les identifiants de l’application sont configurés sur Render. Autorise ici ton compte AliExpress personnel pour récupérer automatiquement les prix et les frais de livraison par pays.</p><p><button class="btn primary" data-a="connectAliExpress" id="aliConnectButton" disabled>Autoriser mon compte AliExpress</button> <button class="btn" data-a="deleteAliSettings">Déconnecter mon compte</button></p></div>
    ${activeShopId?`<p><button class="btn small" type="button" data-sd-refresh ${paused?'disabled':''}>Actualiser les livraisons</button></p>`:''}
    <div class="sp-filters">${tab('all',`Tous les produits (${D.prod.length})`)}${tab('todo',`À régler (${todo.length})`)}</div>
    ${shown.map(supplierProduct).join('')||`<div class="card note">${D.prod.length?'Rien à régler pour le moment.':'Ajoute d’abord un produit pour pouvoir lui associer un fournisseur.'}</div>`}</div>`;
}];

function supplierFields(o){
  const product=o.produit||supplierPreset,field=(label,name,value,attrs)=>`<label>${label}<input class="input-mini" name="${name}" value="${esc(value)}" ${attrs}></label>`;
  return `<h3 class="sp-dialog-title">${o.nom?'Modifier le fournisseur':'Ajouter un fournisseur'}</h3>
    <label>Pour quel produit ?<select class="input-mini" name="produit">${names().map(n=>`<option ${n===product?'selected':''}>${esc(n)}</option>`).join('')}</select></label>
    ${field('Lien AliExpress','url',o.url,'type="url" placeholder="https://…"')}
    <label>Pays de départ (code ISO, à vérifier)<input class="input-mini" name="aliOrigin" maxlength="2" pattern="[A-Za-z]{2}" value="${esc(o.marketData?.find(m=>m.shippingQuote)?.shippingQuote.origin||'CN')}"></label>
    <p><button class="btn small" type="button" data-a="lookupAli" ${paused?'disabled':''}>${paused?'API en pause':'Remplir à partir du lien'}</button></p><div id="aliLookupStatus" class="note" role="status"></div><div id="aliFreightOptions" class="note" role="status"></div>
    ${field('Nom du fournisseur','nom',o.nom,'required')}
    <div class="sp-pair">${field('Prix de l’article (€)','prix',o.prix,'type="number" min="0" step="0.01" required')}${field('Frais de port (€)','port',o.port??'','type="number" min="0" step="0.01" required')}</div>
    ${field('Délai de livraison en jours (facultatif)','jours',o.jours,'type="number" min="0" max="365" step="1"')}
    ${field('Lien d’une image (facultatif)','img',o.img,'type="url"')}
    <label>Bloquer ce fournisseur ?<select class="input-mini" name="bloque"><option ${o.bloque==='Oui'?'':'selected'}>Non</option><option ${o.bloque==='Oui'?'selected':''}>Oui</option></select></label>`;
}

// Phase de capture : le produit est mémorisé avant que app.js ouvre la fenêtre.
document.addEventListener('click',event=>{
  const refresh=event.target.closest('[data-sd-refresh]');
  if(refresh){refresh.disabled=true;refresh.textContent='Calcul des livraisons…';
    void loadSupplierDestinations(activeShopId,true,true).then(()=>{if(view==='suppliers')draw()});}
  const add=event.target.closest('[data-id="four:-1"]');
  if(add)supplierPreset=add.dataset.product||'';
  const filter=event.target.closest('[data-sf]');
  if(filter){supplierFilter=filter.dataset.sf;draw()}
},true);

let aliFreightRevision=0;
function applyAliFreightQuote(quote){
  const box=$('aliFreightOptions'),port=$('fields')?.querySelector('[name="port"]');
  if(!box||!port)return;
  box.replaceChildren();port.value='';
  if(!quote){box.textContent='Port indisponible.';return}
  const saveQuote=selected=>{
    quote.selected=selected;
    port.value=selected?.currency?.toUpperCase()==='EUR'?Number(selected.amount).toFixed(2):'';
    if(edit?.marketData?.length)edit.marketData=edit.marketData.map((m,i)=>i===0?{...m,shippingQuote:quote}:m);
  };
  if(!quote.offers?.length){
    saveQuote(null);box.textContent=quote.error||'Aucun tarif de livraison renvoyé pour ces pays.';return;
  }
  const euro=quote.offers.filter(o=>o.currency?.toUpperCase()==='EUR');
  const label=document.createElement('label');
  label.textContent='Livraison · '+quote.origin+' → '+quote.country+' · 1 unité';
  if(!euro.length){
    saveQuote(null);
    const offer=quote.offers[0];
    box.textContent=label.textContent+' : '+offer.amount+' '+offer.currency+'. Montant en euros à renseigner manuellement.';
    return;
  }
  const select=document.createElement('select');select.className='input-mini';
  euro.forEach((offer,i)=>select.add(new Option(offer.service+' · '+Number(offer.amount).toFixed(2)+' EUR'+(offer.estimatedDelivery?' · '+offer.estimatedDelivery:''),String(i))));
  const initial=euro.findIndex(o=>o.service===quote.selected?.service&&String(o.amount)===String(quote.selected?.amount));
  select.value=String(initial<0?0:initial);
  saveQuote(euro[Number(select.value)]);
  select.addEventListener('change',()=>saveQuote(euro[Number(select.value)]));
  label.append(select);box.append(label);
}
async function refreshAliFreightQuote(){
  const current=edit,product=current?.importedProduct,box=$('aliFreightOptions');
  if(!product||!box||!activeShopId)return;
  const fields=$('fields'),origin=fields.querySelector('[name="aliOrigin"]')?.value.trim().toUpperCase();
  const url=fields.querySelector('[name="url"]')?.value.trim();
  const revision=++aliFreightRevision,variant=current.selectedAliVariant;
  fields.querySelector('[name="port"]').value='';
  if(current.marketData?.length)current.marketData=current.marketData.map((m,i)=>i===0?{...m,shippingQuote:null}:m);
  if(!/^[A-Z]{2}$/.test(origin)){box.textContent='Indique un pays de départ avec deux lettres.';return}
  box.textContent='Calcul du port auprès d’AliExpress…';
  try{
    const response=await fetch('/api/shops/'+activeShopId+'/suppliers/freight',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({url,country:product.country,origin,
        price:variant?.price??product.price,currency:variant?.currency||product.currency})});
    const quote=await response.json();
    if(current!==edit||revision!==aliFreightRevision||!$('dlg')?.open)return;
    if(!response.ok)throw Error(quote.error||'Calcul du port impossible.');
    applyAliFreightQuote(quote);
  }catch(error){
    if(current===edit&&revision===aliFreightRevision&&$('aliFreightOptions'))$('aliFreightOptions').textContent=error.message+' Renseigne le port manuellement si nécessaire.';
  }
}
document.addEventListener('change',event=>{
  if(event.target.name==='aliOrigin'&&$('aliFreightOptions')&&edit?.importedProduct)refreshAliFreightQuote();
});

document.addEventListener('input',event=>{
  if(event.target.name!=='url'||!$('aliFreightOptions')||!edit?.importedProduct)return;
  ++aliFreightRevision;
  edit.importedProduct=null;edit.selectedAliVariant=null;edit.marketData=[];
  $('aliFreightOptions').replaceChildren();
  $('fields').querySelector('[name="port"]').value='';
});
