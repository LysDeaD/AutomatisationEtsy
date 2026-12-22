import pg from "pg";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

export async function checkDatabase() {
  const result = await pool.query("SELECT current_database() AS database, NOW() AS checked_at");
  return result.rows[0];
}
