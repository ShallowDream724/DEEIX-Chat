package speech_test

import (
	"context"
	"io"
	"testing"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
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
	s := app.NewService(func() app.Config { return cfg }, providers, stubBilling{}, stubBilling{}, nil)
	return s.Capabilities()
}

func transportOf(caps app.Capabilities) (string, bool) {
	for _, entry := range caps.ASR {
		if entry.AndroidTransport != "" {
			return entry.AndroidTransport, entry.ID == "" // never empty in practice
		}
	}
	return "", false
}

func TestAndroidDirectTransportFollowsTheSelectedChannel(t *testing.T) {
	for _, provider := range []string{"wetype", "doubao-ime"} {
		providers := map[string]domain.Provider{provider: &directProvider{id: provider}}
		caps := capabilities(t, app.Config{SelectedInputProvider: provider, AndroidDirect: true, MaxRecordingSeconds: 120}, providers)
		if got, _ := transportOf(caps); got != app.AndroidTransportDirect {
			t.Fatalf("%s: transport = %q, want direct", provider, got)
		}
	}
}

func TestAndroidDirectStaysOffForRelayOnlyChannels(t *testing.T) {
	for _, provider := range []string{"browser", "deepseek"} {
		providers := map[string]domain.Provider{}
		if provider != "browser" {
			providers[provider] = &directProvider{id: provider}
		}
		caps := capabilities(t, app.Config{SelectedInputProvider: provider, AndroidDirect: true}, providers)
		if got, _ := transportOf(caps); got != "" {
			t.Fatalf("%s: transport = %q, want empty", provider, got)
		}
	}
}

func TestAndroidDirectIsAbsentWhenTheAdministratorDisablesIt(t *testing.T) {
	providers := map[string]domain.Provider{"wetype": &directProvider{id: "wetype"}}
	caps := capabilities(t, app.Config{SelectedInputProvider: "wetype", AndroidDirect: false}, providers)
	if got, _ := transportOf(caps); got != "" {
		t.Fatalf("transport = %q, want empty when disabled", got)
	}
}

func TestAndroidDirectIsSuppressedWhileInputBillingIsOn(t *testing.T) {
	providers := map[string]domain.Provider{"wetype": &directProvider{id: "wetype"}}
	// A direct recording bypasses CreateSession, so metering would silently
	// under-record usage.
	caps := capabilities(t, app.Config{SelectedInputProvider: "wetype", AndroidDirect: true, ChargeASR: true}, providers)
	if got, _ := transportOf(caps); got != "" {
		t.Fatalf("transport = %q, want empty while billing is on", got)
	}
}

func TestRelayFieldsStayIntactWhenDirectIsAnnounced(t *testing.T) {
	providers := map[string]domain.Provider{"doubao-ime": &directProvider{id: "doubao-ime"}}
	caps := capabilities(t, app.Config{SelectedInputProvider: "doubao-ime", AndroidDirect: true, MaxRecordingSeconds: 60}, providers)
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
