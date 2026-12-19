FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY proto ./proto
COPY services/streaming ./services/streaming
COPY services/auth/package.json ./services/auth/package.json
COPY services/catalog/package.json ./services/catalog/package.json
COPY services/upload/package.json ./services/upload/package.json
COPY services/transcoder/package.json ./services/transcoder/package.json
COPY services/watch-history/package.json ./services/watch-history/package.json
COPY services/recommendation/package.json ./services/recommendation/package.json
COPY web/package.json ./web/package.json
COPY e2e/package.json ./e2e/package.json

RUN npm ci --workspace=@streamlite/streaming-service --include-workspace-root \
  && npm run build --workspace=@streamlite/streaming-service \
  && npm prune --omit=dev

FROM node:22-bookworm-slim
RUN useradd --uid 10001 --create-home --shell /usr/sbin/nologin streamlite
WORKDIR /app

COPY --from=build --chown=10001:10001 /app/package.json ./package.json
COPY --from=build --chown=10001:10001 /app/node_modules ./node_modules
COPY --from=build --chown=10001:10001 /app/packages ./packages
COPY --from=build --chown=10001:10001 /app/proto ./proto
COPY --from=build --chown=10001:10001 /app/services/streaming/package.json ./services/streaming/package.json
COPY --from=build --chown=10001:10001 /app/services/streaming/dist ./services/streaming/dist

USER 10001
WORKDIR /app/services/streaming
ENV NODE_ENV=production
EXPOSE 3004
CMD ["node", "dist/main.js"]
