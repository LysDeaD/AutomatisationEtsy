// Aperçu et liste des champs manquants du formulaire de création d'annonce.
(()=>{
  const required={nom:'Titre',description:'Description',v:'Prix de vente',quantity:'Quantité',taxonomyId:'Catégorie',shippingProfileId:'Livraison',readinessStateId:'Délai de préparation'};
  let imageUrl=null,imageFile=null,lastState='';
  const el=id=>document.getElementById(id);
  function refresh(){
    const form=el('etsyCreateProductForm');
    if(!form){lastState='';return}
    const fields=form.elements,price=Number(fields.v.value),file=el('etsyCreatePhotos').files[0]||null;
    form.querySelectorAll('[data-count]').forEach(node=>node.textContent=fields[node.dataset.count].value.length);
    el('cpTagCount').textContent=el('etsyCreateTags').value.split(/[\n,;]+/).filter(tag=>tag.trim()).length;
    el('cpPreviewTitle').textContent=fields.nom.value.trim()||'Titre de ton annonce';
    const priceNode=el('cpPreviewPrice');
    priceNode.textContent=price>0?`${price.toFixed(2)} ${priceNode.dataset.currency}`:'Prix à définir';
    if(file!==imageFile){
      if(imageUrl)URL.revokeObjectURL(imageUrl);
      imageFile=file;imageUrl=file?URL.createObjectURL(file):null;
    }
    const image=el('cpPreviewImage');
    if(imageUrl&&image.getAttribute('src')!==imageUrl)image.src=imageUrl;
    image.hidden=!imageUrl;el('cpPreviewEmpty').hidden=Boolean(imageUrl);
    const category=[...el('etsyTaxonomyOptions').options].find(option=>option.value===fields.taxonomyId.value);
    el('cpCategoryName').textContent=category?`Catégorie choisie : ${category.label}`:'Le champ affiche ensuite le numéro Etsy de la catégorie.';
    const missing=Object.keys(required).filter(name=>!fields[name].value.trim()||!fields[name].validity.valid);
    const state=missing.join();
    if(state===lastState&&el('cpTodo').dataset.ready)return;
    lastState=state;el('cpTodo').dataset.ready='1';
    el('cpTodoTitle').textContent=missing.length?`Il reste ${missing.length} champ(s) à remplir`:'Les champs obligatoires sont remplis';
    el('cpTodo').replaceChildren(...missing.map(name=>{
      const item=document.createElement('li'),link=document.createElement('a');
      link.href='#';link.textContent=required[name];
      link.addEventListener('click',event=>{event.preventDefault();fields[name].focus()});
      item.append(link);return item;
    }));
  }
  document.addEventListener('input',refresh);
  document.addEventListener('change',refresh);
  // Le formulaire et ses listes Etsy sont injectés après coup.
  new MutationObserver(()=>{const todo=el('cpTodo');if(todo&&!todo.dataset.ready)refresh()}).observe(document.body,{childList:true,subtree:true});
})();
