export function extractAliExpressProductId(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error("Colle un lien produit AliExpress valide."); }
  if (url.protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*aliexpress\.(?:com|us|ru|es|fr|it|de|nl|pl|pt|tr|kr|jp|br|mx|au|ca|co\.uk)$/i.test(url.hostname)) {
    throw new Error("Le lien doit être une adresse HTTPS d’AliExpress.");
  }
  const id = url.pathname.match(/\/item\/(\d{8,24})(?:\.html)?(?:\/|$)/i)?.[1]
    || url.searchParams.get("productId") || url.searchParams.get("product_id");
  if (!id || !/^\d{8,24}$/.test(id)) throw new Error("Identifiant produit introuvable dans ce lien.");
  return id;
}
