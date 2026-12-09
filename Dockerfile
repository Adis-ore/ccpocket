# OPTIONAL path (VPS / paid hosting). The free default is the local relay + Tailscale Serve; see docs/deploy.md.
FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ccpocket.config.json ./
COPY packages ./packages
RUN npm ci && npm run build -w packages/shared -w packages/server -w packages/web

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DATABASE_PATH=/data/ccpocket.sqlite WEB_DIST=/app/web-dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/server/dist ./server
COPY --from=build /app/packages/web/dist ./web-dist
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "server/main.js"]
