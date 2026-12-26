# npm installs in a builder; the image is distroless Node, matching pool and web.
FROM node:22-trixie-slim AS builder
WORKDIR /opt/pool-matter
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# named volumes copy this directory's ownership on first mount, so the nonroot process can write
RUN mkdir -p /data/matter && chown 65532:65532 /data/matter

# distroless publishes no patch version; pin the nonroot image by digest so the tag cannot move
FROM gcr.io/distroless/nodejs22-debian13@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533

ENV NODE_ENV=production
WORKDIR /opt/pool-matter

COPY --from=builder --chown=65532:65532 /opt/pool-matter/node_modules ./node_modules
COPY --from=builder --chown=65532:65532 /data/matter /data/matter
COPY --chown=65532:65532 package.json tsconfig.json ./
# reads require x-auth (account scope); bust cache when the client changes
ARG POOL_MATTER_BUILD=2
COPY --chown=65532:65532 src ./src

ARG POOL_GIT_COMMIT=unknown
ENV POOL_GIT_COMMIT=$POOL_GIT_COMMIT
ENV POOL_MATTER_STORAGE=/data/matter

VOLUME ["/data/matter"]

USER 65532

# Matter operational port (UDP/TCP); host networking is required for mDNS on the LAN
EXPOSE 5540

CMD ["--import", "tsx", "src/index.ts"]
