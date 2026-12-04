package settings

import (
	"testing"
	"time"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/settings"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
)

func TestFishAudioFreeModelMovesToItsReplacement(t *testing.T) {
	created := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name, stored, want string
		edited             bool
	}{
		{"seeded old default", "s2.1-pro-free", config.DefaultFishAudioTTSModel, false},
		{"saved old free model", " s2.1-pro-free ", config.DefaultFishAudioTTSModel, true},
		{"paid model", "s2.1-pro", "s2.1-pro", true},
		{"gateway model", "gateway/s2.1-pro-free", "gateway/s2.1-pro-free", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			updated := created
			if tc.edited {
				updated = created.Add(time.Minute)
			}
			repo := newSettingsSeedRepo(domain.SystemSetting{Namespace: "speech", Key: "fish_audio_model", Value: tc.stored, CreatedAt: created, UpdatedAt: updated})
			s := NewService(repo, nil)
			for range 2 {
				if err := s.Seed(t.Context()); err != nil {
					t.Fatal(err)
				}
				if got := repo.items["speech:fish_audio_model"].Value; got != tc.want {
					t.Fatalf("got %q, want %q", got, tc.want)
				}
			}
		})
	}
	if config.DefaultFishAudioTTSModel != "s3-pro-free" {
		t.Fatalf("default model = %q", config.DefaultFishAudioTTSModel)
	}
}

func TestFishAudioSpeedAcceptsOuterSteps(t *testing.T) {
	for _, value := range []string{"x-slow", "slow", "normal", "fast", "x-fast"} {
		if err := validatePatchItem(PatchItem{Namespace: "speech", Key: "fish_audio_speed", Value: value}); err != nil {
			t.Errorf("fish_audio_speed rejected %q: %v", value, err)
		}
	}
}
