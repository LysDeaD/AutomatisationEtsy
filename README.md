# Automatisation Etsy

Dashboard HTML/CSS/JavaScript with a Node.js/Express backend and Neon PostgreSQL database.

## Run locally

1. Install Node.js (LTS).
2. In this directory run `npm install`.
3. Set `DATABASE_URL`, `ADMIN_PASSWORD`, and `AUTH_SECRET` in the environment.
4. Run `npm start` and open `http://localhost:3000`.

Generate `AUTH_SECRET` with Node.js using `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

## Neon schema

Run migrations in order: `server/db/migrations/001_initial_schema.sql`, `002_etsy_oauth.sql`, `003_etsy_listings.sql`, `004_supplier_simulation.sql`, `005_user_accounts.sql`, `006_shop_ownership.sql`, `007_user_integrations.sql`, `008_supplier_market_data.sql`, `009_etsy_sales_by_listing.sql`, then `010_etsy_views_audit.sql`.

Migration `005_user_accounts.sql` creates the user-account table and adds an optional owner reference to shops. Existing shops remain unassigned until the account migration step assigns them. Do not remove the legacy admin login yet; multi-user login and ownership checks are introduced in following steps.

Migration `006_shop_ownership.sql` assigns all currently unowned shops to the first user account and makes ownership mandatory. Run it after creating your first account and before deploying owner checks. Etsy OAuth and shop API routes then restrict shops and syncs to the logged-in owner.

Migration `009_etsy_sales_by_listing.sql` stores Etsy receipt transaction quantities by listing so product sales counts can be refreshed without double counting on repeated syncs.

Migration `010_etsy_views_audit.sql` stores Etsy listing view totals and account events such as account creation, successful login, and logout. Run it before using the product view counts or the administration audit log.

## Etsy connection and listing sync

Register this exact callback URL in the Etsy Developer Portal:

`https://automatisation-etsy.onrender.com/api/etsy/callback`

Set `ETSY_KEYSTRING`, `ETSY_SHARED_SECRET`, and `ETSY_REDIRECT_URI` in Render. Generate `ETSY_TOKEN_ENCRYPTION_KEY` with Node.js using `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. After authorizing Etsy, use **Synchroniser Etsy** to import active listings into Neon. The integration requests read-only shop and listing scopes. Etsy tokens are encrypted before storage.

## Connected screen

After administrator login, the dashboard loads shops, products, and imported orders from Neon. Product add/edit/delete operations affect Neon only; they do not publish changes to Etsy. Other dashboard sections still use demonstration data. Order import is read-only and does not place supplier orders.

## Render environment

Set `DATABASE_URL` to the Neon pooled connection string, `ADMIN_PASSWORD` to a unique administrator password, and `AUTH_SECRET` to a random secret of at least 32 characters. Keep all secrets out of GitHub and browser-side code.

## Etsy orders

Order synchronization uses the Etsy `transactions_r` permission. If the current Etsy connection lacks it, click **Autoriser les commandes Etsy** and accept the additional read-only permission. Use **Synchroniser commandes** to import receipt ID, customer name when supplied, status, and total into Neon.

## Supplier records

Supplier records are stored in Neon. In the supplier form, paste an AliExpress product URL and click **Récupérer les infos AliExpress** to prefill the seller, lowest returned SKU price, first image, and delivery estimate. Check the exact variant, shipping price, and destination before saving. AliExpress does not provide our dispute-rate field through this lookup, so that remains manual. This lookup does not place orders.

AliExpress credentials are stored per user in Neon encrypted with AES-256-GCM. Set `USER_SECRETS_ENCRYPTION_KEY` in Render to 32 random bytes encoded as base64url; keep it separate from Etsy's key. If a user has not configured credentials, lookup returns clearly labelled fictional sample prices and delivery times for Germany (`DE`), United States (`US`), France (`FR`), Brazil (`BR`), and South Korea (`KR`). Run migrations `004_supplier_simulation.sql` and `007_user_integrations.sql`. The authenticated supplier lookup decrypts only that user's credentials in server memory. API errors do not silently become simulation results.
