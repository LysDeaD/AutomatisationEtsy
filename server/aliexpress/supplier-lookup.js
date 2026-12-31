import { AliExpressPageError } from "./page-metadata.js";
import { lookupAliExpressProduct } from "./product.js";
import { lookupOfficialAliExpressProduct } from "./official-product.js";

// The page reader remains the default. Use an already authorized account only
// when the page cannot supply a useful product record.
export async function lookupSupplierProduct(url, getCredentials, {
  readPage = lookupAliExpressProduct,
  readOfficial = lookupOfficialAliExpressProduct,
} = {}) {
  let partial = null, pageError = null;
  try {
    const page = await readPage(url);
    if (!page.warning || (page.price !== null && page.name)) return page;
    partial = page;
  } catch (error) {
    if (!(error instanceof AliExpressPageError)) throw error;
    pageError = error;
  }

  let credentials;
  try { credentials = await getCredentials(); }
  catch {
    if (partial) return partial;
    throw new AliExpressPageError("connection_unavailable", "La page est inaccessible et la connexion AliExpress enregistrée ne peut pas être lue.");
  }
  if (!credentials?.appKey || !credentials?.appSecret || !credentials?.accessToken) {
    if (partial) return partial;
    throw new AliExpressPageError(pageError?.code || "no_product",
      (pageError?.message || "La page AliExpress est inaccessible.") +
      " Pour tenter l’import officiel, autorise ton compte dans Connexion API → AliExpress.");
  }
  try {
    return await readOfficial(url, credentials);
  } catch {
    console.warn("AliExpress official product lookup failed");
    if (partial) return {...partial, warning:partial.warning + " La connexion officielle n’a pas pu compléter la fiche."};
    throw new AliExpressPageError("official_failed",
      "La page est inaccessible et l’API officielle n’a pas renvoyé la fiche. Vérifie l’autorisation AliExpress et les droits Dropshipping de ton application.");
  }
}
