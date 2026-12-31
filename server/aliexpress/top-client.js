import { createHmac } from "node:crypto";

export class AliExpressApiError extends Error {
  constructor(message, { uncertain = false, code = "aliexpress_api_error" } = {}) {
    super(message);
    this.uncertain = uncertain;
    this.code = code;
  }
}

export function signAliExpressRequest(params, secret) {
  const data = Object.keys(params).filter(key => key !== "sign").sort()
    .map(key => key + params[key]).join("");
  return createHmac("sha256", secret).update(data, "utf8").digest("hex").toUpperCase();
}

function apiError(error) {
  const message = String(error.sub_msg || error.msg || "requête refusée").slice(0, 350);
  const detail = [error.code, error.sub_code, error.msg, error.sub_msg].join(" ");
  if (/invalid[\s_-]*app[\s_-]*key|invalidappkey|(?:^|\s)29(?:\s|$)/i.test(detail)) {
    return new AliExpressApiError("AliExpress refuse l’App Key. Vérifie ALIEXPRESS_APP_KEY dans Render, l’environnement de l’application et ses droits Dropshipping.", {code:"invalid_app_key"});
  }
  if (/invalid[\s_-]*(?:access[\s_-]*)?(?:token|session)|session[\s_-]*expired/i.test(detail)) {
    return new AliExpressApiError("AliExpress refuse le jeton. Déconnecte puis autorise à nouveau ton compte dans Connexion API.", {code:"invalid_session"});
  }
  return new AliExpressApiError("AliExpress : " + message);
}

// AliExpress Open Platform regional gateway. TOP signs sorted, unencoded
// parameter names and values with HMAC-SHA256. OP OAuth uses a separate signer.
export async function callAliExpress(method, values, credentials, fetchPage = fetch) {
  if (!credentials?.appKey || !credentials?.appSecret || !credentials?.accessToken) {
    throw new AliExpressApiError("Connecte AliExpress dans Connexion API.", {code:"not_connected"});
  }
  const params = {
    ...values, app_key: credentials.appKey, format: "json", method,
    session: credentials.accessToken, sign_method: "sha256", timestamp: String(Date.now()), v: "2.0"
  };
  params.sign = signAliExpressRequest(params, credentials.appSecret);
  const endpoint = new URL("https://api-sg.aliexpress.com/sync");
  const encoded = new URLSearchParams(params);
  // Order placement contains delivery addresses. Keep its data out of URLs.
  const mutation = method === "aliexpress.trade.buy.placeorder";
  if (!mutation) endpoint.search = encoded.toString();
  let response, body;
  try {
    response = await fetchPage(endpoint.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8", Accept: "application/json" },
      ...(mutation ? {body:encoded} : {}),
      redirect: "error", signal: AbortSignal.timeout(20000)
    });
    body = JSON.parse(await response.text(), (_key, value, context) =>
      Number.isInteger(value) && !Number.isSafeInteger(value) && context?.source ? context.source : value);
  } catch {
    throw new AliExpressApiError(mutation
      ? "AliExpress ne répond pas. Vérifie le résultat avant de relancer une commande."
      : "Impossible de joindre l’API AliExpress.", {uncertain:mutation, code:"network_error"});
  }
  if (body.error_response) throw apiError(body.error_response);
  if (!response.ok) throw new AliExpressApiError("AliExpress HTTP " + response.status, {uncertain:mutation, code:"http_error"});
  const key = method.replaceAll(".", "_") + "_response";
  if (!body[key]) throw new AliExpressApiError("Réponse AliExpress inattendue.", {uncertain:mutation, code:"unexpected_response"});
  return body[key];
}
