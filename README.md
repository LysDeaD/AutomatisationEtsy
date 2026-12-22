# Automatisation Etsy

Dashboard HTML/CSS/JavaScript with a Node.js/Express backend and Neon PostgreSQL database.

## Run locally

1. Install Node.js (LTS).
2. In this directory run `npm install`.
3. Set `DATABASE_URL`, `ADMIN_PASSWORD`, and `AUTH_SECRET` in the environment.
4. Run `npm start` and open `http://localhost:3000`.

Generate `AUTH_SECRET` with Node.js using `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

## Neon schema

Run migrations in order: `server/db/migrations/001_initial_schema.sql`, `002_etsy_oauth.sql`, then `003_etsy_listings.sql`.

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

Supplier records are entered manually for each imported product and stored in Neon. The dashboard can save the supplier name, AliExpress link, item and shipping prices, delivery estimate, dispute rate, and selected supplier. This does not connect to AliExpress or place orders automatically.
