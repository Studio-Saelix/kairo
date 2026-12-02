# Build context is cloud/: docker build -f apps/kairo-cloud/Dockerfile .
# The base is a multi-arch index digest (linux/amd64 and linux/arm64/v8).
FROM node:24.22.2-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85 AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY patches patches
RUN npm install --prefix /opt/pnpm --ignore-scripts --no-audit --no-fund "$(node -p 'require("./package.json").packageManager.split("+")[0]')" \
  && npm audit signatures --prefix /opt/pnpm \
  && printf '#!/bin/sh\nexec node /opt/pnpm/node_modules/pnpm/bin/pnpm.mjs "$@"\n' > /usr/local/bin/pnpm \
  && chmod +x /usr/local/bin/pnpm
COPY apps/kairo-cloud/package.json apps/kairo-cloud/package.json
COPY packages/connector-contract/package.json packages/connector-contract/package.json
COPY packages/push-contract/package.json packages/push-contract/package.json
RUN pnpm install --frozen-lockfile --filter @kairo-cloud/app...
COPY apps/kairo-cloud apps/kairo-cloud
COPY packages/connector-contract packages/connector-contract
COPY packages/push-contract packages/push-contract
RUN pnpm --filter @kairo-cloud/app build

FROM node:24.22.2-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85 AS runtime
ENV NODE_ENV=production
ENV PORT=8080
WORKDIR /app
# Pull Alpine security fixes published after the base image was built.
RUN apk upgrade --no-cache
COPY --from=build /opt/pnpm /opt/pnpm
COPY --from=build /usr/local/bin/pnpm /usr/local/bin/pnpm
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY apps/kairo-cloud/package.json apps/kairo-cloud/package.json
COPY packages/connector-contract/package.json packages/connector-contract/package.json
COPY packages/push-contract/package.json packages/push-contract/package.json
COPY --from=build /app/apps/kairo-cloud/dist apps/kairo-cloud/dist
COPY --from=build /app/packages/connector-contract/dist packages/connector-contract/dist
COPY --from=build /app/packages/push-contract/dist packages/push-contract/dist
COPY apps/kairo-cloud/migrations apps/kairo-cloud/migrations
COPY apps/kairo-cloud/scripts/watchdog.mjs apps/kairo-cloud/scripts/watchdog.mjs
# pnpm and npm are removed once production dependencies are in place: no package manager or
# build toolchain ships in the runtime layer.
RUN pnpm install --prod --frozen-lockfile --filter @kairo-cloud/app... \
  && rm -rf patches /opt/pnpm /usr/local/lib/node_modules /opt/yarn-* /root/.cache /root/.local \
  && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app/apps/kairo-cloud
USER node
EXPOSE 8080
# BusyBox wget ships with Alpine; /healthz checks the process only, /readyz is for orchestration.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/healthz" || exit 1
CMD ["node", "dist/index.js"]
