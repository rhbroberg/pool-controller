# npm installs the dependencies in a builder; the image itself is distroless, with Node and the
# app but no package manager or shell, which leaves Docker Scout nearly nothing to find. Debian 13,
# since distroless's Debian 12 image lags behind Node 22's security releases.
FROM node:22-trixie-slim AS builder
WORKDIR /opt/pool-controller
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && mkdir -p /tmp/pool-backups && chmod 700 /tmp/pool-backups

# distroless publishes no patch version; pin the nonroot image by digest so the tag cannot move
FROM gcr.io/distroless/nodejs22-debian13@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533

ENV NODE_ENV=docker-test
WORKDIR /opt/pool-controller

COPY --from=builder --chown=65532:65532 /opt/pool-controller/node_modules ./node_modules
COPY --chown=65532:65532 package.json tsconfig.json index.ts mongoose.ts server.ts ./
COPY --chown=65532:65532 api ./api
COPY --chown=65532:65532 config ./config
COPY --chown=65532:65532 controllers ./controllers
COPY --chown=65532:65532 drivers ./drivers
COPY --chown=65532:65532 heating ./heating
COPY --chown=65532:65532 jobs ./jobs
COPY --chown=65532:65532 models ./models
COPY --chown=65532:65532 protocol ./protocol
COPY --chown=65532:65532 public ./public
COPY --chown=65532:65532 service ./service
COPY --chown=65532:65532 types ./types
COPY --chown=65532:65532 utils ./utils

# a named volume mounted here takes this directory's ownership, so the nonroot user can write backups
COPY --from=builder --chown=65532:65532 /tmp/pool-backups /var/backups/pool-controller

# the image has no .git, so the commit it was built from comes in from the build
ARG POOL_GIT_COMMIT=unknown
ENV POOL_GIT_COMMIT=$POOL_GIT_COMMIT

USER 65532

EXPOSE 3000

# the image's entrypoint is node
CMD [ "--import", "tsx", "server.ts", "-d", "serial", "-f", "/dev/ttyUSB0" ]
