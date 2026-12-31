const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

export async function openAliOrderDialog(shopId, orderId, onChange) {
  const base = "/api/shops/" + shopId + "/orders/" + orderId + "/aliexpress";
  const dialog = document.createElement("dialog");
  dialog.className = "ali-order-dialog";
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove(), {once:true});
  const request = async (path = "", data) => {
    const response = await fetch(base + path, data === undefined ? {} : {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "Opération AliExpress impossible.");
    return result;
  };
  let lines = [], selected = 0, variantsLoaded = false;
  const message = (text, bad = false) => {
    const el = dialog.querySelector("[data-ali-message]");
    if (el) { el.textContent = text; el.className = bad ? "ali-error" : "note"; }
  };
  const field = (label, name, extra = "") => '<label>' + label + '<input class="input-mini" name="' + name + '" maxlength="200" ' + extra + '></label>';
  function render() {
    variantsLoaded = false;
    const line = lines[selected];
    dialog.innerHTML = '<header><h2>Commandes AliExpress</h2><button type="button" class="btn small" data-close>Fermer</button></header>' +
      '<p class="note">Chaque ligne Etsy est commandée séparément chez le fournisseur sélectionné.</p>' +
      (line ? '<label>Article Etsy<select class="input-mini" data-line>' + lines.map((item,i) =>
        '<option value="' + i + '"' + (i===selected?' selected':'') + '>' + esc(item.name) + ' · ' + item.quantity + ' unité(s)</option>').join("") + '</select></label>' +
        '<p><b>Fournisseur</b> · ' + esc(line.supplier || "Non sélectionné") + '</p>' +
        (line.productId ? '<a href="https://www.aliexpress.com/item/' + esc(line.productId) + '.html" target="_blank" rel="noopener noreferrer">Voir le produit AliExpress ↗</a>' : '<p class="ali-error">Associe un fournisseur avec un lien AliExpress à ce produit.</p>') +
        (line.state === "linked" ? linked(line) : pending(line) ? uncertain(line) : create(line)) : '<p>Aucune ligne Etsy disponible. Synchronise les commandes Etsy.</p>') +
      '<p data-ali-message role="status" class="note"></p>';
  }
  function pending(line) { return line.state === "pending" || line.state === "uncertain"; }
  function linked(line) {
    return '<section><h3>Commandes liées</h3>' + line.externalIds.map(id => {
      const snap = line.snapshots.find(s => s.id === id);
      return '<p><b>AliExpress #' + esc(id) + '</b>' + (snap ? ' · ' + esc(snap.status || "Statut indisponible") +
        (snap.logisticsStatus ? ' · ' + esc(snap.logisticsStatus) : '') +
        (snap.amount != null ? ' · ' + esc(snap.amount) + ' ' + esc(snap.currency) : '') +
        (snap.shipments || []).map(s => '<br>Suivi : ' + esc(s.trackingCode) + ' · ' + esc(s.service)).join("") : '') + '</p>';
    }).join("") + '<button type="button" class="btn" data-action="sync">Actualiser depuis AliExpress</button><p class="note">Le suivi Etsy reste à envoyer depuis la commande Etsy.</p></section>';
  }
  function linkForm() {
    return '<form data-form="link"><h3>Associer une commande existante</h3>' +
      field("Numéros AliExpress séparés par des virgules", "ids", "required") +
      '<button class="btn" type="submit">Vérifier et associer</button></form>';
  }
  function uncertain() {
    return '<p class="ali-error">Le résultat de la tentative est incertain. Vérifie ton compte AliExpress avant toute nouvelle commande.</p>' +
      linkForm() + '<button type="button" class="btn" data-action="reset">J’ai vérifié : aucune commande créée</button>';
  }
  function create(line) {
    if (!line.productId) return "";
    const legacy = line.legacyReference || line.orderStatus !== "received";
    return (legacy ? '<p class="note">Cette commande est déjà marquée traitée. Associe son numéro AliExpress pour éviter un doublon.</p>' :
      '<form data-form="place"><h3>Adresse de livraison</h3>' +
      field("Nom du destinataire","name","required") + field("Adresse","address","required") +
      field("Complément","address2") + '<div class="ali-order-grid">' +
      field("Ville","city","required") + field("Code postal","zip","required") +
      field("Province ou région","province") + field("Téléphone","phone",'required type="tel"') + '</div>' +
      field("Pays, code ISO à 2 lettres","country",'required pattern="[A-Za-z]{2}" maxlength="2" placeholder="FR"') +
      '<button type="button" class="btn small" data-action="variants">Charger les variantes pour ce pays</button>' +
      '<label>Variante AliExpress<select class="input-mini" name="sku" required disabled><option value="">Charge les variantes</option></select></label>' +
      field("Pays de départ, code ISO","origin",'required pattern="[A-Za-z]{2}" maxlength="2" placeholder="CN"') +
      '<button type="button" class="btn small" data-action="freight">Consulter les frais de livraison</button>' +
      '<label>Service de livraison<select class="input-mini" name="shippingService" required><option value="">Consulte les frais</option></select></label>' +
      '<label><input type="checkbox" name="confirm" required> Je confirme le produit, la quantité et l’adresse, et souhaite créer cette commande sur AliExpress.</label>' +
      '<p class="note">La création peut nécessiter un paiement sur AliExpress. Vérifie le prix final et les frais avant de payer.</p>' +
      '<button class="btn primary" type="submit" disabled>Créer la commande AliExpress</button></form>') + linkForm();
  }
  dialog.addEventListener("click", async event => {
    if (event.target.closest("[data-close]")) { dialog.close(); return; }
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (!action) return;
    const button = event.target.closest("button"), line = lines[selected];
    button.disabled = true;
    try {
      if (action === "freight") {
        const form = dialog.querySelector('[data-form="place"]');
        const country = form.elements.country.value.trim().toUpperCase(), origin = form.elements.origin.value.trim().toUpperCase();
        const {freight} = await request("/freight",{transactionId:line.transactionId,country,origin});
        const select = form.elements.shippingService;
        select.innerHTML = '<option value="">Choisir un service</option>' + freight.map(f => '<option value="' + esc(f.service) + '">' + esc(f.service) + ' · ' + esc(f.amount ?? "—") + ' ' + esc(f.currency || "") + ' · ' + esc(f.estimatedDelivery || "") + '</option>').join("");
        if (!freight.length) throw Error("Aucun service de livraison renvoyé pour ces pays.");
        message("Frais de livraison obtenus via AliExpress.");
        return;
      }
      if (action === "variants") {
        const form = dialog.querySelector('[data-form="place"]');
        const country = form.elements.country.value.trim().toUpperCase();
        if (!/^[A-Z]{2}$/.test(country)) throw Error("Indique un code pays à deux lettres.");
        const {variants} = await request("/options",{transactionId:line.transactionId,country});
        const select = form.elements.sku;
        const valid = variants.filter(v => /^\d+:\d+(?:;\d+:\d+)*$/.test(v.skuAttr || ""));
        const noOptions = !variants.some(v => v.options?.length);
        select.innerHTML = '<option value="">Choisir une variante</option>' +
          (noOptions ? '<option value="__default">Sans variante</option>' : '') +
          valid.map(v => '<option value="' + esc(v.skuAttr) + '">' +
            esc((v.options || []).map(o => o.name + " : " + o.value).join(" / ") || v.skuAttr) +
            ' · ' + esc(v.price ?? "—") + ' ' + esc(v.currency || "") + '</option>').join("");
        if (!noOptions && !valid.length) throw Error("AliExpress ne fournit pas de variante utilisable pour ce pays.");
        select.disabled = false;
        variantsLoaded = true;
        form.querySelector('[type="submit"]').disabled = false;
        message("Variantes actualisées depuis AliExpress.");
        return;
      }
      if (action === "reset" && !confirm("As-tu vérifié dans ton compte AliExpress qu’aucune commande n’a été créée ?")) return;
      await request("/" + action, action === "reset" ? {transactionId:line.transactionId,verifiedNoOrder:true} : {transactionId:line.transactionId});
      await refresh();
    } catch (error) { message(error.message,true); }
    finally { button.disabled = false; }
  });
  dialog.addEventListener("change", event => {
    if (event.target.matches("[data-line]")) { selected = Number(event.target.value); render(); }
    if (event.target.name === "country" || event.target.name === "origin") {
      variantsLoaded = false;
      const form = dialog.querySelector('[data-form="place"]');
      if (form) { form.elements.sku.disabled = true; form.elements.shippingService.innerHTML = '<option value="">Consulte les frais</option>'; form.querySelector('[type="submit"]').disabled = true; }
    }
  });
  async function refresh() { lines = await request(); render(); await onChange(); }
  dialog.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target, values = Object.fromEntries(new FormData(form)), line = lines[selected];
    const button = form.querySelector('[type="submit"]');
    if (form.dataset.form === "place" && (!variantsLoaded || !values.confirm ||
        !confirm("Créer cette commande sur AliExpress pour " + line.quantity + " unité(s) ?"))) return;
    button.disabled = true;
    try {
      if (form.dataset.form === "link") await request("/link",{transactionId:line.transactionId,ids:values.ids});
      else {
        const address = {};
        for (const key of ["name","address","address2","city","province","zip","country","phone"]) address[key] = values[key];
        await request("/place",{transactionId:line.transactionId,confirmed:true,address,
          skuAttr:values.sku === "__default" ? "" : values.sku,shippingService:values.shippingService,origin:values.origin.toUpperCase()});
      }
      await refresh();
      message("Opération enregistrée.");
    } catch (error) {
      message(error.message,true);
      if (form.dataset.form === "place") {
        // Reload the state before allowing any further attempt.
        try { await refresh(); message(error.message,true); } catch {}
      }
    } finally { button.disabled = false; }
  });
  dialog.innerHTML = '<p>Chargement des lignes AliExpress…</p><button type="button" data-close>Fermer</button>';
  dialog.showModal();
  try { await refresh(); } catch (error) {
    dialog.innerHTML = '<p class="ali-error">' + esc(error.message) + '</p><button type="button" data-close>Fermer</button>';
  }
}
