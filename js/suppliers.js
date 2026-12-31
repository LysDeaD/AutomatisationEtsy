// Page Fournisseurs : une carte par produit, ses fournisseurs classés du moins cher au plus cher.
let supplierFilter='all',supplierPreset='';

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
  return `<details class="sp-markets"><summary>Prix et livraison de la page importée</summary><ul>${f.marketData.map(m=>`<li><span>${esc(m.country)}</span><span>${m.price==null?'—':`${Number(m.price).toFixed(2)} ${esc(m.currency||'€')}`}${m.deliveryDays?`, ${esc(m.deliveryDays)} j`:''}</span></li>`).join('')}</ul></details>`;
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
    ${supplierMarkets(f)}${supplierImportedDetails(f)}</li>`;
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
  return `<div class="sp-page"><p class="sp-lead">Pour chaque produit, choisis chez qui l’acheter. « Tu gagnes » est le prix de vente moins l’achat, le port et les frais estimés.</p>
    <div class="sp-filters">${tab('all',`Tous les produits (${D.prod.length})`)}${tab('todo',`À régler (${todo.length})`)}</div>
    ${legacySupplierNotice()}${shown.map(supplierProduct).join('')||`<div class="card note">${D.prod.length?'Rien à régler pour le moment.':'Ajoute d’abord un produit pour pouvoir lui associer un fournisseur.'}</div>`}</div>`;
}];

function legacySupplierNotice(){
  const old=D.four.filter(f=>f.simulated);
  if(!old.length)return '';
  return '<details class="card"><summary>Anciennes données de simulation ('+old.length+')</summary><p>Ces fiches sont exclues des calculs et des alertes. Ajoute les fournisseurs réels avant de supprimer les anciennes fiches.</p><ul>'+old.map(f=>'<li>'+esc(f.produit)+' · '+esc(f.nom)+' '+B('Supprimer','del','four:'+D.four.indexOf(f),'danger')+'</li>').join('')+'</ul></details>';
}

function supplierFields(o){
  const product=o.produit||supplierPreset,field=(label,name,value,attrs)=>`<label>${label}<input class="input-mini" name="${name}" value="${esc(value)}" ${attrs}></label>`;
  return `<h3 class="sp-dialog-title">${o.nom?'Modifier le fournisseur':'Ajouter un fournisseur'}</h3>
    <label>Pour quel produit ?<select class="input-mini" name="produit">${names().map(n=>`<option ${n===product?'selected':''}>${esc(n)}</option>`).join('')}</select></label>
    ${field('Lien AliExpress','url',o.url,'type="url" placeholder="https://…"')}
    <p><button class="btn small" type="button" data-a="lookupAli" ${paused?'disabled':''}>${paused?'API en pause':'Remplir à partir du lien'}</button></p><div id="aliLookupStatus" class="note" role="status"></div>
    ${field('Nom du fournisseur','nom',o.nom,'required')}
    <div class="sp-pair">${field('Prix de l’article (€)','prix',o.prix,'type="number" min="0" step="0.01" required')}${field('Frais de port (€)','port',o.port??'','type="number" min="0" step="0.01" required')}</div>
    ${field('Délai de livraison en jours (facultatif)','jours',o.jours,'type="number" min="0" max="365" step="1"')}
    ${field('Lien d’une image (facultatif)','img',o.img,'type="url"')}
    <label>Bloquer ce fournisseur ?<select class="input-mini" name="bloque"><option ${o.bloque==='Oui'?'':'selected'}>Non</option><option ${o.bloque==='Oui'?'selected':''}>Oui</option></select></label>`;
}

// Phase de capture : le produit est mémorisé avant que app.js ouvre la fenêtre.
document.addEventListener('click',event=>{
  const add=event.target.closest('[data-id="four:-1"]');
  if(add)supplierPreset=add.dataset.product||'';
  const filter=event.target.closest('[data-sf]');
  if(filter){supplierFilter=filter.dataset.sf;draw()}
},true);
