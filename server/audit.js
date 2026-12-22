import { pool } from "./db/index.js";

export async function logUserAction(userId, action, shopId = null) {
  try {
    await pool.query(
      "INSERT INTO user_audit_log(user_account_id,shop_id,action) VALUES($1,$2,$3)",
      [userId, shopId, String(action).slice(0, 1000)]
    );
  } catch (error) {
    console.error("Audit write failed:", error.message);
  }
}
