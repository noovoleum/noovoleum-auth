# Build tooling is independent of the deployed Node runtime. Both pins are multiarch indexes.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS build
WORKDIR /app
# DB-IP City Lite 2026-12 (CC BY 4.0, see NOTICE): monthly file pinned by URL and SHA-256. Update month, URL and both hashes together.
# Fetched before the dependencies, so a dependency change does not download it again.
ADD https://download.db-ip.com/free/dbip-city-lite-2026-12.mmdb.gz /tmp/dbip-city-lite.mmdb.gz
RUN echo "9d04994aff5295a26485012de9ef78510b62d2855f23b770f6934235afc12ae4  /tmp/dbip-city-lite.mmdb.gz" | sha256sum -c - \
    && mkdir -p /app/geoip \
    && gunzip -c /tmp/dbip-city-lite.mmdb.gz > /app/geoip/dbip-city-lite.mmdb \
    && echo "dc396b232a99182db699de768ac8348556b8c6a4c7c5b2bd50620c521560a9dd  /app/geoip/dbip-city-lite.mmdb" | sha256sum -c - \
    && rm /tmp/dbip-city-lite.mmdb.gz
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# The console shows it as its version.
ARG CREATED
RUN VITE_CREATED="$CREATED" bun run build && test -s dist/web/index.html && test -s dist/web/scalar.js \
    && test -s dist/server/server/cli.js && test -s dist/developer/design/design.html && test -s dist/developer/docs/docs.html \
    && test -s dist/server/server/runner.js && test -s dist/server/server/runner-child.js \
    && test ! -e dist/web/apps.html && test ! -e dist/server/demo \
    && test -z "$(find dist -name '*.node' -print -quit)"

# Target-platform stage is COPY-only: no QEMU or build-host native dependencies.
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
ARG SOURCE_SHA
ARG CREATED
# The process cannot read its own image labels; carry the same build revision in its environment.
ENV SOURCE_SHA=$SOURCE_SHA
LABEL org.opencontainers.image.title="noovoleum-auth" \
      org.opencontainers.image.description="Noovoleum identity and authorization service" \
      org.opencontainers.image.source="https://github.com/noovoleum/noovoleum-auth" \
      org.opencontainers.image.revision=$SOURCE_SHA \
      org.opencontainers.image.created=$CREATED \
      org.opencontainers.image.version="sha-$SOURCE_SHA"
WORKDIR /app
# The rarely-changing layers first, so a code change does not copy the 125 MB database again.
COPY NOTICE ./NOTICE
COPY --from=build --chown=node:node /app/geoip ./geoip
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 3998
CMD ["node", "dist/server/server/main.js"]
