// Application credentials are shared. Access and refresh tokens belong to each user.
export function getAliExpressAppConfig(env = process.env) {
  const appKey = String(env.ALIEXPRESS_APP_KEY || "").trim();
  const appSecret = String(env.ALIEXPRESS_APP_SECRET || "").trim();
  const redirectUri = String(env.ALIEXPRESS_REDIRECT_URI || "").trim();
  if (!appKey || !appSecret || !redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    if (url.protocol !== "https:" || url.username || url.password || url.hash ||
        url.pathname !== "/api/integrations/aliexpress/callback" || url.search) return null;
  } catch { return null; }
  return { appKey, appSecret, redirectUri };
}

export function userAliExpressTokens(record, app) {
  if (!record || !app || record.appKey !== app.appKey || !record.accessToken) return null;
  return {
    accessToken: record.accessToken, refreshToken: record.refreshToken || null,
    expiresAt: record.expiresAt || null, refreshExpiresAt: record.refreshExpiresAt || null,
    sellerId: record.sellerId || null, account: record.account || null
  };
}

export function sanitizeAliExpressRecord(record) {
  const keys = ["appKey", "accessToken", "refreshToken", "expiresAt", "refreshExpiresAt", "sellerId", "account"];
  return Object.fromEntries(keys.filter(key => record[key] != null).map(key => [key, record[key]]));
}
