package speech_test

import (
	"context"
	"errors"
	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	infra "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/speech"
	"sync/atomic"
	"testing"
	"time"
)

type limitProvider struct {
	provider
	packets   atomic.Int32
	waitOnEnd bool
	finishErr error
}

type handshakeProvider struct {
	provider
	started chan struct{}
	ready   chan struct{}
}

func (p *handshakeProvider) ASRCapability() *domain.Capability {
	capability := p.provider.ASRCapability()
	capability.SupportsProviderReady = true
	return capability
}

func (p *handshakeProvider) Stream(ctx context.Context, request domain.StreamRequest, frames <-chan []byte, emit func(domain.Event) error) (domain.Transcript, error) {
	close(p.started)
	select {
	case <-ctx.Done():
		return domain.Transcript{}, ctx.Err()
	case <-p.ready:
	}
	if request.OnReady != nil {
		if err := request.OnReady(); err != nil {
			return domain.Transcript{}, err
		}
	}
	return p.provider.Stream(ctx, request, frames, emit)
}

func TestStreamReadyNegotiation(t *testing.T) {
	for _, tc := range []struct {
		name         string
		waitForReady bool
		cancelEarly  bool
	}{
		{name: "legacy ready at relay"}, {name: "ready after upstream", waitForReady: true},
		{name: "cancel before upstream ready", waitForReady: true, cancelEarly: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &handshakeProvider{started: make(chan struct{}), ready: make(chan struct{})}
			b := &billing{}
			store, err := infra.NewFileStore(t.TempDir(), 1<<20, time.Hour)
			if err != nil {
				t.Fatal(err)
			}
			s := app.NewService(t.Context(), func() app.Config {
				return app.Config{SelectedInputProvider: "doubao-ime", MaxConcurrentPerUser: 1}
			}, map[string]domain.Provider{"doubao-ime": p}, b, b, store)
			defer s.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			in := app.SessionInput{Provider: "doubao-ime", Format: "opus", SampleRate: 16000, DraftID: "draft", ReadyAfterProvider: tc.waitForReady}
			session, err := s.CreateSession(ctx, 1, in)
			if err != nil || session.ReadyAfterProvider != tc.waitForReady {
				t.Fatal(session, err)
			}
			audio := make(chan []byte, 1)
			events := make(chan domain.Event, 3)
			done := make(chan error, 1)
			go func() {
				err := s.Stream(ctx, 1, session.ID, audio, func(event domain.Event) error { events <- event; return nil })
				close(events)
				done <- err
			}()
			select {
			case <-p.started:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			expectReady := func() {
				t.Helper()
				select {
				case event := <-events:
					if event.Type != "ready" || event.Sequence != 1 {
						t.Fatal(event)
					}
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
			}
			if tc.waitForReady {
				select {
				case event := <-events:
					t.Fatalf("premature readiness: %+v", event)
				default:
				}
			} else {
				expectReady()
			}
			wantDuration := int64(20)
			if tc.cancelEarly {
				wantDuration = 0
				if err := s.CancelSession(ctx, 1, session.ID); err != nil {
					t.Fatal(err)
				}
				if err := <-done; !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
			} else {
				close(p.ready)
				if tc.waitForReady {
					expectReady()
				}
				audio <- []byte{0x98, 1}
				close(audio)
				if err := <-done; err != nil {
					t.Fatal(err)
				}
				if partial, final := <-events, <-events; partial.Type != "transcript" || final.Type != "final" || final.Sequence != 3 {
					t.Fatal(partial, final)
				}
			}
			if len(b.usages) != 1 || b.usages[0].ActualUnits != wantDuration {
				t.Fatal(b.usages)
			}
			if _, err := s.CreateSession(ctx, 1, in); err != nil {
				t.Fatal("finished stream retained its concurrency slot", err)
			}
		})
	}
}

func (p *limitProvider) Stream(ctx context.Context, _ domain.StreamRequest, frames <-chan []byte, _ func(domain.Event) error) (domain.Transcript, error) {
	for {
		select {
		case <-ctx.Done():
			return domain.Transcript{}, ctx.Err()
		case _, ok := <-frames:
			if !ok {
				if p.waitOnEnd {
					<-ctx.Done()
					return domain.Transcript{}, ctx.Err()
				}
				return domain.Transcript{Text: "last encoded syllable", Final: true}, p.finishErr
			}
			p.packets.Add(1)
		}
	}
}
func TestStreamDurationPreservesCodecTailAndClampsUsage(t *testing.T) {
	for _, tt := range []struct {
		name       string
		packets    int
		closeInput bool
		wantErr    error
		wait       bool
		upstream   error
		seconds    int
	}{
		{name: "exact", packets: 50, closeInput: true},
		{name: "webcodecs flush", packets: 51, closeInput: true},
		{name: "real 120 second webcodecs flush", packets: 6001, closeInput: true, seconds: 120},
		{name: "maximum codec tail", packets: 54, closeInput: true},
		{name: "excess tail", packets: 55, closeInput: true, wantErr: domain.ErrDurationLimit, wait: true},
		{name: "missing finish bounded", packets: 50},
		{name: "real final error", packets: 51, closeInput: true, wantErr: domain.ErrUnavailable, upstream: domain.ErrUnavailable},
	} {
		t.Run(tt.name, func(t *testing.T) {
			seconds := tt.seconds
			if seconds == 0 {
				seconds = 1
			}
			store, e := infra.NewFileStore(t.TempDir(), 1<<20, time.Hour)
			if e != nil {
				t.Fatal(e)
			}
			p := &limitProvider{waitOnEnd: tt.wait, finishErr: tt.upstream}
			billing := &billing{}
			s := app.NewService(t.Context(), func() app.Config {
				return app.Config{SelectedInputProvider: "doubao-ime", MaxRecordingSeconds: seconds}
			}, map[string]domain.Provider{"doubao-ime": p}, billing, billing, store)
			defer s.Close()
			session, e := s.CreateSession(t.Context(), 1, app.SessionInput{Provider: "doubao-ime", Format: "opus", SampleRate: 16000, DraftID: "limit-fixture"})
			if e != nil {
				t.Fatal(e)
			}
			frames := make(chan []byte, tt.packets)
			for i := 0; i < tt.packets; i++ {
				frames <- []byte{0x98, byte(i)}
			}
			if tt.closeInput {
				close(frames)
			}
			final := false
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			e = s.Stream(ctx, 1, session.ID, frames, func(event domain.Event) error { final = event.Final; return nil })
			if !errors.Is(e, tt.wantErr) {
				t.Fatalf("got %v want %v", e, tt.wantErr)
			}
			if final != (tt.wantErr == nil) {
				t.Fatal("incorrect final event", final)
			}
			if tt.wantErr == nil && int(p.packets.Load()) != tt.packets {
				t.Fatalf("encoded tail lost: forwarded=%d input=%d", p.packets.Load(), tt.packets)
			}
			billing.mu.Lock()
			defer billing.mu.Unlock()
			if len(billing.usages) != 1 || billing.usages[0].ActualUnits != int64(seconds*1000) {
				t.Fatal("encoding tail changed effective billed duration", billing.usages)
			}
			if (billing.usages[0].Status == "complete") != (tt.wantErr == nil) {
				t.Fatal("upstream failure disguised as normal limit", billing.usages)
			}
		})
	}
}
