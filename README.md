# Automatisation Etsy

Dashboard HTML/CSS/JavaScript with a Node.js/Express backend and Neon PostgreSQL database.

## Run locally

1. Install Node.js (LTS).
2. In this directory run `npm install`.
3. Set `DATABASE_URL`, `ADMIN_PASSWORD`, and `AUTH_SECRET` in the environment.
4. Run `npm start` and open `http://localhost:3000`.

Generate `AUTH_SECRET` with Node.js using `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

## Neon schema

Run `server/db/migrations/001_initial_schema.sql` in the Neon SQL Editor once.

## Connected screen

After administrator login, the dashboard loads the real shops and products from Neon. If there are no shops yet, it offers a form to create the first one. In the Products screen, add, edit, and delete operations are saved through the protected API.

The other dashboard sections still use demonstration data. Supplier, order, and automation persistence will be connected in later steps.

## Render environment

Set `DATABASE_URL` to the Neon pooled connection string. Set `ADMIN_PASSWORD` to a unique administrator password. Set `AUTH_SECRET` to the generated random value. Keep all three out of GitHub and browser-side code.
## Etsy OAuth setup

Register this exact callback URL in the Etsy Developer Portal:

`https://automatisation-etsy.onrender.com/api/etsy/callback`

Then add `ETSY_KEYSTRING`, `ETSY_SHARED_SECRET`, and `ETSY_REDIRECT_URI` in Render. Generate `ETSY_TOKEN_ENCRYPTION_KEY` with Node.js using `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Run `server/db/migrations/002_etsy_oauth.sql` in Neon after migration 001. The Etsy connect button requests read-only shop, listing, and transaction scopes.
