# syntax=docker/dockerfile:1
# Multi-stage build: install + build the web portal, then ship only what the server needs.
FROM oven/bun:1 AS build
WORKDIR /app

# Dependency layer first (cached until a manifest or the lockfile changes).
COPY package.json bun.lock ./
COPY packages/engine/package.json packages/engine/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

FROM oven/bun:1-slim AS runtime
ENV NODE_ENV=production \
    HTTP_PORT=8080 \
    DATA_DIR=/data
WORKDIR /app

# Converts the clips uploaded from the portal.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

# Production deps only (the server imports engine + mqtt; web devDeps are not needed at runtime).
COPY package.json bun.lock ./
COPY packages/engine/package.json packages/engine/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
RUN bun install --frozen-lockfile --production

COPY packages/engine ./packages/engine
COPY packages/server ./packages/server
COPY --from=build /app/packages/web/dist ./packages/web/dist

VOLUME ["/data"]
EXPOSE 8080
CMD ["bun", "packages/server/src/main.ts"]
