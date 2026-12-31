# Multi-stage build for the audited Go 1.24 Discord Ed25519 verifier sidecar
FROM golang:1.24-alpine AS builder

WORKDIR /src
COPY edge-proxy/ed25519_verifier/go.mod ./
COPY edge-proxy/ed25519_verifier/*.go ./

RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ed25519_verifier .

FROM gcr.io/distroless/static-debian12:nonroot

ENV EDGE_BIND=0.0.0.0:8081 \
    CORE_UPSTREAM=http://127.0.0.1:8080

COPY --from=builder /out/ed25519_verifier /ed25519_verifier

USER nonroot:nonroot
ENTRYPOINT ["/ed25519_verifier"]
