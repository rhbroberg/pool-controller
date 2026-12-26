# distroless: Node and the app, with no package manager or shell, which leaves Docker Scout nearly
# nothing to find. Debian 13, since distroless's Debian 12 image lags behind Node 22's security
# releases. TypeScript is compiled in the builder so the image only carries JavaScript.
FROM node:22-trixie-slim AS builder
WORKDIR /opt/pool-web
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json server.ts ./
COPY public ./public
RUN npm run build

# distroless publishes no patch version; pin the nonroot image by digest so the tag cannot move
FROM gcr.io/distroless/nodejs22-debian13@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533

ENV NODE_ENV=production
# nonroot cannot bind port 80; Caddy still publishes 80/443 to the outside
ENV PORT=8080
# the pool server, as docker-compose names it
ENV POOL_API_URL=http://pool:3000
WORKDIR /opt/pool-web

COPY --from=builder --chown=65532:65532 /opt/pool-web/server.js ./
COPY --from=builder --chown=65532:65532 /opt/pool-web/public ./public
COPY --chown=65532:65532 package.json ./

# the image has no .git, so the commit it was built from comes in from the build
ARG POOL_GIT_COMMIT=unknown
ENV POOL_GIT_COMMIT=$POOL_GIT_COMMIT

USER 65532

EXPOSE 8080

# the image's entrypoint is node
CMD [ "server.js" ]
