import { lookupOfficialAliExpressProduct } from "./official-product.js";

export async function lookupSupplierProduct(url, getCredentials, readOfficial = lookupOfficialAliExpressProduct) {
  const credentials = await getCredentials();
  if (!credentials?.appKey || !credentials?.appSecret || !credentials?.accessToken) {
    throw new Error("Connecte AliExpress dans Connexion API avant de consulter un produit.");
  }
  return readOfficial(url, credentials);
}
