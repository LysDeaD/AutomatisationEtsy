import { pool } from "./db/index.js";
import { decryptSecret, encryptSecret } from "./secrets.js";

const allowedEvents = new Set(["orders", "stock", "listings", "shipments", "errors", "supplier_prices"]);
const eventLabels = {
  orders: "📦 Commandes", shipments: "🚚 Expéditions", stock: "📦 Stock",
  listings: "🏷️ Annonces", errors: "⚠️ Erreurs", supplier_prices: "💶 Prix fournisseurs", test: "🔔 Test"
};

export function buildDiscordEmbed(event, input = {}) {
  const title = String(input.title || "Alerte boutique").slice(0, 256);
  const description = String(input.description || "").trim().slice(0, 3000);
  let remaining = 6000 - title.length - description.length - 100;
  const fields = [];
  for (const field of (Array.isArray(input.fields) ? input.fields : []).slice(0, 20)) {
    const name = String(field.name || "Détail").trim().slice(0, 256) || "Détail";
    const value = String(field.value ?? "").trim().slice(0, Math.min(1024, remaining - name.length));
    if (remaining <= name.length || !value) continue;
    fields.push({ name, value, inline: Boolean(field.inline) && name.length + value.length <= 90 });
    remaining -= name.length + value.length;
  }
  return {
    author: { name: eventLabels[event] || "Boutique" }, title,
    ...(description ? { description } : {}), ...(fields.length ? { fields } : {}),
    color: Number.isInteger(input.color) ? input.color : 0x5865f2,
    timestamp: new Date().toISOString(), footer: { text: "Automatisation Etsy" }
  };
}

export function parseDiscordWebhookUrl(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return null; }
  if (url.protocol !== "https:" || url.port || !["discord.com", "discordapp.com"].includes(url.hostname) || !/^\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+\/?$/.test(url.pathname)) return null;
  url.searchParams.delete("wait");
  return url;
}

export function normalizeDiscordAlertSettings(value = {}) {
  const requested = value.events && typeof value.events === "object" ? value.events : {};
  const rawUsers = Array.isArray(value.mentionUsers) ? value.mentionUsers : [];
  const mentionUsers = rawUsers.slice(0, 3).map(item => {
    const id = String(item || "").trim();
    return /^\d{17,20}$/.test(id) ? id : "";
  });
  const mentionRole = /^\d{17,20}$/.test(String(value.mentionRole || "").trim()) ? String(value.mentionRole).trim() : "";
  const requestedMentions = value.eventMentions && typeof value.eventMentions === "object" ? value.eventMentions : {};
  const eventMentions = Object.fromEntries([...allowedEvents].map(event => {
    const raw = requestedMentions[event];
    const legacyChoice = typeof raw === "string" ? raw : "";
    const users = typeof raw === "object" && raw ? raw.users === true : legacyChoice.startsWith("user:");
    const role = typeof raw === "object" && raw ? raw.role === true : legacyChoice === "role";
    return [event, { users: users && mentionUsers.some(Boolean), role: role && Boolean(mentionRole) }];
  }));
  return {
    enabled: value.enabled === true,
    events: Object.fromEntries([...allowedEvents].map(event => [event, requested[event] !== false])),
    mentionUsers,
    mentionRole,
    mentionUsersEnabled: value.mentionUsersEnabled === true || mentionUsers.some(Boolean),
    mentionRoleEnabled: value.mentionRoleEnabled === true || Boolean(mentionRole),
    eventMentions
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
  return { enabled: config.enabled, events: config.events, mentionUsers: config.mentionUsers, mentionRole: config.mentionRole, mentionUsersEnabled: config.mentionUsersEnabled, mentionRoleEnabled: config.mentionRoleEnabled, eventMentions: config.eventMentions };
}

export async function sendDiscordAlert(userId, event, input) {
  if (!allowedEvents.has(event)) return false;
  try {
    const config = await getDiscordAlertConfig(userId);
    if (!config?.enabled || config.events[event] === false) return false;
    const webhook = new URL(config.webhookUrl);
    const mentionChoice = config.eventMentions[event] || { users: false, role: false };
    const userIds = mentionChoice.users ? config.mentionUsers.filter(Boolean) : [];
    const roleId = mentionChoice.role ? config.mentionRole : "";
    const mentionTokens = [...userIds.map(id => `<@${id}>`), ...(roleId ? [`<@&${roleId}>`] : [])];
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(mentionTokens.length ? { content: mentionTokens.join(" "), allowed_mentions: { parse: [], users: userIds, roles: roleId ? [roleId] : [] } } : { allowed_mentions: { parse: [] } }),
        embeds: [buildDiscordEmbed(event, input)]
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
