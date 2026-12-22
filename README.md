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

## API starter routes

After administrator login, the protected API supports:

- `GET /api/shops` to list shops.
- `POST /api/shops` with `{ "name": "My Etsy shop", "platform": "etsy" }` to create one.
- `GET /api/shops/:shopId/products` to list products.
- `POST /api/shops/:shopId/products` to create a product with `name`, `salePrice`, and optional sales/demand/competition values.
- `PUT` and `DELETE /api/shops/:shopId/products/:productId` to update or remove one.

The browser dashboard still uses demonstration data; these routes are the backend foundation for the next UI integration step.

## Render environment

Set `DATABASE_URL` to the Neon pooled connection string. Set `ADMIN_PASSWORD` to a unique administrator password. Set `AUTH_SECRET` to the generated random value. Keep all three out of GitHub and browser-side code.
