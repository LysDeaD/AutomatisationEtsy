FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv chromium chromium-driver ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/ali-venv \
    && /opt/ali-venv/bin/pip install --no-cache-dir selenium==4.27.1
# Upstream has no license file in its repository. Obtain permission for deployment
# if required by the rights holder. Pin the source to a reviewed revision.
RUN mkdir -p /opt/aliexpress-importer \
    && curl -fsSL https://raw.githubusercontent.com/degeneratehyperbola/aliexpress-importer/fc75c6ae08c069de72d4024dc0f214f516d332e9/aliexpress_importer.py -o /opt/aliexpress-importer/aliexpress_importer.py
ENV PATH="/opt/ali-venv/bin:$PATH" PYTHONPATH="/opt/aliexpress-importer" CHROME_BINARY="/usr/bin/chromium" NODE_ENV="production"
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --chown=node:node . .
USER node
CMD ["npm", "start"]
