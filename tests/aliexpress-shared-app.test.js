import test from "node:test";
import assert from "node:assert/strict";
import { getAliExpressAppConfig, userAliExpressTokens, sanitizeAliExpressRecord } from "../server/aliexpress/app-config.js";

const env = { ALIEXPRESS_APP_KEY:"shared-key", ALIEXPRESS_APP_SECRET:"shared-secret",
  ALIEXPRESS_REDIRECT_URI:"https://example.com/api/integrations/aliexpress/callback" };
test("requires a complete HTTPS application configuration", () => {
  assert.equal(getAliExpressAppConfig({}), null);
  assert.equal(getAliExpressAppConfig({...env, ALIEXPRESS_REDIRECT_URI:"http://example.com/api/integrations/aliexpress/callback"}), null);
  assert.equal(getAliExpressAppConfig({...env, ALIEXPRESS_REDIRECT_URI:"https://example.com/wrong"}), null);
  assert.equal(getAliExpressAppConfig(env).appKey, "shared-key");
});
test("isolates user tokens and rejects tokens from another application", () => {
  const app = getAliExpressAppConfig(env);
  const old = {appKey:"shared-key",appSecret:"old-secret",accessToken:"user-a",refreshToken:"refresh-a"};
  assert.equal(userAliExpressTokens(old, app).accessToken, "user-a");
  assert.equal(userAliExpressTokens(old, {...app,appKey:"other"}), null);
  assert.equal(userAliExpressTokens({appKey:"shared-key"}, app), null);
  assert.equal(userAliExpressTokens({...old,accessToken:"user-b"}, app).accessToken, "user-b");
  assert.equal("appSecret" in sanitizeAliExpressRecord(old), false);
  assert.equal("appSecret" in userAliExpressTokens(old, app), false);
});
