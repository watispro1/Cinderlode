package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func testKeypair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ed25519 keypair: %v", err)
	}
	return pub, priv
}

func signRequest(priv ed25519.PrivateKey, ts string, body []byte) string {
	msg := make([]byte, 0, len(ts)+len(body))
	msg = append(msg, ts...)
	msg = append(msg, body...)
	return hex.EncodeToString(ed25519.Sign(priv, msg))
}

func newMockCore(t *testing.T, hits *atomic.Int64) (*httptest.Server, *url.URL) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case "/healthz":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case "/interactions":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"type":1}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatalf("parse mock upstream URL: %v", err)
	}
	return srv, u
}

func TestValidPingForwarded(t *testing.T) {
	pub, priv := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	body := []byte(`{"type":1}`)
	ts := strconv.FormatInt(fixedNow.Unix(), 10)
	sig := signRequest(priv, ts, body)

	req := httptest.NewRequest(http.MethodPost, "/interactions", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Signature-Ed25519", sig)
	req.Header.Set("X-Signature-Timestamp", ts)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body=%q)", rec.Code, rec.Body.String())
	}
	if strings.TrimSpace(rec.Body.String()) != `{"type":1}` {
		t.Fatalf("expected {\"type\":1}, got %q", rec.Body.String())
	}
	if hits.Load() != 1 {
		t.Fatalf("expected upstream to be called once, got %d", hits.Load())
	}
}

func TestInvalidSignatureRejected(t *testing.T) {
	pub, priv := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	ts := strconv.FormatInt(fixedNow.Unix(), 10)
	sig := signRequest(priv, ts, []byte(`{"type":1}`))

	req := httptest.NewRequest(http.MethodPost, "/interactions", strings.NewReader(`{"type":2}`))
	req.Header.Set("X-Signature-Ed25519", sig)
	req.Header.Set("X-Signature-Timestamp", ts)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", rec.Code)
	}
	if hits.Load() != 0 {
		t.Fatalf("expected upstream NOT to be called, got %d", hits.Load())
	}
}

func TestMissingHeadersRejected(t *testing.T) {
	pub, _ := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	req := httptest.NewRequest(http.MethodPost, "/interactions", strings.NewReader(`{"type":1}`))
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", rec.Code)
	}
	if hits.Load() != 0 {
		t.Fatalf("expected upstream NOT to be called, got %d", hits.Load())
	}
}

func TestMalformedSignatureRejected(t *testing.T) {
	pub, _ := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)
	ts := strconv.FormatInt(fixedNow.Unix(), 10)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	cases := []string{
		"abc",                               // odd-length hex
		"zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",  // non-hex
		strings.Repeat("ab", 32),            // 32 bytes instead of 64
	}
	for _, badSig := range cases {
		req := httptest.NewRequest(http.MethodPost, "/interactions", strings.NewReader(`{"type":1}`))
		req.Header.Set("X-Signature-Ed25519", badSig)
		req.Header.Set("X-Signature-Timestamp", ts)
		rec := httptest.NewRecorder()

		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("sig %q: expected 401, got %d", badSig, rec.Code)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("expected upstream NOT to be called, got %d", hits.Load())
	}
}

func TestTimestampReplayRejected(t *testing.T) {
	pub, priv := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	body := []byte(`{"type":1}`)
	badTimestamps := []string{
		strconv.FormatInt(fixedNow.Unix()-6, 10), // stale (>5s)
		strconv.FormatInt(fixedNow.Unix()+6, 10), // future (>5s)
		"not-a-timestamp",
		"-100",
	}
	for _, ts := range badTimestamps {
		req := httptest.NewRequest(http.MethodPost, "/interactions", bytes.NewReader(body))
		req.Header.Set("X-Signature-Ed25519", signRequest(priv, ts, body))
		req.Header.Set("X-Signature-Timestamp", ts)
		rec := httptest.NewRecorder()

		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("timestamp %q: expected 401, got %d", ts, rec.Code)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("expected upstream NOT to be called, got %d", hits.Load())
	}
}

func TestOversizedBodyRejected(t *testing.T) {
	pub, priv := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	bigBody := bytes.Repeat([]byte("a"), (1<<20)+1)
	ts := strconv.FormatInt(fixedNow.Unix(), 10)

	req := httptest.NewRequest(http.MethodPost, "/interactions", bytes.NewReader(bigBody))
	req.Header.Set("X-Signature-Ed25519", signRequest(priv, ts, bigBody))
	req.Header.Set("X-Signature-Timestamp", ts)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d", rec.Code)
	}
	if hits.Load() != 0 {
		t.Fatalf("expected upstream NOT to be called, got %d", hits.Load())
	}
}

func TestDisallowedMethodRejected(t *testing.T) {
	pub, _ := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	req := httptest.NewRequest(http.MethodGet, "/interactions", nil)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405, got %d", rec.Code)
	}
	if hits.Load() != 0 {
		t.Fatalf("expected upstream NOT to be called, got %d", hits.Load())
	}
}

func TestUpstreamUnavailableReturns502(t *testing.T) {
	pub, priv := testKeypair(t)
	srv := httptest.NewServer(http.NotFoundHandler())
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	srv.Close() // closed before request

	fixedNow := time.Unix(1_767_000_000, 0)
	h := NewHandler(pub, u, func() time.Time { return fixedNow })
	body := []byte(`{"type":1}`)
	ts := strconv.FormatInt(fixedNow.Unix(), 10)

	req := httptest.NewRequest(http.MethodPost, "/interactions", bytes.NewReader(body))
	req.Header.Set("X-Signature-Ed25519", signRequest(priv, ts, body))
	req.Header.Set("X-Signature-Timestamp", ts)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d", rec.Code)
	}
}

func TestHealthzPassthrough(t *testing.T) {
	pub, _ := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	b, _ := io.ReadAll(rec.Body)
	if strings.TrimSpace(string(b)) != `{"status":"ok"}` {
		t.Fatalf("expected healthz json, got %q", string(b))
	}
	if hits.Load() != 1 {
		t.Fatalf("expected upstream to be called once, got %d", hits.Load())
	}
}
