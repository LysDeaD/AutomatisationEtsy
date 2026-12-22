# Automatisation Etsy

Dashboard HTML/CSS/JavaScript avec un serveur Node.js/Express minimal.

## Démarrage local

1. Installer Node.js (version LTS).
2. Dans ce dossier, lancer `npm install`.
3. Lancer `npm start` et ouvrir `http://localhost:3000`.

Le serveur expose `/health` pour le contrôle de disponibilité et `/api` pour les futures routes. Configure `DATABASE_URL` dans les variables d’environnement locales ou Render avant d’ajouter la connexion Neon.
