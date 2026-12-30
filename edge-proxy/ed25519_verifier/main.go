package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

const (
	maxBodyBytes        = 1 << 20 // 1 MiB
	maxTimestampSkew    = 5       // seconds (±5s replay window per context.md §6.2)
	maxConcurrentVerify = 32      // bounds worst-case in-flight memory on low-RAM VPS
	upstreamTimeout     = 2500 * time.Millisecond
	serverReadTimeout   = 5 * time.Second
)

func parsePublicKey(hexKey string) (ed25519.PublicKey, error) {
	if hexKey == "" {
		return nil, errors.New("DISCORD_PUBLIC_KEY is required")
	}
	raw, err := hex.DecodeString(hexKey)
	if err != nil {
		return nil, fmt.Errorf("invalid DISCORD_PUBLIC_KEY hex: %w", err)
	}
	if len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("DISCORD_PUBLIC_KEY must decode to %d bytes, got %d", ed25519.PublicKeySize, len(raw))
	}
	return ed25519.PublicKey(raw), nil
}

// NewHandler builds the audited Discord Ed25519 verification and loopback proxy handler.
func NewHandler(pubKey ed25519.PublicKey, upstream *url.URL, now func() time.Time) http.Handler {
	return newHandlerWithOptions(pubKey, upstream, now, upstreamTimeout, maxConcurrentVerify)
}

func newHandlerWithOptions(
	pubKey ed25519.PublicKey,
	upstream *url.URL,
	now func() time.Time,
	reqTimeout time.Duration,
	maxConcurrent int,
) http.Handler {
	if now == nil {
		now = time.Now
	}
	if reqTimeout <= 0 {
		reqTimeout = upstreamTimeout
	}
	if maxConcurrent <= 0 {
		maxConcurrent = maxConcurrentVerify
	}

	sem := make(chan struct{}, maxConcurrent)

	proxy := httputil.NewSingleHostReverseProxy(upstream)
	proxy.Transport = &http.Transport{
		DialContext: (&net.Dialer{
			Timeout:   1 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ResponseHeaderTimeout: reqTimeout,
		IdleConnTimeout:       60 * time.Second,
		MaxIdleConnsPerHost:   32,
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		var netErr net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
			http.Error(w, "upstream timeout", http.StatusGatewayTimeout)
			return
		}
		http.Error(w, "upstream unavailable", http.StatusBadGateway)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), reqTimeout)
		defer cancel()
		proxy.ServeHTTP(w, r.WithContext(ctx))
	})

	mux.HandleFunc("/interactions", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		sigHex := r.Header.Get("X-Signature-Ed25519")
		tsHeader := r.Header.Get("X-Signature-Timestamp")
		if sigHex == "" || tsHeader == "" {
			http.Error(w, "missing signature headers", http.StatusUnauthorized)
			return
		}

		tsUnix, err := strconv.ParseInt(tsHeader, 10, 64)
		if err != nil || tsUnix < 0 {
			http.Error(w, "invalid signature timestamp", http.StatusUnauthorized)
			return
		}
		skew := now().Unix() - tsUnix
		if skew < -maxTimestampSkew || skew > maxTimestampSkew {
			http.Error(w, "stale signature timestamp", http.StatusUnauthorized)
			return
		}

		sig, err := hex.DecodeString(sigHex)
		if err != nil || len(sig) != ed25519.SignatureSize {
			http.Error(w, "invalid signature encoding", http.StatusUnauthorized)
			return
		}

		if r.ContentLength > maxBodyBytes {
			http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
			return
		}

		select {
		case sem <- struct{}{}:
			defer func() { <-sem }()
		default:
			http.Error(w, "too many concurrent verifications", http.StatusServiceUnavailable)
			return
		}

		// Read directly into a single buffer prefixed with tsHeader to avoid a second 1 MiB copy.
		var msgBuf bytes.Buffer
		if r.ContentLength > 0 && r.ContentLength <= maxBodyBytes {
			msgBuf.Grow(len(tsHeader) + int(r.ContentLength))
		}
		msgBuf.WriteString(tsHeader)

		limited := http.MaxBytesReader(w, r.Body, maxBodyBytes)
		if _, err := io.Copy(&msgBuf, limited); err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
				return
			}
			http.Error(w, "failed to read request body", http.StatusBadRequest)
			return
		}

		msg := msgBuf.Bytes()
		if !ed25519.Verify(pubKey, msg, sig) {
			http.Error(w, "invalid request signature", http.StatusUnauthorized)
			return
		}

		body := msg[len(tsHeader):]
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
		r.TransferEncoding = nil
		r.Header.Del("Transfer-Encoding")

		ctx, cancel := context.WithTimeout(r.Context(), reqTimeout)
		defer cancel()
		proxy.ServeHTTP(w, r.WithContext(ctx))
	})

	return mux
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	pubKey, err := parsePublicKey(os.Getenv("DISCORD_PUBLIC_KEY"))
	if err != nil {
		log.Fatalf("config error: %v", err)
	}

	upstreamRaw := envOr("CORE_UPSTREAM", "http://127.0.0.1:8080")
	upstream, err := url.Parse(upstreamRaw)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		log.Fatalf("invalid CORE_UPSTREAM %q", upstreamRaw)
	}

	bindAddr := envOr("EDGE_BIND", "127.0.0.1:8081")
	srv := &http.Server{
		Addr:              bindAddr,
		Handler:           NewHandler(pubKey, upstream, time.Now),
		ReadHeaderTimeout: serverReadTimeout,
		ReadTimeout:       serverReadTimeout,
		WriteTimeout:      5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
	}()

	log.Printf("coppervein ed25519_verifier listening on %s -> %s", bindAddr, upstream.String())
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("server error: %v", err)
	}
}
