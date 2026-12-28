# Caddy with the Hurricane Electric DNS module, so certificates are proved with a DNS TXT record
# and the host needs no inbound port for the CA
ARG CADDY_VERSION=2.11.9
ARG CADDY_DNS_HE_VERSION=v1.2.2
# newer than Caddy's own requirements, for fixes Docker Scout reports; drop each once Caddy
# requires that version itself
ARG GO_X_NET_VERSION=v0.64.0
ARG KLAUSPOST_COMPRESS_VERSION=v1.20.2
ARG OTEL_VERSION=v1.47.0
ARG CHI_VERSION=v5.5.0

FROM caddy:${CADDY_VERSION}-builder AS builder
ARG CADDY_DNS_HE_VERSION
ARG GO_X_NET_VERSION
ARG KLAUSPOST_COMPRESS_VERSION
ARG OTEL_VERSION
ARG CHI_VERSION
RUN xcaddy build --with github.com/caddy-dns/he@${CADDY_DNS_HE_VERSION} \
    --replace golang.org/x/net=golang.org/x/net@${GO_X_NET_VERSION} \
    --replace github.com/klauspost/compress=github.com/klauspost/compress@${KLAUSPOST_COMPRESS_VERSION} \
    --replace go.opentelemetry.io/otel=go.opentelemetry.io/otel@${OTEL_VERSION} \
    --replace go.opentelemetry.io/otel/trace=go.opentelemetry.io/otel/trace@${OTEL_VERSION} \
    --replace go.opentelemetry.io/otel/metric=go.opentelemetry.io/otel/metric@${OTEL_VERSION} \
    --replace go.opentelemetry.io/otel/sdk=go.opentelemetry.io/otel/sdk@${OTEL_VERSION} \
    --replace go.opentelemetry.io/otel/sdk/metric=go.opentelemetry.io/otel/sdk/metric@${OTEL_VERSION} \
    --replace go.opentelemetry.io/otel/log=go.opentelemetry.io/otel/log@${OTEL_VERSION} \
    --replace go.opentelemetry.io/otel/sdk/log=go.opentelemetry.io/otel/sdk/log@${OTEL_VERSION} \
    --replace github.com/go-chi/chi/v5=github.com/go-chi/chi/v5@${CHI_VERSION}

FROM caddy:${CADDY_VERSION}
# musl's fix for CVE-2026-107891 is only in edge so far; take musl from there until the base's own
# release has 1.2.6-r6. Caddy itself is a static Go binary and doesn't load it. busybox and curl
# come from edge too: 3.24 still has busybox 1.38.0-r9 and curl 8.23.0, and Scout wants
# busybox 1.38.0-r12 and curl 8.24.0. openssl 3.5.10 closes the later findings against the base's
# 3.5.9; naming it keeps a cached apk layer from hiding a newer fix. Drop each edge package once
# 3.24 has the fixed version.
RUN apk upgrade --no-cache \
    && apk upgrade --no-cache openssl \
    && apk upgrade --no-cache --repository https://dl-cdn.alpinelinux.org/alpine/edge/main \
        musl musl-utils busybox curl libcurl
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
COPY Caddyfile Caddyfile.local /etc/caddy/
