import { pool } from "../db/index.js";
import { syncActiveListings, syncShopReceipts } from "../etsy/oauth.js";

let shopsSynced = 0;
let listingCount = 0;
let receiptCount = 0;
const failures = [];

try {
  const result = await pool.query(
    `SELECT s.id, s.name
     FROM shops s
     JOIN etsy_connections c ON c.shop_id = s.id
     JOIN user_accounts u ON u.id = s.owner_user_id
     WHERE s.platform = 'etsy' AND u.active = TRUE AND u.api_paused = FALSE
     ORDER BY s.id`
  );

  console.info(`Daily Etsy sync started for ${result.rowCount} active shop(s).`);
  for (const shop of result.rows) {
    let shopHadFailure = false;
    try {
      const count = await syncActiveListings(shop.id);
      listingCount += count;
      console.info(`Shop ${shop.id}: ${count} active listing(s) refreshed.`);
    } catch (error) {
      shopHadFailure = true;
      failures.push({ shopId: shop.id, kind: "listings", message: error.message });
      console.error(`Shop ${shop.id}: listing refresh failed: ${error.message}`);
    }

    try {
      const count = await syncShopReceipts(shop.id);
      receiptCount += count;
      console.info(`Shop ${shop.id}: ${count} receipt(s) refreshed.`);
    } catch (error) {
      shopHadFailure = true;
      failures.push({ shopId: shop.id, kind: "orders", message: error.message });
      console.error(`Shop ${shop.id}: receipt refresh failed: ${error.message}`);
    }

    if (!shopHadFailure) shopsSynced += 1;
  }

  console.info(JSON.stringify({
    message: "Daily Etsy sync finished.",
    shops: result.rowCount,
    shopsSynced,
    listings: listingCount,
    receipts: receiptCount,
    failures: failures.length,
  }));
  if (failures.length) process.exitCode = 1;
} catch (error) {
  console.error("Daily Etsy sync could not start:", error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
