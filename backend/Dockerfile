# Multi-stage build.
#
# Stage 1 installs every dependency and generates the Prisma client, which
# needs the dev dependency `prisma` to be present.
# Stage 2 copies only what the server needs to run, so the final image does
# not ship nodemon, the Prisma CLI or the build cache.

# ---------- stage 1: build ----------
FROM node:20-alpine AS build

WORKDIR /app

# Copy manifests first. Docker caches this layer, so `npm ci` only re-runs
# when package.json or the lockfile actually change, not on every code edit.
COPY package*.json ./
RUN npm ci

# The Prisma client is generated from the schema, so the schema must be in
# place before generating.
COPY prisma ./prisma
RUN npx prisma generate

COPY src ./src
COPY seed.js ./

# ---------- stage 2: runtime ----------
FROM node:20-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production

# Drop root. If the app is ever compromised, it is not running as root.
# node:alpine already ships a `node` user.
COPY --chown=node:node --from=build /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/prisma ./prisma
COPY --chown=node:node --from=build /app/src ./src
COPY --chown=node:node --from=build /app/seed.js ./
COPY --chown=node:node package*.json ./

USER node

EXPOSE 3000

# Docker asks the app whether it is healthy. Our /api/health endpoint checks
# the database, so an unreachable DB marks the container unhealthy.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
