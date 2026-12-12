# syntax=docker/dockerfile:1

FROM node:26-alpine AS base

WORKDIR /app

RUN --mount=type=bind,source=package.json,target=package.json \
    npm install --global "$(node -p 'require("./package.json").packageManager')"

# Build
FROM base AS build

ARG DEBUG=false

# Download dependencies as a separate step to take advantage of Docker's caching.
# Leverage a cache mount to /pnpm/store to speed up subsequent builds.
# Leverage bind mounts to package.json and pnpm-lock.yaml to avoid copying them into this layer.
RUN --mount=type=bind,source=package.json,target=package.json \
    --mount=type=bind,source=pnpm-lock.yaml,target=pnpm-lock.yaml \
    --mount=type=bind,source=pnpm-workspace.yaml,target=pnpm-workspace.yaml \
    --mount=type=cache,target=/pnpm/store \
    pnpm install

# Copy the rest of the source files into the image.
COPY . .

# Conditional debug build
RUN if [ "$DEBUG" = "true" ]; then pnpm run build:debug; else pnpm run build; fi

# Production
FROM base AS production

ENV NODE_ENV=production

COPY --from=build /app/dist ./dist

COPY package.json .

# Download dependencies as a separate step to take advantage of Docker's caching.
# Leverage a cache mount to /pnpm/store to speed up subsequent builds.
# Leverage bind mounts to package.json and pnpm-lock.yaml to avoid copying them into this layer.
RUN --mount=type=bind,source=package.json,target=package.json \
    --mount=type=bind,source=pnpm-lock.yaml,target=pnpm-lock.yaml \
    --mount=type=bind,source=pnpm-workspace.yaml,target=pnpm-workspace.yaml \
    --mount=type=cache,target=/pnpm/store \
    pnpm install --prod

EXPOSE 3000

# Run the application.
CMD ["node", "dist/app.js"]
