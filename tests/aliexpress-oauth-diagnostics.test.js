import test from "node:test";
import assert from "node:assert/strict";
import { describeAliOAuthStartError } from "../server/aliexpress/oauth-diagnostics.js";

test("identifies missing OAuth migration and database permissions", () => {
  assert.match(describeAliOAuthStartError({code:"42P01"}).error, /026_aliexpress_oauth_states/);
  assert.equal(describeAliOAuthStartError({code:"42501"}).code, "oauth_db_permission");
  assert.equal(describeAliOAuthStartError({code:"23503"}).code, "oauth_account_missing");
});
test("does not expose raw database errors", () => {
  const result = describeAliOAuthStartError({code:"ECONNREFUSED",message:"private connection details"});
  assert.equal(result.code, "oauth_start_unavailable");
  assert.doesNotMatch(result.error, /private connection details/);
});
