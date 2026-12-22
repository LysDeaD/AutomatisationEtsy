# Automatisation Etsy

Dashboard HTML/CSS/JavaScript with a Node.js/Express backend and Neon PostgreSQL database.

## Run locally

1. Install Node.js (LTS).
2. In this directory run `npm install`.
3. Set `DATABASE_URL` in the environment.
4. Run `npm start` and open `http://localhost:3000`.

## Neon schema

Open the Neon SQL Editor for the project and run `server/db/migrations/001_initial_schema.sql` once. It creates empty tables for shops, products, suppliers, orders, disputes, automation rules, shop settings, and activity history. It does not import the dashboard's fictional demo data.

Render reads `DATABASE_URL` from the service's environment. Keep the connection string out of GitHub and browser-side code.
