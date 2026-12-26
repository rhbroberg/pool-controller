# npm installs in a builder; the image is distroless Node, matching pool, web and matter.
FROM node:22-trixie-slim AS builder
WORKDIR /opt/pool-mcp
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# distroless publishes no patch version; pin the nonroot image by digest so the tag cannot move
FROM gcr.io/distroless/nodejs22-debian13@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533

ENV NODE_ENV=production
WORKDIR /opt/pool-mcp

COPY --from=builder --chown=65532:65532 /opt/pool-mcp/node_modules ./node_modules
COPY --chown=65532:65532 package.json tsconfig.json ./
COPY --chown=65532:65532 src ./src

ARG POOL_GIT_COMMIT=unknown
ENV POOL_GIT_COMMIT=$POOL_GIT_COMMIT
ENV POOL_MCP_HOST=0.0.0.0
ENV POOL_MCP_PORT=3100
ENV POOL_MCP_TRANSPORT=http

USER 65532

EXPOSE 3100

CMD ["--import", "tsx", "src/index.ts"]
