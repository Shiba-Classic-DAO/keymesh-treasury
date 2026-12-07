# Hosted demo of the web app (Solana devnet only).
# Build: docker build -t keymesh-treasury .
# Run:   docker run --rm --read-only --tmpfs /tmp -p 8080:8080 keymesh-treasury

FROM node:22-bookworm-slim AS build
WORKDIR /src
ENV HUSKY=0
# Manifests first, so the dependency layer is cached across source changes.
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY packages/sdk/package.json packages/sdk/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.31-alpine
ARG SOURCE_URL=https://github.com/Shiba-Classic-DAO/keymesh-treasury
LABEL org.opencontainers.image.source=$SOURCE_URL \
      org.opencontainers.image.description="keymesh-treasury demo (Solana devnet, no real funds)" \
      org.opencontainers.image.licenses=Apache-2.0
# The base tag is rebuilt rarely; pull the current Alpine fixes on every build.
USER root
RUN apk upgrade --no-cache
USER 101
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
