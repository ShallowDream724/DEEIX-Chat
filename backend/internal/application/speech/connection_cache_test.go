package speech_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	infra "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/speech"
)

type scopedProvider struct {
	*provider
	identity string
}

func (p *scopedProvider) CacheIdentity(string) string { return p.identity }

func TestTTSDefaultChangeRejectsStaleConfigurationAndReusesExplicitVoice(t *testing.T) {
	voices := make(chan string, 4)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Voice string `json:"voice_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			http.Error(w, "invalid test request", http.StatusBadRequest)
			return
		}
		voices <- payload.Voice
		w.Header().Set("Content-Type", "audio/wav")
		_, _ = io.WriteString(w, "audio for "+payload.Voice)
	}))
	t.Cleanup(upstream.Close)
	voice := "stella"
	provider := &infra.DynamicProvider{Resolve: func() domain.Provider {
		return infra.NewDeepSeek(infra.ProviderConfig{BaseURL: upstream.URL, APIKey: "test-key", DefaultVoice: voice}, upstream.Client())
	}}
	s, b, _ := controlledTTSService(t, func() app.Config {
		return app.Config{SelectedTTSProvider: "deepseek", CapabilitySigningKey: "test-installation-key"}
	}, map[string]domain.Provider{"deepseek": provider})
	assertTraffic := func(want int) {
		t.Helper()
		b.mu.Lock()
		defer b.mu.Unlock()
		if len(voices) != want || len(b.authorized) != want || len(b.usages) != want {
			t.Fatalf("upstream called %d times, authorized %d, settled %d, want %d each", len(voices), len(b.authorized), len(b.usages), want)
		}
	}
	input := app.TTSInput{Provider: "deepseek", Text: "Same words", RequestID: "before-default-change", ConfigurationVersion: s.Capabilities().TTS[0].ConfigurationVersion}
	before, err := s.Synthesize(t.Context(), 1, input)
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, s, before.ID, "complete")
	assertTraffic(1)

	voice = "tide"
	fresh := s.Capabilities().TTS[0].ConfigurationVersion
	if input.ConfigurationVersion == "" || fresh == "" || fresh == input.ConfigurationVersion {
		t.Fatal("changing only the default voice did not change the public configuration version")
	}
	input.RequestID = "inherit-new-default"
	if _, err := s.Synthesize(t.Context(), 1, input); !errors.Is(err, domain.ErrTTSConfigurationChanged) {
		t.Fatalf("stale default returned %v", err)
	}
	assertTraffic(1)

	input.ConfigurationVersion = fresh
	explicit := input
	explicit.RequestID, explicit.Voice = "keep-old-voice", "stella"
	reused, err := s.Synthesize(t.Context(), 1, explicit)
	if err != nil || reused.ID != before.ID || !reused.CacheHit {
		t.Fatalf("explicit old voice did not reuse previously synthesized audio: %+v, %v", reused, err)
	}
	assertTraffic(1)

	inherited, err := s.Synthesize(t.Context(), 1, input)
	if err != nil || inherited.ID == before.ID || inherited.CacheHit {
		t.Fatalf("new default voice did not get its own synthesis: %+v, %v", inherited, err)
	}
	waitStatus(t, s, inherited.ID, "complete")
	assertTraffic(2)
	if oldVoice, newVoice := <-voices, <-voices; oldVoice != "stella" || newVoice != "tide" {
		t.Fatalf("unexpected upstream voices %q and %q", oldVoice, newVoice)
	}
}

func TestTTSCacheSeparatesConnectionsWithoutResubmittingRequestIDs(t *testing.T) {
	store, err := infra.NewFileStore(t.TempDir(), 1<<20, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	makeProvider := func(scope string) *scopedProvider {
		return &scopedProvider{identity: scope, provider: &provider{synth: func(context.Context) (io.ReadCloser, string, error) {
			return io.NopCloser(strings.NewReader("audio")), "audio/wav", nil
		}}}
	}
	first, second := makeProvider("first-connection"), makeProvider("second-connection")
	current := first
	b := &billing{}
	cfg := func() app.Config { return app.Config{CapabilitySigningKey: "test-installation-key"} }
	s := app.NewService(t.Context(), cfg, map[string]domain.Provider{"deepseek": &infra.DynamicProvider{Resolve: func() domain.Provider { return current }}}, b, b, store)
	defer s.Close()
	version := s.Capabilities().TTS[0].ConfigurationVersion
	if version == "" || version == first.identity {
		t.Fatal("missing opaque configuration version")
	}
	input := app.TTSInput{Provider: "deepseek", Text: "hello", RequestID: "first-request", ConfigurationVersion: version}
	one, err := s.Synthesize(t.Context(), 1, input)
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, s, one.ID, "complete")
	input.RequestID = "same-connection"
	reused, err := s.Synthesize(t.Context(), 1, input)
	if err != nil || reused.ID != one.ID || first.calls.Load() != 1 {
		t.Fatal("same connection did not reuse", err)
	}
	current = second
	input.RequestID = "new-connection"
	if _, err := s.Synthesize(t.Context(), 1, input); !errors.Is(err, domain.ErrTTSConfigurationChanged) || second.calls.Load() != 0 {
		t.Fatal("stale capability sent a request using the new configuration", err)
	}
	input.ConfigurationVersion = s.Capabilities().TTS[0].ConfigurationVersion
	two, err := s.Synthesize(t.Context(), 1, input)
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, s, two.ID, "complete")
	if two.ID == one.ID || second.calls.Load() != 1 {
		t.Fatal("cache leaked across connections")
	}
	input.RequestID = "first-request"
	if _, err := s.Synthesize(t.Context(), 1, input); !errors.Is(err, domain.ErrConflict) {
		t.Fatal("changed credentials silently retried an existing request", err)
	}
	if second.calls.Load() != 1 {
		t.Fatal("request identity was billed again")
	}
}
