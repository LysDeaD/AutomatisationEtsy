import { pool } from "./db/index.js";
import { decryptSecret, encryptSecret } from "./secrets.js";

const allowedEvents = new Set(["orders", "stock", "listings", "shipments", "errors"]);

export function parseDiscordWebhookUrl(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return null; }
  if (url.protocol !== "https:" || url.port || !["discord.com", "discordapp.com"].includes(url.hostname) || !/^\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+\/?$/.test(url.pathname)) return null;
  url.searchParams.delete("wait");
  return url;
}

export function normalizeDiscordAlertSettings(value = {}) {
  const requested = value.events && typeof value.events === "object" ? value.events : {};
  return {
    enabled: value.enabled === true,
    events: Object.fromEntries([...allowedEvents].map(event => [event, requested[event] !== false]))
  };
}

export async function getDiscordAlertConfig(userId) {
  const result = await pool.query("SELECT credentials_encrypted FROM user_integrations WHERE user_account_id=$1 AND provider='discord'", [userId]);
  if (!result.rowCount) return null;
  const config = JSON.parse(decryptSecret(result.rows[0].credentials_encrypted));
  const webhookUrl = parseDiscordWebhookUrl(config.webhookUrl);
  if (!webhookUrl) throw new Error("Le webhook Discord enregistré est invalide.");
  return { webhookUrl, ...normalizeDiscordAlertSettings(config) };
}

export async function saveDiscordAlertConfig(userId, webhookUrl, settings) {
  const existing = webhookUrl ? null : await getDiscordAlertConfig(userId);
  const parsedUrl = webhookUrl ? parseDiscordWebhookUrl(webhookUrl) : existing?.webhookUrl;
  if (!parsedUrl) throw new Error("Indique une URL complète de webhook Discord.");
  const config = { webhookUrl: parsedUrl.toString(), ...normalizeDiscordAlertSettings(settings) };
  const encrypted = encryptSecret(JSON.stringify(config));
  await pool.query(`INSERT INTO user_integrations(user_account_id,provider,credentials_encrypted)
    VALUES($1,'discord',$2) ON CONFLICT(user_account_id,provider)
    DO UPDATE SET credentials_encrypted=EXCLUDED.credentials_encrypted,updated_at=NOW()`, [userId, encrypted]);
  return { enabled: config.enabled, events: config.events };
}

export async function sendDiscordAlert(userId, event, input) {
  if (!allowedEvents.has(event)) return false;
  try {
    const config = await getDiscordAlertConfig(userId);
    if (!config?.enabled || config.events[event] === false) return false;
    const webhook = new URL(config.webhookUrl);
    const fields = (Array.isArray(input.fields) ? input.fields : []).slice(0, 20).map(field => ({
      name: String(field.name || "Détail").slice(0, 256),
      value: String(field.value ?? "—").slice(0, 1024),
      inline: Boolean(field.inline)
    }));
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        allowed_mentions: { parse: [] },
        embeds: [{
          title: String(input.title || "Alerte boutique").slice(0, 256),
          description: String(input.description || "").slice(0, 4096),
          color: Number.isInteger(input.color) ? input.color : 0x5865f2,
          timestamp: new Date().toISOString(),
          fields,
          footer: { text: "Automatisation Etsy" }
        }]
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8_000)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("Discord alert delivery failed:", response.status, detail.slice(0, 300));
      return false;
    }
    return true;
  } catch (error) {
    console.error("Discord alert delivery failed:", error.message);
    return false;
  }
}
