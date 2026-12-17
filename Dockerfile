# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/mcp/package.json apps/mcp/
COPY packages/core/package.json packages/core/
COPY packages/sync/package.json packages/sync/
COPY packages/client/package.json packages/client/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
# The web app shows its version in Settings › About and in error reports.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
RUN pnpm build && pnpm --filter @todontist/mcp build
# Production-only node_modules for the server and the MCP gateway
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter @todontist/server deploy --prod /out/server && \
    pnpm --filter @todontist/mcp deploy --prod /out/mcp

# Remote MCP gateway (deploy/compose.yaml service "mcp"): docker build --target mcp
FROM node:22-bookworm-slim AS mcp
ARG APP_VERSION=dev
ENV NODE_ENV=production APP_VERSION=$APP_VERSION PORT=8787
WORKDIR /app
COPY --from=build /out/mcp/node_modules ./node_modules
COPY --from=build /out/mcp/package.json ./package.json
COPY --from=build /repo/apps/mcp/dist ./dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/http.js"]

FROM node:22-bookworm-slim AS runtime
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    APP_VERSION=$APP_VERSION \
    PORT=3000 \
    DATA_DIR=/data \
    STATIC_DIR=/app/public \
    SITE_DIR=/app/site
WORKDIR /app
COPY --from=build /out/server/node_modules ./node_modules
COPY --from=build /out/server/package.json ./package.json
COPY --from=build /repo/apps/server/dist ./dist
COPY --from=build /repo/apps/web/dist ./public
COPY --from=build /repo/apps/site/public ./site
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
