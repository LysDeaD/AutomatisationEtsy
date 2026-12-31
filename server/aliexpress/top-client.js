import { createHmac } from "node:crypto";

export class AliExpressApiError extends Error {
  constructor(message, { uncertain = false } = {}) {
    super(message);
    this.uncertain = uncertain;
  }
}

// TOP REST API signs the sorted parameters with HMAC-MD5.
export async function callAliExpress(method, values, credentials, fetchPage = fetch) {
  if (!credentials?.appKey || !credentials?.appSecret || !credentials?.accessToken) {
    throw new AliExpressApiError("Connecte AliExpress dans Connexion API.");
  }
  const params = {
    app_key: credentials.appKey, format: "json", method,
    session: credentials.accessToken, sign_method: "hmac",
    timestamp: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19).replace("T", " "),
    v: "2.0", ...values
  };
  const data = Object.keys(params).sort().map(key => key + params[key]).join("");
  params.sign = createHmac("md5", credentials.appSecret).update(data, "utf8").digest("hex").toUpperCase();
  let response, body;
  try {
    response = await fetchPage("https://eco.taobao.com/router/rest", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8", Accept: "application/json" },
      body: new URLSearchParams(params), redirect: "error", signal: AbortSignal.timeout(20000)
    });
    body = JSON.parse(await response.text(), (_key, value, context) => Number.isInteger(value) && !Number.isSafeInteger(value) && context?.source ? context.source : value);
  } catch {
    throw new AliExpressApiError("AliExpress ne répond pas. Vérifie le résultat avant de relancer une commande.", { uncertain: true });
  }
  if (!response.ok) throw new AliExpressApiError("AliExpress HTTP " + response.status, { uncertain: true });
  if (body.error_response) {
    throw new AliExpressApiError("AliExpress : " + String(body.error_response.sub_msg || body.error_response.msg || "requête refusée").slice(0, 350));
  }
  const key = method.replaceAll(".", "_") + "_response";
  if (!body[key]) throw new AliExpressApiError("Réponse AliExpress inattendue.", { uncertain: true });
  return body[key];
}
