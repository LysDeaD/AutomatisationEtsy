// Expose actionable messages without leaking database credentials or OAuth secrets.
export function describeAliOAuthStartError(error) {
  const code = String(error?.code || "");
  if (code === "42P01") return {
    code: "oauth_migration_missing",
    error: "La table OAuth AliExpress manque dans Neon. Exécute la migration 026_aliexpress_oauth_states.sql, puis réessaie."
  };
  if (code === "42501") return {
    code: "oauth_db_permission",
    error: "Neon refuse l’accès à la table OAuth AliExpress. Vérifie les droits de DATABASE_URL sur cette table."
  };
  if (code === "23503") return {
    code: "oauth_account_missing",
    error: "Ce compte est introuvable dans Neon. Déconnecte-toi puis reconnecte-toi au site."
  };
  return {
    code: "oauth_start_unavailable",
    error: "Impossible de démarrer l’autorisation AliExpress. Vérifie la connexion Neon et les logs Render (OAuth start)."
  };
}
