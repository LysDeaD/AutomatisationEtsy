import { lookupOfficialAliExpressProduct } from "./official-product.js";

export async function lookupSupplierProduct(url, getCredentials, readOfficial = lookupOfficialAliExpressProduct) {
  const credentials = await getCredentials();
  if (!credentials?.appKey || !credentials?.appSecret || !credentials?.accessToken) {
    throw Object.assign(new Error("Connecte AliExpress dans Connexion API avant de consulter un produit."), {code:"not_connected"});
  }
  return readOfficial(url, credentials);
}
