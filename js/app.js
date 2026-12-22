const $=i=>document.getElementById(i),eur=n=>(+n).toFixed(2).replace('.',',')+' €';
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const ST=['Reçue','Payée fournisseur','Expédiée','Livrée'],SUIVI=['Ouvert','Remboursement en attente','Remboursé'];
const TY=['Passer la commande fournisseur','Choisir le fournisseur le moins cher','Alerter si marge sous (%)','Réponse automatique (mot-clé)','Digest quotidien (heure)'];
const fees={'Transaction (%)':6.5,'Paiement (%)':4,'Paiement fixe (€)':.3,'Réglementaire (%)':.47,'Annonce (€)':.18};
const D={prod:[],four:[],cmd:[],lit:[],rules:[],tpl:[],msg:[],avis:[],conc:[]};
const oui=['Oui','Non'],names=()=>D.prod.map(p=>p.nom);
const SC={
prod:[['nom','Nom'],['v','Prix de vente','number'],['ventes','Ventes','number'],['dem','Demande /100','number'],['conc','Concurrence /100','number']],
four:[['produit','Produit',names],['nom','Fournisseur'],['prix','Prix','number'],['port','Port','number'],['jours','Délai (jours)','number'],['bloque','Liste noire',oui],['url','Lien AliExpress'],['img','Lien de l’image']],
cmd:[['num','Numéro','number'],['produit','Produit',names],['client','Client'],['statut','Statut',ST]],
lit:[['num','Commande','number'],['motif','Motif'],['suivi','Suivi',SUIVI]],
rules:[['nom','Nom'],['type','Action',TY],['valeur','Seuil, mot-clé ou heure'],['message','Message','area'],['actif','Active',oui]],
tpl:[['nom','Nom'],['texte','Texte','area']],
avis:[['note','Note /5','number'],['produit','Produit',names],['four','Fournisseur']],
conc:[['mot','Mot-clé'],['avant','Ancien prix','number'],['prix','Prix actuel','number']]};
const J=[],C=[];
const now=()=>new Date().toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'}),log=(a,q='Vous')=>J.unshift([now(),q,a]);
let view='overview',paused=false,pie='Profit',edit,chan={Discord:true,Telegram:false,Email:true},hooks={};
const cost=f=>+f.prix+ +f.port,fours=p=>D.four.filter(f=>f.produit==p.nom),actif=p=>fours(p).find(f=>f.nom==p.f)||fours(p)[0];
const best=p=>fours(p).filter(f=>f.bloque=='Non').sort((a,b)=>cost(a)-cost(b))[0];
const marge=(v,c)=>{const x=Object.values(fees),n=v-c-v*(x[0]+x[1]+x[3])/100-x[2]-x[4];return{n,pc:v?n/v*100:0}};
const mg=p=>{const f=actif(p);return f?marge(p.v,cost(f)):{n:0,pc:0}};
const rule=i=>D.rules.find(r=>r.type==TY[i]&&r.actif=='Oui'),seuil=()=>+(rule(3)?.valeur??10);
const late=()=>D.cmd.filter(o=>o.statut=='Reçue'),low=()=>D.prod.filter(p=>mg(p).pc<seuil());
const badge=(t,c='ok')=>`<span class="badge ${c}">${esc(t)}</span>`;
const B=(t,a,id='',c='')=>`<button class="btn small ${c}" data-a="${a}" data-id="${id}" hx-post="/api/${a}/${id}" hx-swap="none">${t}</button>`;
const acts=(k,i)=>B('Modifier','edit',k+':'+i)+' '+B('Supprimer','del',k+':'+i,'danger');
const columnHelp={
'Fournisseur':'Vendeur auprès duquel le produit est acheté.','Total':'Coût complet estimé pour une unité, port inclus.','Coût total':'Prix fournisseur additionné aux frais de livraison.','Écart':'Différence de coût avec le fournisseur le moins cher.','Écart au moins cher':'Surcoût ou économie par rapport au fournisseur le moins cher.','Marge':'Part du prix de vente restant après les coûts et frais simulés.','Historique':'Évolution des prix relevés au fil du temps.','Historique chiffré':'Première et dernière valeurs enregistrées, avec variation en pourcentage.','Délai':'Nombre de jours estimé entre commande et livraison.','Litiges':'Part des commandes ayant fait l’objet d’un désaccord ou problème.','Statut':'Indique si le fournisseur est actif, bloqué ou sélectionné.','Accès':'Ouvre la fiche fournisseur ou la plateforme externe correspondante.','Actions':'Opérations disponibles sur cet élément.','Score opportunité':'Indice interne combinant demande, concurrence et marge ; ce n’est pas une statistique de plateforme.','Taux de conversion':'Pourcentage de visites qui aboutissent à une commande.','Ventes':'Nombre de commandes ou ventes enregistrées dans la démonstration.','Prix':'Prix de vente affiché pour le produit.','État':'Niveau de priorité ou état de traitement.','Problème':'Anomalie détectée qui nécessite une vérification.','Action':'Raccourci vers le module ou le service permettant de traiter le point.','Commande':'Identifiant de la commande concernée.','Produit':'Article associé à la ligne.','Client':'Acheteur associé à la commande.','Statut':'État actuel du traitement.','Mot-clé':'Expression recherchée pour comparer les fiches et leur référencement.','Signal':'Évolution détectée entre les deux prix observés.','Valeur':'Montant ou quantité de l’indicateur affiché.','Part':'Proportion de l’élément dans le total représenté.'};
const table=(h,rows)=>`<div class="table-wrap"><table><thead><tr>${h.map(x=>{const key=String(x).replace(/<[^>]*>/g,'');const d=columnHelp[key]||glossary?.[key]||'Survolez les valeurs pour comprendre cet indicateur ; les données sont simulées dans cette maquette.';return `<th title="${esc(d)}">${x}</th>`}).join('')}</tr></thead><tbody>${rows.map(r=>`<tr class="${r.c||''}">${r.map((x,i)=>{const key=String(h[i]||'').replace(/<[^>]*>/g,'');const d=columnHelp[key]||'';return `<td${d?` title="${esc(d)}"`:''}>${x}</td>`}).join('')}</tr>`).join('')||`<tr><td colspan="${h.length}">Rien à afficher.</td></tr>`}</tbody></table></div>`;
const row=(c,a)=>Object.assign(a,{c});
const sec=(t,k,extra='')=>`<div class="section-row" style="margin-top:22px"><h2>${t}</h2><span>${extra} ${k?B('Ajouter','edit',k+':-1','primary'):''}</span></div>`;
const kpi=(l,v,c='',dest='')=>`<div class="card kpi" ${dest?`data-v="${dest}" role="link" tabindex="0" title="Ouvrir ${dest=='orders'?'les commandes':'la comptabilité'}"`:''}><div class="label">${l}</div><div class="value" style="color:var(--${c||'text'})">${v}</div><div class="note">${dest?'Cliquer pour consulter →':'Indicateur de démonstration'}</div></div>`;
const thumb=(n,src)=>src?`<img class="thumb" src="${esc(src)}" alt="">`:`<span class="thumb">${esc(n.slice(0,2))}</span>`;
const spark=a=>{const lo=Math.min(...a),d=Math.max(...a)-lo||1;return`<svg width="80" height="28" viewBox="0 0 80 28"><polyline fill="none" stroke-width="2" stroke="var(--${a.at(-1)>a[0]?'bad':'ok'})" points="${a.map((v,i)=>i*80/(a.length-1||1)+','+(25-(v-lo)/d*22)).join(' ')}"/></svg>`};
const sw=(k,v)=>`<label class="toggle"><input type="checkbox" data-k="${k}" ${v?'checked':''} hx-post="/api/toggle/${k}" hx-swap="none"><span class="track"></span></label>`;
let problems=()=>table(['État','Problème','Action'],[...late().map(o=>row('warn',[badge('À traiter','warn'),`Commande #${o.num} non passée chez le fournisseur`,B('Passer la commande','next',o.num,'primary')])),...low().map(p=>row('warn',[badge('À surveiller','warn'),`${esc(p.nom)} : marge de ${mg(p).pc.toFixed(1)} %`,B('Voir les fournisseurs','go','suppliers')]))]);
function chart(){const src={Profit:D.prod.map(p=>[p.nom,Math.max(0,mg(p).n*p.ventes),'€']),Ventes:D.prod.map(p=>[p.nom,+p.ventes,'']),'Litiges':D.four.map(f=>[f.nom,+f.lit,'%']),'Dépenses':D.prod.map(p=>[p.nom,actif(p)?cost(actif(p))*p.ventes:0,'€'])}[pie];
const col=['#2563eb','#f59e0b','#10b981','#e11d48','#8b5cf6','#06b6d4','#f97316','#84cc16'],tot=src.reduce((a,x)=>a+x[1],0)||1;let s=0;
const g=src.map((x,i)=>`${col[i%8]} ${s/tot*100}% ${(s+=x[1])/tot*100}%`).join();
return`<div class="card"><div class="pie" role="img" aria-label="Répartition : ${pie}" style="background:conic-gradient(${g})"></div></div>`+table(['Élément','Valeur','Part'],src.map((x,i)=>[`<i style="background:${col[i%8]}"></i>${esc(x[0])}`,x[2]=='€'?eur(x[1]):x[1]+' '+x[2],(x[1]/tot*100).toFixed(1)+' %']))}
const V={
overview:["Vue d'ensemble",()=>`<div class="grid grid-4">${kpi('Ventes du mois',D.prod.reduce((a,p)=>a+ +p.ventes,0))}${kpi('Commandes à passer',late().length,late().length?'bad':'ok')}${kpi('Marges faibles',low().length,low().length?'warn':'ok')}${kpi('Automatisations actives',D.rules.filter(r=>r.actif=='Oui').length,'ok')}</div>`+sec('Problèmes à traiter')+problems()],
orders:['Commandes',()=>sec('Commandes','cmd')+table(['Commande','Produit','Client','Statut','Marge','Actions'],D.cmd.map((o,i)=>{const p=D.prod.find(p=>p.nom==o.produit),s=ST.indexOf(o.statut),c=['bad','warn','warn','ok'][s];return row(c,['#'+o.num,esc(o.produit),esc(o.client),badge(s?o.statut:'Reçue, à passer',c),p?mg(p).pc.toFixed(1)+' %':'',(s<3?B('Étape suivante','next',o.num,'primary')+' ':'')+acts('cmd',i)])}))],
suppliers:['Fournisseurs',()=>sec('Comparatif des fournisseurs','four')+D.prod.map(p=>{const b=best(p);return`<h3 class="t">${esc(p.nom)}, vendu ${eur(p.v)}</h3>`+table(['Fournisseur','Total','Écart','Marge','Évolution','Délai','Statut','Actions'],fours(p).sort((a,c)=>cost(a)-cost(c)).map(f=>{const i=D.four.indexOf(f),x=f.bloque=='Oui',m=marge(p.v,cost(f));return row(x?'bad':f===b?'ok':'',[thumb(f.nom,f.img)+esc(f.nom),eur(cost(f)),b&&f!==b?(cost(f)>cost(b)?'+':'')+eur(cost(f)-cost(b)):'Référence',badge(m.pc.toFixed(1)+' %',m.pc<seuil()?'bad':'ok'),spark(f.hist),`<span title="Délai de livraison estimé par le fournisseur.">${f.jours??'—'} j</span>`,`<span title="Pourcentage de commandes associées à un litige.">${badge(String(f.lit),f.lit>5?'bad':'ok')}</span>`,x?badge('Bloqué','bad'):p.f==f.nom?badge('Actif'):B('Utiliser','use',f.id),`<a class="btn small" target="_blank" rel="noopener" href="${esc(/^https:/.test(f.url)?f.url:'https://fr.aliexpress.com/w/wholesale-'+encodeURIComponent(p.nom.replace(/ /g,'-'))+'.html')}">AliExpress</a> ${acts('four',i)}`])}))}).join('')],
finance:['Comptabilité',()=>`<div class="grid grid-4">${kpi('Avancé aux fournisseurs',eur(D.four.reduce((sum,f)=>sum+cost(f),0)))}${kpi('Reversé par Etsy',eur(D.cmd.reduce((sum,o)=>sum+(Number(o.montant)||0),0)))}${kpi('Écart de trésorerie',eur(D.cmd.reduce((sum,o)=>sum+(Number(o.montant)||0),0)-D.four.reduce((sum,f)=>sum+cost(f),0)),'bad')}</div>`+sec('Marge par produit',0,B('Exporter CSV','csv'))+table(['Produit','Vente','Coût','Marge nette','Taux'],D.prod.map(p=>{const m=mg(p),c=m.pc<seuil()?'bad':'ok';return row(c,[esc(p.nom),eur(p.v),eur(actif(p)?cost(actif(p)):0),eur(m.n),badge(m.pc.toFixed(1)+' %',c)])}))+sec('Simulateur et frais')+table(['Prix de vente','Coût avec port','Résultat'],[['<input class="input-mini" id="sv" type="number" value="">','<input class="input-mini" id="sc" type="number" value="">','<span id="res"></span>']])+'<br>'+table(['Frais','Valeur'],Object.entries(fees).map(([k,v])=>[k,`<input class="input-mini" type="number" step=".01" data-fee="${k}" value="${v}">`]))],
products:['Produits & concurrence',()=>sec('Produits','prod')+table(['Produit','Score','Ventes','Actions'],D.prod.map((p,i)=>{const s=Math.round(p.dem*.4+(100-p.conc)*.3+Math.max(0,Math.min(100,mg(p).pc*2))*.3),c=s>55?'ok':'warn';return row(c,[thumb(p.nom)+esc(p.nom),badge(s+' / 100',c),p.ventes,acts('prod',i)])}))+sec('Prix concurrents Etsy','conc')+table(['Mot-clé','Avant','Actuel','Signal','Actions'],D.conc.map((c,i)=>{const d=+c.prix<+c.avant;return row(d?'bad':'ok',[esc(c.mot),eur(c.avant),eur(c.prix),badge(d?'En baisse':'Stable',d?'bad':'ok'),acts('conc',i)])}))+sec('Tendance de recherche')+table(['Mot-clé','Juillet à décembre (fictif, eRank à brancher)','Volume'],[['lampe lune',spark([3900,2400,1600,1000,1100,900].reverse()),'3 900']])],
analytics:['Analytics',()=>sec('Répartition',0,['Profit','Ventes','Dépenses','Litiges'].map(x=>B(x,'pie',x,x==pie?'primary':'')).join(' '))+chart()],
sav:['SAV & avis',()=>sec('Messages clients')+table(['Client','Message','Réponse automatique'],D.msg.map(m=>row(m.rep?'ok':'warn',[esc(m.client),esc(m.texte),m.rep?esc(m.rep):badge('À traiter','warn')])))+sec('Litiges','lit')+table(['Commande','Motif','Suivi','Actions'],D.lit.map((l,i)=>{const c=['bad','warn','ok'][SUIVI.indexOf(l.suivi)];return row(c,['#'+l.num,esc(l.motif),badge(l.suivi,c),acts('lit',i)])}))+sec('Réponses types','tpl')+table(['Nom','Texte','Actions'],D.tpl.map((t,i)=>[esc(t.nom),esc(t.texte),B('Copier','copy',i)+' '+acts('tpl',i)]))+sec('Avis','avis')+table(['Note','Produit','Fournisseur','Actions'],D.avis.map((a,i)=>row(a.note<3?'bad':'ok',[a.note+' / 5',esc(a.produit),esc(a.four),acts('avis',i)])))],
auto:['Automatisations',()=>sec('Règles','rules',B('Exécuter maintenant','run'))+table(['Règle','Action','Valeur','Message','État','Actions'],D.rules.map((r,i)=>row(r.actif=='Oui'?'ok':'warn',[esc(r.nom),r.type,esc(r.valeur),esc(r.message),badge(r.actif=='Oui'?'Active':'Inactive',r.actif=='Oui'?'ok':'warn'),acts('rules',i)])))],
alerts:['Alertes',()=>sec('Alertes actives')+problems()+sec('Canaux',0,B('Envoyer un test','test'))+table(['Canal','Adresse ou webhook','Actif'],Object.entries(chan).map(([k,v])=>[k,`<input class="input-mini" style="width:240px" data-hook="${k}" value="${esc(hooks[k])}">`,sw(k,v)]))],
admin:['Administration',()=>sec("Journal d'audit",0,B('Se déconnecter','out'))+table(['Quand','Qui','Action'],J.map(j=>j.map(esc)))+sec('Connexions')+table(['Quand','Événement'],C)]};
V.integrations=['Connexions API',()=>sec('AliExpress — identifiants du compte')+`<div class="card"><p id="aliSettingsState" class="note">Vérification de la configuration…</p><p>Les identifiants seront chiffrés avant leur enregistrement. Ils ne seront plus affichés après sauvegarde.</p><label>App Key<br><input id="aliAppKey" class="input-mini" autocomplete="off"></label><p><label>App Secret<br><input id="aliAppSecret" class="input-mini" type="password" autocomplete="new-password"></label></p><p><label>Access Token<br><input id="aliAccessToken" class="input-mini" type="password" autocomplete="new-password"></label></p><p><button class="btn primary" data-a="saveAliSettings">Enregistrer les identifiants</button> <button class="btn" data-a="deleteAliSettings">Supprimer ma configuration</button></p><p class="note">Laisse les champs vides tant que tu veux utiliser le mode simulation.</p></div>`];
V.marketprices=['Prix & remises par pays',()=>sec('Prix relevés et remise cible par marché')+table(['Produit','Fournisseur','Pays','Prix actuel','Prix précédent','Remise AliExpress','Remise cible','Action'],D.four.flatMap(f=>(f.marketData||[]).map(m=>[esc(f.produit),esc(f.nom),esc(m.country),m.price==null?'—':eur(m.price),m.originalPrice==null?'—':eur(m.originalPrice),m.discountPercent?badge(m.discountPercent+' %','warn'):'—',`<input class="input-mini" type="number" min="0" max="90" step="1" value="${Number(m.managedDiscount)||0}" data-market-discount="${f.id}:${esc(m.country)}" style="width:75px"> %`,B('Enregistrer','saveMarketDiscount',f.id)])))+`<p class="note">La remise AliExpress est lue depuis l’API quand elle est renvoyée. La remise cible est un réglage interne de calcul; elle ne modifie pas une annonce Etsy.</p>`];

// --- Modules complémentaires de démonstration ---
const baseData=JSON.parse(JSON.stringify(D));
const storeData={main:baseData,test:JSON.parse(JSON.stringify(baseData))};
storeData.test.prod[0].ventes=19;storeData.test.prod[1].ventes=28;storeData.test.prod[2].ventes=7;
storeData.test.prod[0].v=21.9;storeData.test.cmd=storeData.test.cmd.slice(0,2);
let currentStore='main',analyticsMode='pie';
const STORE_NAMES={main:'TENONToys',test:'Atelier Démo'};
const glossary={
'Taux':'Rapport exprimé en pourcentage entre une valeur et une base de référence. Exemple : taux de conversion = commandes / visites × 100.',
'Marge nette':'Somme restante après déduction du coût fournisseur, du transport et des frais retenus dans cette simulation.',
'Taux de conversion':'Part des visites qui aboutissent à une commande. Formule : commandes ÷ visites × 100.',
'Litige':'Désaccord signalé par un client concernant une commande, un article ou une livraison.',
'Frais de transaction':'Commission prélevée par la plateforme sur une vente.',
'CTR':'Taux de clic : part des personnes ayant cliqué après avoir vu une annonce ou une fiche.',
'SEO':'Optimisation du référencement afin qu’une fiche produit soit mieux trouvée dans les résultats de recherche.',
'Panier moyen':'Montant moyen dépensé par commande : chiffre d’affaires ÷ nombre de commandes.',
'Conversion':'Transformation d’une visite ou d’un prospect en action attendue, ici principalement une commande.',
'Fournisseur':'Vendeur auprès duquel le produit est acheté avant ou après la commande client, selon le fonctionnement retenu.'};
const term=(label,desc)=>`<span class="tip" title="${esc(desc||glossary[label]||'Terme métier : voir la rubrique Vocabulaire.')}">${label}</span>`;
const goto=(v)=>{view=v;draw();window.scrollTo({top:0,behavior:'smooth'})};
const external=(url,label)=>`<a class="btn small" href="${esc(url)}" target="_blank" rel="noopener">${label}</a>`;
function storeSwitch(){const sel=$('storeSelect');if(sel)sel.value=currentStore}
function conversion(p){const visits=+(p.visites||Math.max(100,p.ventes*24));return visits?100*p.ventes/visits:0}
function overviewEnhanced(){const total=D.prod.reduce((a,p)=>a+p.ventes,0),rev=D.prod.reduce((a,p)=>a+p.v*p.ventes,0),profit=D.prod.reduce((a,p)=>a+mg(p).n*p.ventes,0);
return `<div class="grid grid-4">${kpi('Commandes / ventes',total,'', 'orders')}${kpi('Chiffre d’affaires estimé',eur(rev),'','finance')}${kpi('Marge nette estimée',eur(profit),profit>=0?'ok':'bad','finance')}${kpi('Taux de marge moyen',(D.prod.reduce((a,p)=>a+mg(p).pc,0)/Math.max(1,D.prod.length)).toFixed(1)+' %','','finance')}</div>
<div class="grid grid-2"><div class="card"><h3>État opérationnel</h3><div class="list"><div class="list-item" data-v="orders" role="link" tabindex="0" title="Ouvrir les commandes à traiter"><span>Commandes à traiter</span><strong>${late().length}</strong></div><div class="list-item" data-v="products" role="link" tabindex="0" title="Voir les produits à faible marge"><span>Produits sous le seuil de marge</span><strong>${low().length}</strong></div><div class="list-item" data-v="suppliers" role="link" tabindex="0" title="Ouvrir les fournisseurs"><span>Fournisseurs bloqués</span><strong>${D.four.filter(f=>f.bloque=='Oui').length}</strong></div><div class="list-item" data-v="sav" role="link" tabindex="0" title="Ouvrir les litiges"><span>Litiges ouverts</span><strong>${D.lit.filter(l=>l.suivi!='Remboursé').length}</strong></div></div></div><div class="card"><h3>Performance par produit</h3>${D.prod.map(p=>`<div class="product-line" data-v="products" role="link" tabindex="0" title="Ouvrir le détail des produits" style="margin:12px 0"><div style="display:flex;justify-content:space-between;gap:8px"><span>${esc(p.nom)}</span><b>${p.ventes} ventes</b></div><div class="progress-bar"><div class="fill" style="width:${Math.min(100,p.ventes)}%"></div></div><small style="color:var(--text-dim)">Marge ${mg(p).pc.toFixed(1)} % · Conversion estimée ${conversion(p).toFixed(2)} %</small></div>`).join('')}</div></div>
${sec('Centre de contrôle — actions prioritaires')}${problems()}<div class="explain">Les indicateurs sont fictifs. Chaque bouton ouvre le module concerné ; les liens externes indiquent la destination prévue en utilisation réelle.</div>
${sec('Raccourcis') }<div class="action-list">${B('Voir les commandes','go','orders')}${B('Analyser les fournisseurs','go','suppliers')}${B('Comparer la concurrence','go','products')}${B('Ouvrir les analytics','go','analytics')}${B('Consulter les formules','go','formulas')}</div>`}
V.overview=['Vue d’ensemble',overviewEnhanced];
V.suppliers=['Fournisseurs',()=>sec('Comparatif des fournisseurs','four')+D.prod.map(p=>{const b=best(p);return `<h3 class="t">${esc(p.nom)} — prix de vente ${eur(p.v)}</h3><div class="grid grid-3"><div class="card"><div class="label">Fournisseurs suivis</div><div class="value">${fours(p).length}</div></div><div class="card"><div class="label">Meilleur coût actuel</div><div class="value">${b?eur(cost(b)):'—'}</div></div><div class="card"><div class="label">Évolution du meilleur prix</div><div class="value">${b&&b.hist.length>1?((b.hist.at(-1)-b.hist[0])/b.hist[0]*100).toFixed(1)+' %':'—'}</div></div></div>`+table(['Fournisseur','Coût total','Écart au moins cher','Marge','Historique chiffré','Délai','Statut','Accès'],fours(p).sort((a,c)=>cost(a)-cost(c)).map(f=>{const i=D.four.indexOf(f),m=marge(p.v,cost(f)),delta=b?cost(f)-cost(b):0,first=f.hist[0]||cost(f),last=f.hist.at(-1)||cost(f),pct=first?(last-first)/first*100:0;return row(f.bloque=='Oui'?'bad':f===b?'ok':'',[`<span title="${esc(f.nom)}">${thumb(f.nom,f.img)}${esc(f.nom)}</span>`,`<span title="Prix du fournisseur avec livraison incluse.">${eur(cost(f))}</span>`,b?(delta?((delta>0?'+':'')+eur(delta)):'Référence'):'—',badge(m.pc.toFixed(1)+' %',m.pc<seuil()?'bad':'ok'),`${spark(f.hist)} <small title="Prix relevés : ${f.hist.map(x=>eur(x)).join(' → ')}">${eur(first)} → ${eur(last)} (${pct>0?'+':''}${pct.toFixed(1)} %)</small>`,`<span title="Délai de livraison estimé par le fournisseur.">${f.jours} j</span>`,`<span title="Pourcentage de commandes associées à un litige dans les données simulées.">${badge(String(f.lit),f.lit>5?'bad':'ok')}</span>`,f.bloque=='Oui'?badge('Bloqué','bad'):p.f==f.nom?badge('Actif'):B('Sélectionner','use',i),`${external(/^https:/.test(f.url)?f.url:'https://www.aliexpress.com/wholesale?SearchText='+encodeURIComponent(p.nom+' '+f.nom),'Ouvrir AliExpress')} ${acts('four',i)}`])}))}).join('')+`<div class="explain">Évolution = (dernier prix relevé − premier prix relevé) ÷ premier prix relevé × 100. Les historiques sont simulés dans cette maquette.</div>`];
V.products=['Produits & concurrence',()=>sec('Catalogue produits','prod',B('Conseiller un ajout','go','addproduct','primary'))+table(['Produit','Score opportunité','Ventes','Prix','Taux de conversion','Marge','Actions'],D.prod.map((p,i)=>{const s=Math.round(p.dem*.4+(100-p.conc)*.3+Math.max(0,Math.min(100,mg(p).pc*2))*.3),c=s>55?'ok':'warn';return row(c,[`<span title="Demande ${p.dem}/100 · concurrence ${p.conc}/100">${thumb(p.nom)+esc(p.nom)}</span>`,badge(s+' / 100',c),p.ventes,eur(p.v),term(conversion(p).toFixed(2)+' %','Taux de conversion estimé : commandes ÷ visites estimées × 100. Les visites sont fictives dans la démo.'),mg(p).pc.toFixed(1)+' %',acts('prod',i)])}))+sec('Prix concurrents Etsy','conc')+table(['Mot-clé','Prix précédent','Prix observé','Signal','Actions'],D.conc.map((c,i)=>row(+c.prix<+c.avant?'warn':'ok',[esc(c.mot),eur(c.avant),eur(c.prix),badge(+c.prix<+c.avant?'En baisse':'Stable',+c.prix<+c.avant?'warn':'ok'),`${external('https://www.etsy.com/search?q='+encodeURIComponent(c.mot),'Voir Etsy')} ${acts('conc',i)}`])))+sec('Tendance de recherche')+table(['Mot-clé','Évolution de recherche','Volume indicatif'],[['lampe lune',spark([3900,2400,1600,1000,1100,900].reverse()),'3 900']])+`<div class="explain">Survolez les valeurs soulignées pour afficher leur définition. Les taux de conversion sont des estimations de démonstration, pas des données Etsy réelles.</div>`];
V.analytics=['Analytics',()=>sec('Analyse des performances',0,`${B('Vue camembert','mode','pie',analyticsMode=='pie'?'primary':'')}${B('Vue tableau','mode','table',analyticsMode=='table'?'primary':'')}`)+chart()];
const oldChart=chart;
chart=function(){const src={Profit:D.prod.map(p=>[p.nom,Math.max(0,mg(p).n*p.ventes),'€']),Ventes:D.prod.map(p=>[p.nom,+p.ventes,'commandes']),'Litiges':D.four.map(f=>[f.nom,+f.lit,'%']),'Dépenses':D.prod.map(p=>[p.nom,actif(p)?cost(actif(p))*p.ventes:0,'€'])}[pie],tot=src.reduce((a,x)=>a+x[1],0)||1;const cols=['#2563eb','#f59e0b','#10b981','#e11d48','#8b5cf6','#06b6d4'];let acc=0;const grad=src.map((x,i)=>`${cols[i%cols.length]} ${acc/tot*100}% ${(acc+=x[1])/tot*100}%`).join(',');return analyticsMode=='pie'?`<div class="card chart-layout"><div class="pie" style="background:conic-gradient(${grad})"></div><div><h3>${pie} — répartition</h3>${table(['Élément','Valeur','Part'],src.map(x=>[esc(x[0]),x[2]=='€'?eur(x[1]):x[1]+' '+x[2],(x[1]/tot*100).toFixed(1)+' %']))}</div></div>`:table(['Élément','Indicateur','Valeur','Part'],src.map(x=>[esc(x[0]),pie,x[2]=='€'?eur(x[1]):x[1]+' '+x[2],(x[1]/tot*100).toFixed(1)+' %']))};
V.addproduct=['Ajout de produits',()=>`<div class="card"><h3>Étude rapide d’un produit</h3><p class="note">Renseignez un produit pour obtenir un avis basé sur les données de démonstration. Dans la version connectée, ces informations seraient enrichies par Etsy, AliExpress et un outil de mots-clés.</p><div class="grid grid-3"><label>Nom / type de produit<br><input id="ap-name" class="input-mini" style="width:100%" value="" placeholder="Ex. lampe décorative"></label><label>Prix fournisseur + port (€)<br><input id="ap-cost" class="input-mini" type="number" step=".01" value="" style="width:100%"></label><label>Prix moyen observé Etsy (€)<br><input id="ap-market" class="input-mini" type="number" step=".01" value="" style="width:100%"></label><label>Visites mensuelles estimées<br><input id="ap-visits" class="input-mini" type="number" value="" style="width:100%"></label><label>Commandes concurrentes estimées<br><input id="ap-orders" class="input-mini" type="number" value="" style="width:100%"></label><label>Concurrence (/100)<br><input id="ap-competition" class="input-mini" type="number" min="0" max="100" value="" style="width:100%"></label></div><p><button class="btn primary" data-a="analyze-product">Analyser le produit</button></p><div id="ap-result" class="explain">L’analyse affichera ici marge, conversion, positionnement prix et suggestions de tags.</div></div><div class="card"><h3>Sources à vérifier manuellement dans cette démo</h3><div class="action-list">${external('https://www.etsy.com/','Rechercher sur Etsy')}${external('https://www.aliexpress.com/','Comparer AliExpress')}${external('https://www.erank.com/','Recherche de mots-clés (eRank)')}</div><p class="note">En production, les données de marché nécessiteraient des API autorisées ou une collecte conforme aux conditions des plateformes.</p></div>`];
V.formulas=['Formules & méthodes',()=>sec('Calculs utilisés dans la maquette')+table(['Indicateur','Formule','Interprétation'],[['Coût fournisseur total','Prix fournisseur + frais de port','Coût d’achat estimé par unité.'],['Frais Etsy estimés','Prix de vente × (transaction % + paiement % + réglementaire %) + frais fixes + annonce','Simulation selon les taux saisis dans Comptabilité.'],['Marge nette unitaire','Prix de vente − coût total − frais estimés','Montant restant par unité.'],['Taux de marge','Marge nette ÷ prix de vente × 100','Part du prix de vente qui reste après les coûts modélisés.'],['Taux de conversion','Commandes ÷ visites × 100','Part des visites transformées en commandes.'],['Évolution fournisseur','(Dernier prix − premier prix) ÷ premier prix × 100','Variation du prix sur l’historique enregistré.'],['Score opportunité','Demande × 0,4 + (100 − concurrence) × 0,3 + marge normalisée × 0,3','Score indicatif interne, pas une mesure de marché.']])+`<div class="explain"><b>Procédé des données externes :</b> aucune API n’est appelée dans cette maquette. En production, une requête serveur Python pourrait interroger une API autorisée, vérifier le statut HTTP, parser le JSON, normaliser les champs puis enregistrer la date et la source. Les prix Etsy/AliExpress affichés ici sont fictifs.</div>`+sec('Paramètres de frais')+table(['Paramètre','Valeur actuelle'],Object.entries(fees).map(([k,v])=>[term(k,glossary['Frais de transaction']),v+(k.includes('%')?' %':' €')]))];
V.vocabulary=['Vocabulaire',()=>sec('Lexique du commerce en ligne')+table(['Terme','Définition'],Object.entries(glossary).map(([k,v])=>[`<b>${k}</b>`,v]))];
// Ajout d'une action de navigation et de raccourcis vers les ressources concernées.
const oldProblems=problems;
problems=()=>table(['Priorité','Problème détecté','Accès direct'],[...late().map(o=>row('warn',[badge('À traiter','warn'),`Commande #${o.num} — ${esc(o.produit)} : commande fournisseur non confirmée`,`${B('Ouvrir la commande','go','orders','primary')} ${external('https://www.aliexpress.com/','Ouvrir AliExpress (destination prévue)')}`])),...low().map(p=>row('warn',[badge('Marge faible','warn'),`${esc(p.nom)} : marge ${mg(p).pc.toFixed(1)} %`,B('Voir le fournisseur','go','suppliers','primary')])) ,...D.lit.filter(l=>l.suivi!='Remboursé').map(l=>row('bad',[badge('Litige','bad'),`Commande #${l.num} — ${esc(l.motif)}`,B('Traiter le litige','go','sav','primary')]))]);
V.orders=['Commandes',()=>sec('Commandes synchronisées depuis Etsy')+table(['Commande','Produit','Client','Statut','Montant'],D.cmd.map(order=>row(order.statut==='Annulée'?'bad':'',[`#${esc(order.num)}`,esc(order.produit),esc(order.client),badge(order.statut,order.statut==='Livrée'?'ok':'warn'),eur(order.montant||0)])))];
// Navigation enrichie
V.formulas=V.formulas;V.vocabulary=V.vocabulary;
const navExtra=['addproduct','formulas','vocabulary'];
$('storeSelect').addEventListener('change',async e=>{
  if(!liveShops.length)return;
  activeShopId=Number(e.target.value);
  localStorage.setItem('dc_shop_id',String(activeShopId));
  currentStore=String(activeShopId);
  await Promise.all([loadLiveProducts(),loadLiveOrders(),loadLiveSuppliers()]);
  draw();
});

function sim(){if(!$('sv'))return;const m=marge(+$('sv').value,+$('sc').value);$('res').innerHTML=badge(eur(m.n)+' ('+m.pc.toFixed(1)+' %)',m.pc<seuil()?'bad':'ok')}
function draw(){document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active',n.dataset.v==view));$('title').textContent=V[view][0];$('main').innerHTML=V[view][1]();$('pauseBtn').textContent=paused?'Reprendre le bot':'Mettre le bot en pause';window.htmx&&htmx.process($('main'));sim();storeSwitch();if(view==='integrations')loadAliSettings()}
async function loadAliSettings(){const state=$('aliSettingsState');try{const r=await fetch('/api/integrations/aliexpress'),d=await r.json();if(!r.ok)throw Error(d.error||'État indisponible');state.textContent=d.configured?'Identifiants AliExpress enregistrés pour ce compte.':'Aucun identifiant enregistré : la recherche utilisera la simulation.'}catch(e){state.textContent=e.message}}
function run(){let n=0;const act=t=>{n++;log(t,'Bot')};
D.rules.filter(r=>r.actif=='Oui').forEach(r=>{const t=TY.indexOf(r.type);
if(t==0&&!paused)late().forEach(o=>{o.statut=ST[1];act('Commande #'+o.num+' passée')});
if(t==1)D.prod.forEach(p=>{const b=best(p);if(b&&p.f!=b.nom){p.f=b.nom;act(p.nom+' : fournisseur '+b.nom)}});

if(t==2)D.prod.filter(p=>mg(p).pc<+r.valeur).forEach(p=>act('Alerte marge : '+p.nom));
if(t==3&&r.valeur)D.msg.forEach(m=>{if(!m.rep&&m.texte.toLowerCase().includes(r.valeur.toLowerCase())){m.rep=r.message;act('Réponse à '+m.client)}})});
log(n+' action(s) simulée(s)','Bot')}
function form(k,i){edit={k,i,simulated:Boolean(D[k][i]?.simulated)};const o=D[k][i]||{};$('fields').innerHTML=SC[k].map(([key,l,t])=>{const opts=typeof t=='function'?t():Array.isArray(t)?t:0,v=esc(o[key]);return`<label>${l}${opts?`<select class="input-mini" name="${key}">${opts.map(x=>`<option ${x==o[key]?'selected':''}>${esc(x)}</option>`).join('')}</select>`:t=='area'?`<textarea class="input-mini" name="${key}" rows="3">${v}</textarea>`:`<input class="input-mini" name="${key}" type="${t||'text'}" step="any" value="${v}" ${/url|img|message|valeur/.test(key)?'':'required'}>`}</label>`}).join('');if(k==='four')$('fields').insertAdjacentHTML('beforeend','<p><button class="btn small" type="button" data-a="lookupAli">Récupérer les infos AliExpress</button> <span id="aliLookupStatus" class="note"></span></p>');$('dlg').showModal()}
$('f').addEventListener('submit',async e=>{
  e.preventDefault();
  const{k,i}=edit,v=Object.fromEntries(new FormData($('f')));
  if(k==='prod'&&activeShopId){
    const body={name:v.nom,salePrice:Number(v.v),salesCount:Number(v.ventes),demandScore:v.dem===''?null:Number(v.dem),competitionScore:v.conc===''?null:Number(v.conc)};
    try{
      const existing=D.prod[i];
      const url=existing?`/api/shops/${activeShopId}/products/${existing.id}`:`/api/shops/${activeShopId}/products`;
      const response=await fetch(url,{method:existing?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error||'Échec de l’enregistrement');
      await loadLiveProducts();
      log((existing?'Modification : ':'Ajout : ')+result.nom);
      $('dlg').close();draw();
    }catch(error){alert(error.message)}
    return;
  }
  if(k==='four'&&activeShopId){
    const existing=D.four[i];
    const product=D.prod.find(p=>p.nom===v.produit);
    if(!product){alert('Sélectionne un produit de la boutique.');return}
    const body={productId:product.id,name:v.nom,url:v.url,image:v.img,price:Number(v.prix),shipping:Number(v.port),days:v.jours===''?null:Number(v.jours),blocked:v.bloque==='Oui',isSimulated:Boolean(edit.simulated),marketData:edit.marketData||[]};
    if(edit.simulated&&!confirm('MODE SIMULATION : ces données fictives seront enregistrées dans Neon. Continuer ?'))return;
    try{
      const response=await fetch(existing?.id?`/api/shops/${activeShopId}/suppliers/${existing.id}`:`/api/shops/${activeShopId}/suppliers`,{method:existing?.id?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error||'Enregistrement du fournisseur impossible');
      await Promise.all([loadLiveSuppliers(),loadLiveProducts()]);
      $('dlg').close();if(edit.simulated)alert('Fournisseur simulé enregistré. Les prix et délais sont fictifs.');draw();
    }catch(error){alert(error.message)}
    return;
  }
  const o=D[k][i]||(k==='four'?{hist:[+v.prix]}:{});
  if(k==='four'&&i>=0&&+v.prix!=+o.prix)o.hist.push(+v.prix);
  if(k==='prod'&&o.nom&&o.nom!=v.nom)[...D.four,...D.cmd,...D.avis].forEach(x=>{if(x.produit==o.nom)x.produit=v.nom});
  Object.assign(o,v);if(i<0)D[k].push(o);log((i<0?'Ajout : ':'Modification : ')+(o.nom||o.motif||o.mot||o.num||o.produit));$('dlg').close();draw();
});
const G={overview:'Pilotage',orders:'Pilotage',products:'Catalogue',suppliers:'Fournisseurs',marketprices:'Fournisseurs',finance:'Business',analytics:'Business',auto:'Automatisations',alerts:'Automatisations',sav:'Service client',integrations:'Compte',admin:'Compte'};
let lastGroup='';$('nav').innerHTML=Object.entries(V).map(([k,v])=>{const group=G[k]||'Autres',heading=group!==lastGroup?`<div class="nav-group-label">${group}</div>`:'';lastGroup=group;return heading+`<button class="nav-item" data-v="${k}">${v[0]}</button>`}).join('');
function theme(t){document.documentElement.dataset.theme=t;$('themeToggle').textContent=t=='dark'?'Mode clair':'Mode sombre';try{localStorage.setItem('dc_theme',t)}catch(e){}}
let t0='light';try{t0=localStorage.getItem('dc_theme')||'light'}catch(e){}theme(t0);
document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-v][role=link]:not(button)')){e.preventDefault();view=e.target.dataset.v;draw()}});
document.addEventListener('input',sim);
document.addEventListener('change',e=>{const t=e.target,{k,fee,hook}=t.dataset;if(k){chan[k]=t.checked;log('Canal modifié : '+k)}else if(fee){fees[fee]=+t.value;log('Frais modifié : '+fee);draw()}else if(hook)hooks[hook]=t.value});
document.addEventListener('click',async e=>{const target=e.target.closest('[data-v]');if(target&&!target.matches('button.nav-item')){view=target.dataset.v;draw();return}const b=e.target.closest('button');if(!b)return;const{a,id,v}=b.dataset;
if(b.id=='themeToggle')return theme(document.documentElement.dataset.theme=='dark'?'light':'dark');
if(v){view=v;return draw()}
if(!a)return;const[k,i]=(id||'').split(':');
if(a==='saveMarketDiscount'){
  const supplier=D.four.find(f=>Number(f.id)===Number(id));if(!supplier)return;const markets=(supplier.marketData||[]).map(m=>({...m}));for(const input of document.querySelectorAll('[data-market-discount]')){const [sid,country]=input.dataset.marketDiscount.split(':');if(Number(sid)===Number(id)){const market=markets.find(m=>m.country===country);if(market)market.managedDiscount=Number(input.value)}}
  try{const response=await fetch(`/api/shops/${activeShopId}/suppliers/${id}/markets`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({markets})});const result=await response.json();if(!response.ok)throw Error(result.error||'Enregistrement impossible');supplier.marketData=markets;alert('Remise cible enregistrée. Elle ne modifie pas Etsy.')}catch(error){alert(error.message)}return;
}
if(a==='saveAliSettings'||a==='deleteAliSettings'){
  try{const response=await fetch('/api/integrations/aliexpress',{method:a==='saveAliSettings'?'PUT':'DELETE',headers:{'Content-Type':'application/json'},body:a==='saveAliSettings'?JSON.stringify({appKey:$('aliAppKey').value,appSecret:$('aliAppSecret').value,accessToken:$('aliAccessToken').value}):undefined});const result=await response.json();if(!response.ok)throw Error(result.error||'Échec de la configuration');$('aliAppKey').value='';$('aliAppSecret').value='';$('aliAccessToken').value='';await loadAliSettings();alert(a==='saveAliSettings'?'Identifiants enregistrés et chiffrés pour ce compte.':'Configuration AliExpress supprimée.');}catch(error){alert(error.message)}return;
}
if(a=='edit')return form(k,+i);
if(a=='close')return $('dlg').close();
if(a==='lookupAli'){
  const url=$('fields').querySelector('[name="url"]').value.trim(),status=$('aliLookupStatus');
  if(!url){status.textContent='Colle d’abord le lien AliExpress.';return}
  const button=b;button.disabled=true;status.textContent='Lecture du produit…';
  try{
    const response=await fetch(`/api/shops/${activeShopId}/suppliers/lookup`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});
    const result=await response.json();if(!response.ok)throw new Error(result.error||'Lecture AliExpress impossible');
    edit.simulated=Boolean(result.simulated);
    edit.marketData=result.markets||[];
    $('fields').querySelector('[name="nom"]').value=result.name||'';
    if(result.price!==null)$('fields').querySelector('[name="prix"]').value=Number(result.price).toFixed(2);
    if(result.deliveryDays)$('fields').querySelector('[name="jours"]').value=result.deliveryDays;
    if(result.image)$('fields').querySelector('[name="img"]').value=result.image;
    const markets=(result.markets||[]).map(m=>`<tr><td>${esc(m.country)}</td><td>${m.price===null?'—':`${Number(m.price).toFixed(2)} ${esc(m.currency)}`}</td><td>${m.deliveryDays?`${m.deliveryDays} j`:'—'}</td></tr>`).join('');
    status.innerHTML=`${result.simulated?'<strong>MODE SIMULATION — données fictives, aucune lecture AliExpress réelle.</strong><br>':'Prix réels retournés par AliExpress. '}Prix indicatifs par pays (hors transport)${result.skuCount?` · ${result.skuCount} variante(s)`:''}<div class="table-wrap"><table><thead><tr><th>Pays</th><th>Prix dès</th><th>Délai</th></tr></thead><tbody>${markets}</tbody></table></div>${result.failedMarkets?`<span class="note">${result.failedMarkets} pays sans résultat.</span>`:''} Vérifie la variante avant d’enregistrer.`;
  }catch(error){status.textContent=error.message}
  finally{button.disabled=false}
  return;
}
if(a=='copy'){navigator.clipboard?.writeText(D.tpl[id].texte);b.textContent='Copié';return}
if(a=='test'){b.textContent='Test simulé';return}
if(a=='in'||a=='out'){$('login').hidden=a=='in';C.unshift([now(),a=='in'?'Connexion (démo)':'Déconnexion']);return draw()}
if(a=='csv'){const x=document.createElement('a');x.href=URL.createObjectURL(new Blob(['\ufeffProduit;Ventes;Revenu;Dépenses;Marge nette\n'+D.prod.map(p=>[p.nom,p.ventes,p.v*p.ventes,actif(p)?cost(actif(p))*p.ventes:0,mg(p).n*p.ventes].join(';')).join('\n')],{type:'text/csv'}));x.download='comptabilite-demo.csv';x.click();return}
if(a==='del'){
  if(b.textContent!=='Confirmer'){b.textContent='Confirmer';return}
  if(k==='four'&&activeShopId){const supplier=D.four[Number(i)];fetch(`/api/shops/${activeShopId}/suppliers/${supplier.id}`,{method:'DELETE'}).then(async response=>{if(!response.ok){const result=await response.json();throw new Error(result.error||'Suppression impossible')}await Promise.all([loadLiveSuppliers(),loadLiveProducts()]);draw()}).catch(error=>alert(error.message));return}
  if(k==='prod'&&activeShopId){const product=D.prod[Number(i)];fetch(`/api/shops/${activeShopId}/products/${product.id}`,{method:'DELETE'}).then(async response=>{if(!response.ok){const result=await response.json();throw new Error(result.error||'Suppression impossible')}await loadLiveProducts();log('Produit supprimé');draw()}).catch(error=>alert(error.message));return}
  D[k].splice(+i,1);log('Suppression')
}
else if(a=='go')view=id;
else if(a=='pie')pie=id;
else if(a=='mode')analyticsMode=id;
else if(a=='analyze-product'){const n=$('ap-name').value,c=+$('ap-cost').value,market=+$('ap-market').value,vis=+$('ap-visits').value,orders=+$('ap-orders').value,comp=+$('ap-competition').value,m=marge(market,c),cv=vis?orders/vis*100:0,pricePos=market?((market-c)/market*100):0;const tags=[n.toLowerCase(),'idee cadeau','decoration maison','cadeau original','fait main style','accessoire tendance','deco chambre','cadeau anniversaire','minimaliste','idee decoration','cadeau noel','objet design','boutique france'];$('ap-result').innerHTML=`<h3>Résultat pour ${esc(n)}</h3><p>Marge estimée : <b>${eur(m.n)} (${m.pc.toFixed(1)} %)</b></p><p>Conversion concurrentielle indicative : <b>${cv.toFixed(2)} %</b> (${orders} commandes / ${vis} visites)</p><p>Écart prix marché / coût : <b>${pricePos.toFixed(1)} %</b> · Concurrence : <b>${comp}/100</b></p><p><b>Tags de départ à valider :</b> ${tags.map(x=>`<span class="badge neutral">${esc(x)}</span>`).join(' ')}</p><p class="note">Conseil : comparer plusieurs fiches Etsy, vérifier les frais et délais réels AliExpress, puis tester la demande. Les tags et taux sont des suggestions fictives, pas des données extraites d’Etsy.</p>`;return}
else if(a=='run')run();
else if(a=='pause'){paused=!paused;log(paused?'Bot en pause':'Bot réactivé')}
else if(a=='next'){const o=D.cmd.find(o=>o.num==id),s=ST.indexOf(o.statut);if(paused&&!s)return;o.statut=ST[s+1];log('#'+id+' : '+o.statut)}
else if(a=='use'){
  if(activeShopId){fetch(`/api/shops/${activeShopId}/suppliers/${id}/select`,{method:'POST'}).then(async response=>{const result=await response.json();if(!response.ok)throw new Error(result.error||'Sélection impossible');await loadLiveProducts();draw()}).catch(error=>alert(error.message));return}
  const f=D.four.find(x=>x.id==id);if(f)D.prod.find(p=>p.nom==f.produit).f=f.nom;
}
draw()});
draw();
let liveShops=[];
let activeShopId=null;
async function loadLiveProducts(){
  if(!activeShopId){D.prod=[];return}
  const response=await fetch(`/api/shops/${activeShopId}/products`);
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'Chargement des produits impossible');
  D.prod=result.map(p=>({id:Number(p.id),nom:p.nom,v:Number(p.v),ventes:Number(p.ventes),dem:p.dem===null?0:Number(p.dem),conc:p.conc===null?0:Number(p.conc),f:p.f||''}));
}
async function loadLiveOrders(){
  if(!activeShopId){D.cmd=[];return}
  const response=await fetch(`/api/shops/${activeShopId}/orders`);
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'Chargement des commandes impossible');
  D.cmd=result.map(order=>({id:Number(order.id),num:order.num,produit:order.produit,client:order.client,statut:order.statut,montant:Number(order.sale_amount),etsy:true}));
}
async function loadLiveSuppliers(){
  if(!activeShopId){D.four=[];return}
  const response=await fetch(`/api/shops/${activeShopId}/suppliers`);
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'Chargement des fournisseurs impossible');
  D.four=result.map(f=>({id:Number(f.id),productId:Number(f.product_id),produit:f.produit,nom:f.nom,prix:Number(f.prix),port:Number(f.port),jours:f.jours===null?null:Number(f.jours),bloque:f.bloque,url:f.url||'',img:f.img||'',hist:[Number(f.prix)],selected:f.selected,simulated:Boolean(f.simulated),marketData:f.market_data||[]}));
}
function showShopSetup(){
  $('main').innerHTML=`<div class="card"><h2>Connecter Etsy ou créer une boutique</h2><p class="note">Connecte ta boutique Etsy pour importer ses fiches et ses commandes.</p><p><button id="etsyConnectSetup" class="btn primary" type="button">Connecter Etsy</button></p><p class="note">Tu peux aussi créer une boutique manuellement ci-dessous.</p><form id="shopSetupForm"><p><label>Nom de la boutique<br><input name="name" class="input-mini" maxlength="120" required placeholder="Ex. Ma boutique Etsy"></label></p><p><label>Plateforme<br><select name="platform" class="input-mini"><option value="etsy">Etsy</option><option value="manual">Autre / manuel</option></select></label></p><button class="btn primary" type="submit">Créer la boutique</button><p id="shopSetupError" class="note" role="alert"></p></form></div>`;
  $('etsyConnectSetup').addEventListener('click',()=>location.assign('/api/etsy/connect'));  $('shopSetupForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const form=Object.fromEntries(new FormData(event.currentTarget));
    try{
      const response=await fetch('/api/shops',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(form)});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error||'Création impossible');
      await initializeCatalog();
    }catch(error){$('shopSetupError').textContent=error.message}
  });
}
async function initializeCatalog(){
  const response=await fetch('/api/shops');
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'Chargement des boutiques impossible');
  liveShops=result;
  const selector=$('storeSelect');
  selector.replaceChildren(...liveShops.map(shop=>{const option=document.createElement('option');option.value=shop.id;option.textContent=shop.name;return option}));
  if(!liveShops.length){activeShopId=null;showShopSetup();return}
  const stored=Number(localStorage.getItem('dc_shop_id'));
  activeShopId=liveShops.some(shop=>Number(shop.id)===stored)?stored:Number(liveShops[0].id);
  currentStore=String(activeShopId);
  selector.value=String(activeShopId);
  selector.onchange=async event=>{
    activeShopId=Number(event.target.value);
    currentStore=String(activeShopId);
    localStorage.setItem('dc_shop_id',currentStore);
    try{await Promise.all([loadLiveProducts(),loadLiveOrders(),loadLiveSuppliers()]);draw()}catch(error){alert(error.message)}
  };
  localStorage.setItem('dc_shop_id',currentStore);
  await Promise.all([loadLiveProducts(),loadLiveOrders(),loadLiveSuppliers()]);
  draw();
}
async function initializeEtsyStatus(){
  const response=await fetch('/api/etsy/status');
  if(!response.ok){$('etsyStatus').textContent='Etsy à configurer';return}
  const result=await response.json();
  const connected=result.connected.length>0;
  const transactionScope=result.connected.some(shop=>shop.scopes?.includes('transactions_r'));
  $('etsyStatus').textContent=connected?`Etsy connecté : ${result.connected.map(shop=>shop.name).join(', ')}`:'Etsy non connecté';
  $('etsySync').hidden=!connected;
  $('etsyOrdersSync').hidden=!transactionScope;
  $('etsyConnect').textContent=connected&&!transactionScope?'Autoriser les commandes Etsy':connected?'Reconnecter Etsy':'Connecter Etsy';
}
$('etsyConnect').addEventListener('click',()=>location.assign('/api/etsy/connect'));
$('etsySync').addEventListener('click',async event=>{
  const button=event.currentTarget;
  button.disabled=true;
  button.textContent='Synchronisation…';
  try{
    const response=await fetch('/api/etsy/sync',{method:'POST'});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||'Synchronisation impossible');
    await initializeCatalog();
    const count=result.synced.reduce((total,shop)=>total+shop.listings,0);
    alert(`${count} fiche(s) Etsy synchronisée(s) vers Neon.`);
  }catch(error){alert(error.message)}
  finally{button.disabled=false;button.textContent='Synchroniser Etsy'}
});
$('etsyOrdersSync').addEventListener('click',async event=>{
  const button=event.currentTarget;
  button.disabled=true;
  button.textContent='Synchronisation…';
  try{
    const response=await fetch('/api/etsy/orders/sync',{method:'POST'});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||'Synchronisation des commandes impossible');
    await loadLiveOrders();
    if(view==='orders')draw();
    const count=result.synced.reduce((total,shop)=>total+shop.orders,0);
    alert(`${count} commande(s) Etsy synchronisée(s) vers Neon.`);
  }catch(error){alert(error.message)}
  finally{button.disabled=false;button.textContent='Synchroniser commandes'}
});
(async function initializeAdminAccess(){
  const login = $('login');
  const layout = $('appLayout');
  let authenticated=false;
  let authMode='login';
  try {
    const response = await fetch('/api/auth/status');
    const status = await response.json();
    authenticated=Boolean(status.authenticated);
    if(status.setupRequired){authMode='setup';$('authTitle').textContent='Créer le premier compte';$('authNameWrap').hidden=false;$('authName').required=true;$('authSubmit').textContent='Créer le compte';$('authRegister').hidden=true;}
  } catch {
    $('loginError').textContent = 'Impossible de joindre le serveur. Réessayez dans un instant.';
  }
  if(authenticated){
    login.hidden=true;
    try{await initializeCatalog();await initializeEtsyStatus();layout.hidden=false;const params=new URLSearchParams(location.search);if(params.get('etsy')==='connected'){history.replaceState(null,'',location.pathname);if(confirm('Boutique Etsy autorisée. Importer ses annonces et commandes maintenant ?')){try{const listings=await fetch('/api/etsy/sync',{method:'POST'}),ld=await listings.json();if(!listings.ok)throw Error(ld.error||'Import annonces impossible');const orders=await fetch('/api/etsy/orders/sync',{method:'POST'}),od=await orders.json();if(!orders.ok)throw Error(od.error||'Import commandes impossible');await initializeCatalog();alert('Import terminé : '+ld.synced.reduce((n,x)=>n+x.listings,0)+' annonce(s), '+od.synced.reduce((n,x)=>n+x.orders,0)+' commande(s).')}catch(error){alert(error.message)}}}}catch(error){$('main').innerHTML=`<div class="card"><h2>Chargement impossible</h2><p>${esc(error.message)}</p><button class="btn primary" onclick="location.reload()">Réessayer</button></div>`;layout.hidden=false}
  }else{
    layout.hidden=true;
    login.hidden=false;
  }
  $('bootLoading').hidden=true;

  $('loginForm').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    $('loginError').textContent = '';
    try {
      const response = await fetch(authMode==='setup'?'/api/auth/setup':authMode==='register'?'/api/auth/register':'/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name:$('authName').value, email:$('authEmail').value, password:$('authPassword').value })
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || 'Connexion impossible');
      }
      location.reload();
    } catch (error) {
      $('loginError').textContent = error.message;
      button.disabled = false;
    }
  });
  $('authRegister').addEventListener('click',()=>{authMode=authMode==='register'?'login':'register';const registering=authMode==='register';$('authNameWrap').hidden=!registering;$('authName').required=registering;$('authTitle').textContent=registering?'Créer un compte':'Connexion';$('authSubmit').textContent=registering?'Créer mon compte':'Se connecter';$('authRegister').textContent=registering?'J’ai déjà un compte':'Créer un compte';$('loginError').textContent='';});

  $('logoutBtn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    location.reload();
  });
})();










