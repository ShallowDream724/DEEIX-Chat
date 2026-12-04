package speech_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"testing/synctest"
	"time"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	infra "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/speech"
)

type controlledStreamProvider struct {
	provider
	run func(context.Context, <-chan []byte) error
}

func (p *controlledStreamProvider) Stream(ctx context.Context, _ domain.StreamRequest, frames <-chan []byte, _ func(domain.Event) error) (domain.Transcript, error) {
	return domain.Transcript{}, p.run(ctx, frames)
}

func TestStreamStallMeasuresProviderProgress(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		allowFrame := make(chan struct{})
		p := &controlledStreamProvider{run: func(ctx context.Context, frames <-chan []byte) error {
			select {
			case <-allowFrame:
				<-frames
			case <-ctx.Done():
				return ctx.Err()
			}
			<-ctx.Done()
			return fmt.Errorf("waiting for the next frame: %w", ctx.Err())
		}}
		s, b, session, input := controlledSpeechSession(t, dir, p)
		defer s.Close()
		frames := make(chan []byte, 2)
		done := make(chan error, 1)
		go func() {
			done <- s.Stream(t.Context(), 1, session.ID, frames, func(domain.Event) error { return nil })
		}()
		assertPending := func() {
			t.Helper()
			synctest.Wait()
			select {
			case err := <-done:
				t.Fatalf("stream stopped early: %v", err)
			default:
			}
		}

		// An idle microphone does not start the provider stall timer.
		time.Sleep(21 * time.Second)
		assertPending()
		frames <- []byte{0x98, 1}
		frames <- []byte{0x98, 2}
		time.Sleep(16 * time.Second)
		close(allowFrame)
		synctest.Wait()
		// The first handoff gets a fresh time budget for the remaining packet.
		time.Sleep(16 * time.Second)
		assertPending()
		select {
		case err := <-done:
			if !errors.Is(err, domain.ErrBackpressure) {
				t.Fatalf("wanted backpressure for a stalled packet; got %v", err)
			}
		case <-time.After(6 * time.Second):
			t.Fatal("a pending packet with no provider progress did not time out")
		}
		if len(b.usages) != 1 || b.usages[0].Status != "uncertain" || b.usages[0].ActualUnits != 20 {
			t.Fatalf("incorrect usage after stall: %+v", b.usages)
		}
		if _, err := s.CreateSession(t.Context(), 1, input); err != nil {
			t.Fatal("stalled stream retained its concurrency slot", err)
		}
	})
}

func TestStreamPreservesProviderErrorAfterCancellation(t *testing.T) {
	p := &controlledStreamProvider{run: func(ctx context.Context, _ <-chan []byte) error {
		<-ctx.Done()
		return domain.ErrUnavailable
	}}
	s, b, session, _ := controlledSpeechSession(t, t.TempDir(), p)
	defer s.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	ready := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- s.Stream(ctx, 1, session.ID, make(chan []byte), func(event domain.Event) error {
			if event.Type == "ready" {
				close(ready)
			}
			return nil
		})
	}()
	<-ready
	cancel()
	if err := <-done; !errors.Is(err, domain.ErrUnavailable) {
		t.Fatalf("cancellation hid the provider error: %v", err)
	}
	if len(b.usages) != 1 || b.usages[0].Status != "uncertain" {
		t.Fatalf("incorrect usage after provider error: %+v", b.usages)
	}
}

func controlledSpeechSession(t *testing.T, dir string, p domain.Provider) (*app.Service, *billing, app.Session, app.SessionInput) {
	t.Helper()
	store, err := infra.NewFileStore(dir, 1<<20, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	b := &billing{}
	s := app.NewService(t.Context(), func() app.Config {
		return app.Config{SelectedInputProvider: "test-relay", MaxConcurrentPerUser: 1}
	}, map[string]domain.Provider{"test-relay": p}, b, b, store)
	input := app.SessionInput{Provider: "test-relay", DraftID: "progress", Format: "opus"}
	session, err := s.CreateSession(t.Context(), 1, input)
	if err != nil {
		_ = s.Close()
		t.Fatal(err)
	}
	return s, b, session, input
}
