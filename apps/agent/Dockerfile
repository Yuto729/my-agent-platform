FROM oven/bun:1 AS base
WORKDIR /repo

RUN apt-get update \
  && apt-get install -y --no-install-recommends git \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
COPY apps/agent/package.json apps/agent/package.json
COPY apps/slack-connector/package.json apps/slack-connector/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/logger/package.json packages/logger/package.json
COPY packages/custom-tools/package.json packages/custom-tools/package.json
COPY packages/session-store/package.json packages/session-store/package.json
COPY packages/oauth-store/package.json packages/oauth-store/package.json
RUN bun install --frozen-lockfile

COPY apps/agent apps/agent
COPY packages/shared-types packages/shared-types
COPY packages/logger packages/logger
COPY packages/custom-tools packages/custom-tools
COPY packages/oauth-store packages/oauth-store
COPY agents agents

ENV NODE_ENV=production
ENV AGENTS_ROOT_DIR=/repo/agents
EXPOSE 8081

CMD ["bun", "run", "apps/agent/src/index.ts"]
