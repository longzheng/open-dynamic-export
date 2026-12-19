# syntax=docker/dockerfile:1

FROM node:26-alpine AS base
WORKDIR /app

FROM base AS workspace
COPY package.json ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

FROM workspace AS build
RUN --mount=type=cache,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir=/pnpm/store
COPY backend ./backend
COPY frontend ./frontend
ARG DEBUG=false
RUN if [ "$DEBUG" = "true" ]; then pnpm run build:debug; else pnpm run build; fi

FROM workspace AS production-deps
RUN --mount=type=cache,target=/pnpm/store \
    pnpm --filter backend install --prod --frozen-lockfile --store-dir=/pnpm/store

FROM base AS production
ENV NODE_ENV=production

# Keep pnpm's links from the backend to the workspace's virtual store intact.
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=production-deps /app/backend ./backend
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/frontend/dist ./frontend/dist

EXPOSE 3000
CMD ["node", "backend/dist/app.js"]
