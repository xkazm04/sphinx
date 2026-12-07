# Sphinx on Fly.io: build (tsc + the browser bundle), then a production stage with runtime deps only.
# The private secret pool is never in the image: production passes it as SPHINX_SECRETS_JSON (fly secrets).
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

FROM node:24-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY config ./config
# .dockerignore already drops it; this keeps a stray copy out even if the ignore file is edited.
RUN rm -f config/secrets.json
# Runs as root: the Fly volume at /data is mounted root-owned and holds the SQLite db and its backups.
EXPOSE 8080
CMD ["node", "dist/main.js"]
