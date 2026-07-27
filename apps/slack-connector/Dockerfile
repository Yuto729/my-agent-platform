FROM oven/bun:1 AS base
WORKDIR /repo

COPY package.json bun.lock ./
COPY apps/agent/package.json apps/agent/package.json
COPY apps/slack-connector/package.json apps/slack-connector/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/logger/package.json packages/logger/package.json
COPY packages/custom-tools/package.json packages/custom-tools/package.json
COPY packages/session-store/package.json packages/session-store/package.json
COPY packages/oauth-store/package.json packages/oauth-store/package.json
RUN bun install --frozen-lockfile

COPY apps/slack-connector apps/slack-connector
COPY packages/shared-types packages/shared-types
COPY packages/logger packages/logger
COPY packages/session-store packages/session-store
COPY packages/oauth-store packages/oauth-store

ENV NODE_ENV=production
EXPOSE 8080

CMD ["bun", "run", "apps/slack-connector/src/index.ts"]
