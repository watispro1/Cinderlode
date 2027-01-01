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

func TestParsePublicKeyValidation(t *testing.T) {
	if _, err := parsePublicKey(""); err == nil {
		t.Fatal("expected error for empty public key")
	}
	if _, err := parsePublicKey("not-hex"); err == nil {
		t.Fatal("expected error for non-hex public key")
	}
	if _, err := parsePublicKey(strings.Repeat("ab", 16)); err == nil {
		t.Fatal("expected error for short public key")
	}
	pub, _ := testKeypair(t)
	parsed, err := parsePublicKey(hex.EncodeToString(pub))
	if err != nil {
		t.Fatalf("expected valid public key to parse, got %v", err)
	}
	if !bytes.Equal(parsed, pub) {
		t.Fatal("parsed public key mismatch")
	}
}

type panicReader struct{}

func (panicReader) Read([]byte) (int, error) {
	panic("body should not be read when ContentLength exceeds maxBodyBytes")
}
func (panicReader) Close() error { return nil }

func TestContentLengthRejectedBeforeRead(t *testing.T) {
	pub, _ := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)
	ts := strconv.FormatInt(fixedNow.Unix(), 10)

	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })
	req := httptest.NewRequest(http.MethodPost, "/interactions", nil)
	req.Body = panicReader{}
	req.ContentLength = maxBodyBytes + 1
	req.Header.Set("X-Signature-Ed25519", strings.Repeat("00", ed25519.SignatureSize))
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

func TestUpstreamTimeoutReturns504(t *testing.T) {
	pub, priv := testKeypair(t)
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer func() {
		close(release)
		srv.Close()
	}()
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}

	fixedNow := time.Unix(1_767_000_000, 0)
	h := newHandlerWithOptions(pub, u, func() time.Time { return fixedNow }, 100*time.Millisecond, maxConcurrentVerify)
	body := []byte(`{"type":1}`)
	ts := strconv.FormatInt(fixedNow.Unix(), 10)

	req := httptest.NewRequest(http.MethodPost, "/interactions", bytes.NewReader(body))
	req.Header.Set("X-Signature-Ed25519", signRequest(priv, ts, body))
	req.Header.Set("X-Signature-Timestamp", ts)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusGatewayTimeout {
		t.Fatalf("expected 504, got %d", rec.Code)
	}
}

func TestUnverifiedPathsNeverReachCore(t *testing.T) {
	pub, _ := testKeypair(t)
	var hits atomic.Int64
	_, upstream := newMockCore(t, &hits)
	fixedNow := time.Unix(1_767_000_000, 0)
	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })

	cases := []struct {
		method string
		path   string
		want   int
	}{
		{http.MethodPost, "/admin", http.StatusNotFound},
		{http.MethodGet, "/metrics", http.StatusNotFound},
		{http.MethodPost, "/interactions/extra", http.StatusNotFound},
		{http.MethodPost, "/healthz", http.StatusMethodNotAllowed},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s %s: expected %d, got %d", tc.method, tc.path, tc.want, rec.Code)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("expected upstream NOT to be called, got %d", hits.Load())
	}
}

func TestConcurrencyLimitReturns503(t *testing.T) {
	pub, priv := testKeypair(t)
	entered := make(chan struct{})
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-release
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"type":1}`))
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)

	fixedNow := time.Unix(1_767_000_000, 0)
	h := newHandlerWithOptions(pub, u, func() time.Time { return fixedNow }, upstreamTimeout, 1)
	body := []byte(`{"type":1}`)
	ts := strconv.FormatInt(fixedNow.Unix(), 10)
	sig := signRequest(priv, ts, body)

	done := make(chan int, 1)
	go func() {
		req := httptest.NewRequest(http.MethodPost, "/interactions", bytes.NewReader(body))
		req.Header.Set("X-Signature-Ed25519", sig)
		req.Header.Set("X-Signature-Timestamp", ts)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		done <- rec.Code
	}()

	<-entered
	req2 := httptest.NewRequest(http.MethodPost, "/interactions", bytes.NewReader(body))
	req2.Header.Set("X-Signature-Ed25519", sig)
	req2.Header.Set("X-Signature-Timestamp", ts)
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)

	close(release)
	firstCode := <-done
	if firstCode != http.StatusOK {
		t.Fatalf("expected first request 200, got %d", firstCode)
	}
	if rec2.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected second concurrent request 503, got %d", rec2.Code)
	}
}

func FuzzVerifyHandler(f *testing.F) {
	f.Add("", "", []byte{})
	f.Add("deadbeef", "1767000000", []byte(`{"type":1}`))
	f.Add("not-hex!", "not-a-timestamp", []byte("corrupt"))
	f.Add("00", "-99999999999999999999", []byte{0xff, 0x00, 0xfe})

	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		f.Fatalf("generate key: %v", err)
	}
	upstream, err := url.Parse("http://127.0.0.1:1")
	if err != nil {
		f.Fatalf("parse url: %v", err)
	}
	fixedNow := time.Unix(1_767_000_000, 0)
	h := NewHandler(pub, upstream, func() time.Time { return fixedNow })

	f.Fuzz(func(t *testing.T, sigHex string, ts string, body []byte) {
		req := httptest.NewRequest(http.MethodPost, "/interactions", bytes.NewReader(body))
		req.Header.Set("X-Signature-Ed25519", sigHex)
		req.Header.Set("X-Signature-Timestamp", ts)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusOK {
			t.Fatalf("fuzzed unsigned input unexpectedly returned 200 (sig=%q ts=%q)", sigHex, ts)
		}
	})
}
