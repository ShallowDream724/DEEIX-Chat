package speech_test

import (
	"context"
	"errors"
	"io"
	"testing"
	"time"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	infra "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/speech"
)

type directProvider struct{ id string }

func (p *directProvider) ASRCapability() *domain.Capability {
	return &domain.Capability{ID: p.id, Streaming: true, Formats: []string{"opus"}, SampleRate: 16000}
}
func (p *directProvider) TTSCapability() *domain.Capability { return nil }
func (p *directProvider) Transcribe(context.Context, domain.Audio) (domain.Transcript, error) {
	return domain.Transcript{}, domain.ErrUnavailable
}
func (p *directProvider) Stream(context.Context, domain.StreamRequest, <-chan []byte, func(domain.Event) error) (domain.Transcript, error) {
	return domain.Transcript{}, nil
}
func (p *directProvider) Synthesize(context.Context, domain.Synthesis) (io.ReadCloser, string, error) {
	return nil, "", domain.ErrUnavailable
}

type stubBilling struct{}

func (stubBilling) Authorize(context.Context, domain.Access) (domain.BillingTicket, error) {
	return domain.BillingTicket{}, nil
}
func (stubBilling) Record(context.Context, domain.Usage) error { return nil }

func capabilities(t *testing.T, cfg app.Config, providers map[string]domain.Provider) app.Capabilities {
	t.Helper()
	s := app.NewService(t.Context(), func() app.Config { return cfg }, providers, stubBilling{}, stubBilling{}, nil)
	return s.Capabilities()
}

func TestAndroidInputMethodTransportFollowsBilling(t *testing.T) {
	for _, provider := range []string{"wetype", "doubao-ime"} {
		providers := map[string]domain.Provider{provider: &directProvider{id: provider}}
		for billed, want := range map[bool]string{false: "direct", true: "relay"} {
			caps := capabilities(t, app.Config{SelectedInputProvider: provider, ChargeASR: billed}, providers)
			if len(caps.ASR) != 1 || caps.ASR[0].ID != provider || caps.ASR[0].AndroidTransport != want {
				t.Fatalf("%s billed=%t: ASR = %+v, want transport %q", provider, billed, caps.ASR, want)
			}
		}
	}
}

func TestAndroidDirectStaysOffForRelayOnlyChannels(t *testing.T) {
	for _, provider := range []string{"browser", "deepseek"} {
		providers := map[string]domain.Provider{}
		if provider != "browser" {
			providers[provider] = &directProvider{id: provider}
		}
		caps := capabilities(t, app.Config{SelectedInputProvider: provider}, providers)
		if len(caps.ASR) != 1 || caps.ASR[0].AndroidTransport != "" {
			t.Fatalf("%s: unexpected Android transport: %+v", provider, caps.ASR)
		}
	}
}

func TestRelayAdmissionUsesCurrentAndroidBillingPolicy(t *testing.T) {
	for _, provider := range []string{"wetype", "doubao-ime"} {
		cfg := app.Config{SelectedInputProvider: provider, ChargeASR: true}
		store, err := infra.NewFileStore(t.TempDir(), 1<<20, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		s := app.NewService(t.Context(), func() app.Config { return cfg }, map[string]domain.Provider{provider: &directProvider{id: provider}}, stubBilling{}, stubBilling{}, store)
		t.Cleanup(func() { _ = s.Close() })
		in := app.SessionInput{Provider: provider, Format: "opus", DraftID: "draft", ClientPlatform: "android"}
		if _, err := s.CreateSession(t.Context(), 1, in); err != nil {
			t.Fatal(err)
		}
		cfg.ChargeASR = false
		if session, err := s.CreateSession(t.Context(), 2, in); !errors.Is(err, domain.ErrProviderChanged) || session.ID != "" {
			t.Fatalf("%s stale Android relay: session=%q err=%v", provider, session.ID, err)
		}
		in.ClientPlatform = "" // The existing Web client.
		if _, err := s.CreateSession(t.Context(), 2, in); err != nil {
			t.Fatalf("%s Web relay: %v", provider, err)
		}
	}
}

func TestRelayFieldsStayIntactWhenDirectIsAnnounced(t *testing.T) {
	providers := map[string]domain.Provider{"doubao-ime": &directProvider{id: "doubao-ime"}}
	caps := capabilities(t, app.Config{SelectedInputProvider: "doubao-ime", MaxRecordingSeconds: 60}, providers)
	if len(caps.ASR) != 1 {
		t.Fatalf("asr entries = %d, want 1", len(caps.ASR))
	}
	entry := caps.ASR[0]
	// Old clients read only these fields; direct must not alter them.
	if !entry.Streaming || len(entry.Formats) != 1 || entry.Formats[0] != "opus" {
		t.Fatalf("relay shape changed: %+v", entry)
	}
	if entry.MaxDurationMS != 60000 || caps.MaxRecordingDurationMS != 60000 {
		t.Fatalf("duration = %d/%d, want 60000", entry.MaxDurationMS, caps.MaxRecordingDurationMS)
	}
}
