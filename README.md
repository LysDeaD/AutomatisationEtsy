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

## Render environment

Set `DATABASE_URL` to the Neon pooled connection string. Set `ADMIN_PASSWORD` to a unique administrator password. Set `AUTH_SECRET` to the generated random value. Keep all three out of GitHub and browser-side code.
