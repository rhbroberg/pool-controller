# npm installs in a builder; the image is distroless Node, matching pool and web.
FROM node:22-trixie-slim AS builder
WORKDIR /opt/pool-matter
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM gcr.io/distroless/nodejs22-debian13

ENV NODE_ENV=production
WORKDIR /opt/pool-matter

COPY --from=builder /opt/pool-matter/node_modules ./node_modules
COPY package.json tsconfig.json ./
# reads require x-auth (account scope); bust cache when the client changes
ARG POOL_MATTER_BUILD=2
COPY src ./src

ARG POOL_GIT_COMMIT=unknown
ENV POOL_GIT_COMMIT=$POOL_GIT_COMMIT
ENV POOL_MATTER_STORAGE=/data/matter

VOLUME ["/data/matter"]

# Matter operational port (UDP/TCP); host networking is required for mDNS on the LAN
EXPOSE 5540

CMD ["--import", "tsx", "src/index.ts"]
