# Automatisation Etsy

Dashboard HTML/CSS/JavaScript with a Node.js/Express backend and Neon PostgreSQL database.

## Run locally

1. Install Node.js (LTS).
2. In this directory run `npm install`.
3. Set `DATABASE_URL`, `ADMIN_PASSWORD`, and `AUTH_SECRET` in the environment.
4. Run `npm start` and open `http://localhost:3000`.

Generate `AUTH_SECRET` with Node.js using `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

## Neon schema

Run migrations in order: `server/db/migrations/001_initial_schema.sql`, `002_etsy_oauth.sql`, `003_etsy_listings.sql`, `004_supplier_simulation.sql`, `005_user_accounts.sql`, `006_shop_ownership.sql`, `007_user_integrations.sql`, `008_supplier_market_data.sql`, `009_etsy_sales_by_listing.sql`, `010_etsy_views_audit.sql`, `011_order_workflow.sql`, `012_etsy_webhook_inventory.sql`, `013_etsy_listing_images.sql`, `014_user_api_pause.sql`, `015_audit_shop_reference.sql`, `016_site_administrator.sql`, `017_order_purchase_date.sql`, `018_discord_alerts.sql`, `019_order_progress_steps.sql`, `020_order_builtin_progress.sql`, `021_order_stage_colors.sql`, `022_order_progress_layout.sql`, `023_supplier_price_alerts.sql`, `024_etsy_order_insights.sql`, and `025_etsy_user_credentials.sql`.

Migration `025_etsy_user_credentials.sql` allows the `user_integrations` table to store a per-account Etsy app key alongside the existing AliExpress and Discord entries. Run it before using the per-user Etsy connection described below.

Migration `005_user_accounts.sql` creates the user-account table and adds an optional owner reference to shops. Existing shops remain unassigned until the account migration step assigns them. Do not remove the legacy admin login yet; multi-user login and ownership checks are introduced in following steps.

Migration `006_shop_ownership.sql` assigns all currently unowned shops to the first user account and makes ownership mandatory. Run it after creating your first account and before deploying owner checks. Etsy OAuth and shop API routes then restrict shops and syncs to the logged-in owner.

Migration `009_etsy_sales_by_listing.sql` stores Etsy receipt transaction quantities by listing so product sales counts can be refreshed without double counting on repeated syncs.

Migration `010_etsy_views_audit.sql` stores Etsy listing view totals and account events such as account creation, successful login, and logout. Run it before using the product view counts or the administration audit log.

Migration `011_order_workflow.sql` stores supplier order references, carrier/tracking information, and the link between imported Etsy order lines and receipts. Run it before using the order workflow.

Migration `019_order_progress_steps.sql` stores up to five shop-specific internal order steps and manual completion timestamps. Orders with a tracking number move to the built-in **Terminées** view automatically; marking an order complete without tracking only updates this site and does not send an Etsy shipping notification. Etsy's custom progress steps are not exposed in the current Etsy Open API, so these intermediate steps stay inside this app.

Migration `020_order_builtin_progress.sql` adds the built-in **Nouvelles** and **Problèmes** order stages. New orders start in **Nouvelles**; canceled orders move to **Problèmes** and can be reassigned to any custom stage. It clears older automatic assignments to the first custom step so open orders return to **Nouvelles** and canceled orders to **Problèmes**.

Migration `021_order_stage_colors.sql` stores a hexadecimal color for each custom step and allows Etsy-canceled orders to be moved into the built-in **Terminées** view while keeping their Etsy cancellation status. New and problem rows use fixed green and red colors; completed rows have no category background.

Migration `014_user_api_pause.sql` adds the per-account pause used by the dashboard button. While paused, external Etsy and AliExpress calls are rejected for that account; Etsy webhooks are acknowledged and ignored. Other accounts continue normally.

Migration `015_audit_shop_reference.sql` links audit entries to the affected shop. Administration records product and supplier changes, order and shipment steps, Etsy restocks, shop connections, and Etsy synchronization/webhook events.

Migration `016_site_administrator.sql` grants site administration to the oldest account, which is the original owner. The administration panel gives each account its own activity log; the site administrator also sees global status, user management, and the global audit log. To show UptimeRobot monitors, set the read-only `UPTIMEROBOT_API_KEY` in Render. The key stays server-side.

## Etsy connection and listing sync

Each user brings their own Etsy app instead of sharing one app for the whole site. In **Connexions API**, every account pastes the keystring (API key) and shared secret of an Etsy app they created themselves in the Etsy Developer Portal; credentials are encrypted with `USER_SECRETS_ENCRYPTION_KEY` before storage and are never shown again after saving (same mechanism as the AliExpress credentials below). **Connecter Etsy** is unavailable until that account has saved its own key; attempting it without one redirects back to the app with a message pointing to Connexions API.

In that same Etsy app, register this exact callback URL (identical for every user, since the site, not the user, hosts the callback):

`https://automatisation-etsy.onrender.com/api/etsy/callback`

Set `ETSY_REDIRECT_URI` in Render to that same URL. Generate `ETSY_TOKEN_ENCRYPTION_KEY` with Node.js using `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`; this key only encrypts OAuth tokens at rest in Neon and is unrelated to any user's Etsy app credentials, so it stays a single Render environment variable for the whole site. `ETSY_KEYSTRING` and `ETSY_SHARED_SECRET` are no longer used and can be removed from Render. After authorizing Etsy, use **Synchroniser Etsy** to import active listings into Neon. The integration requests shop/listing read and write scopes plus transaction read/write scopes so it can import orders, submit tracking, and edit stock. Etsy tokens are encrypted before storage. Existing Etsy connections must be reauthorized once to grant the new `listings_w` permission before restocking from this site.

## Connected screen

After login, the dashboard loads shops, products, and imported orders from Neon. Adding a product creates an Etsy draft and saves it in Neon. From the product detail, upload a JPG, PNG, or GIF image and explicitly publish the draft to Etsy. Editing and deleting existing products still affect Neon only. Order import is read-only and does not place supplier orders.

## Render environment

Set `DATABASE_URL` to the Neon pooled connection string, `ADMIN_PASSWORD` to a unique administrator password, and `AUTH_SECRET` to a random secret of at least 32 characters. Optionally set `UPTIMEROBOT_API_KEY` to a read-only API key from UptimeRobot Integrations & API to show monitor status in the site administration panel. Keep all secrets out of GitHub and browser-side code.

## Etsy orders

Order synchronization uses the Etsy `transactions_r` permission. If the current Etsy connection lacks it, click **Autoriser les commandes Etsy** and accept the additional permission. Use **Synchroniser commandes** to import receipts and line items. The order page lets you record that you placed the supplier order manually, then submit the carrier and tracking code to Etsy. Etsy's `createReceiptShipment` endpoint requires `transactions_w` and Etsy approval for that endpoint; Etsy may return 403 even when the scope is granted. The API does not purchase AliExpress products or Etsy shipping labels. If the current connection lacks `transactions_w`, click **Autoriser l’expédition Etsy** and approve the renewed authorization.

## Etsy delivery webhook

Each user can create webhooks in their own Etsy app, all pointing to this single callback URL: https://automatisation-etsy.onrender.com/api/etsy/webhook. Subscribe to `order.paid`, `order.shipped`, `order.delivered`, `order.canceled`, `listing.created`, `listing.updated`, `listing.deleted`, `inventory.created`, `inventory.updated`, `inventory.deleted`, and `inventory.out_of_stock`. Paste that app's signing secret into the optional "Secret de webhook" field in Connexions API, next to the keystring and shared secret; the endpoint looks up the shop in the payload, resolves its owner, and verifies the signature with that account's own secret. Accounts that have not set a per-account webhook secret fall back to the site-wide `ETSY_WEBHOOK_SECRET` (or `ETSY_WEBHOOK_SECRETS` for several comma-separated values) in Render, kept only for backward compatibility during the move to per-user Etsy apps. The endpoint validates signatures and timestamps. Order events update order status; listing events update listing details or mark deleted listings; inventory events update product stock. Apply migrations `012_etsy_webhook_inventory.sql`, `013_etsy_listing_images.sql`, and `025_etsy_user_credentials.sql` in Neon before deploying these changes. Etsy's webhook portal can send test events and shows delivery attempts.

## Discord alerts

Apply `server/db/migrations/018_discord_alerts.sql` in Neon. Then open **Alertes**, paste a Discord channel webhook URL, choose the event types, and save. The URL is encrypted using `USER_SECRETS_ENCRYPTION_KEY`; it is not shown again after saving. The test can use the unsaved URL in the form or the saved webhook. Enable alerts to receive notifications for newly paid/canceled Etsy orders, Etsy stock reaching zero, listings created/modified/deleted/published, order fulfillment actions, and Etsy synchronization failures. Etsy-originated order, inventory, and listing alerts require the matching Etsy webhook subscriptions described above. Settings and webhook URLs are scoped to each account.

## Fournisseurs AliExpress

Le bouton **Remplir à partir du lien** utilise [aliexpress-importer](https://github.com/degeneratehyperbola/aliexpress-importer), à la révision `fc75c6ae08c069de72d4024dc0f214f516d332e9`. Le serveur lance Chrome via Selenium à la demande. Aucune clé AliExpress n’est nécessaire pour la lecture publique. Si cette lecture échoue ou reste incomplète, le site essaie l’API officielle Dropshipping lorsqu’une connexion AliExpress a déjà été autorisée dans **Connexion API** pour le compte courant. L’accès à la méthode `aliexpress.ds.product.get` doit être accordé à l’application par AliExpress. Sans autorisation ou en cas de refus, les champs manquants restent à saisir manuellement. Le projet amont ne contient pas de fichier de licence dans son dépôt : vérifie les droits d’utilisation auprès de son auteur avant de déployer.

Le lecteur fournit les données disponibles dans la page : titre, images, caractéristiques, variantes, prix, stock, vendeur et livraison lorsque ces champs sont présents. Les prix et frais correspondent à la destination et à la devise choisies par le navigateur distant. Il ne consulte pas cinq pays séparément. Vérifie la variante et les frais avant d’enregistrer. Si la devise n’est pas EUR, renseigne les montants en euros manuellement. Les exports JSON (avec données brutes) et CSV pour Excel sont disponibles après lecture dans le formulaire fournisseur. Les données structurées sont conservées avec le fournisseur dans Neon. Le conseiller Etsy utilise la même lecture.

Pour les pages récentes, le lecteur essaie aussi les informations visibles dans le navigateur. Si la page interactive reste inaccessible, il tente les métadonnées publiques, souvent limitées au titre et à l’image. Une lecture partielle est signalée dans le formulaire et les champs inconnus restent vides. AliExpress peut modifier ses pages, limiter l’accès ou demander une vérification. Dans ce cas, l’import affiche une erreur et ne crée pas de données fictives. Le lecteur ne passe aucune commande. Les anciens identifiants API enregistrés dans Neon ne sont plus utilisés ; ils ne sont pas supprimés automatiquement.

### Déploiement Render

Le dépôt contient un Dockerfile avec Node, Python, Chromium, ChromeDriver et Selenium. Après le push, dans le service Render existant, ouvre **Settings → Build → Source → Edit**, conserve le dépôt et la branche, choisis **Docker** comme runtime et déploie. Le Dockerfile est à la racine. Conserve les variables de ton service, notamment DATABASE_URL et celles nécessaires à Etsy et aux comptes. Si tu utilises un Blueprint, synchronise sa configuration après avoir vérifié les paramètres. Voir la [documentation Render](https://render.com/docs/native-runtimes).

Le navigateur consomme de la mémoire. Une seule lecture simultanée est autorisée par instance. Sur une petite instance, Chromium peut manquer de mémoire. En local, il faut Python 3, Selenium 4.27.1, Chromium, ChromeDriver et le module amont accessible via PYTHONPATH. ALI_PYTHON permet de préciser le chemin de Python et CHROME_BINARY celui de Chromium.

Les tests automatisés couvrent la validation des liens et la conversion des données. Ils ne garantissent pas que les pages AliExpress seront accessibles depuis Render.
