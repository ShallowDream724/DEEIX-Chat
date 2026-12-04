package app

import (
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
)

func TestSpeechModuleAppliesSitePlaybackDefaults(t *testing.T) {
	emptyStyle := ""
	const fishVoice = "0123456789abcdef0123456789abcdef"
	cfg := config.Config{
		StorageRootDir: t.TempDir(),
		JWTSecret:      "test-installation-key",
		Speech: config.SpeechConfig{
			InputProvider:      "deepseek",
			TTSEnabled:         true,
			DeepSeekASRAPIKey:  "test-asr-key",
			DeepSeekTTSBaseURL: "https://speech.example.test",
			DeepSeekTTSAPIKey:  "test-tts-key",
			DeepSeekTTSModel:   "gateway/tts",
			DeepSeekTTSVoice:   "tide",
			MiMoAPIKey:         "test-mimo-key",
			MiMoModel:          config.DefaultMiMoTTSModel,
			MiMoVoice:          "Mia",
			MiMoSpeed:          "slow",
			MiMoStyle:          &emptyStyle,
			FishAudioAPIKey:    "test-fish-key",
			FishAudioModel:     "s2-pro",
			FishAudioVoice:     fishVoice,
			FishAudioSpeed:     "fast",
		},
	}
	runtime := config.NewRuntime(cfg)
	service, _, _, err := newSpeechModule(t.Context(), runtime, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })

	for _, test := range []struct {
		name, provider, model, voice, speed string
		autoRead, supportsStyle             bool
	}{
		{name: "DeepSeek", provider: "deepseek", model: "gateway/tts", voice: "tide"},
		{name: "MiMo preset", provider: "mimo", model: config.DefaultMiMoTTSModel, voice: "Mia", speed: "slow", autoRead: true, supportsStyle: true},
		{name: "MiMo Voice Design", provider: "mimo", model: "mimo-v2.5-tts-voicedesign", speed: "slow", autoRead: true, supportsStyle: true},
		{name: "Fish Audio", provider: "fish-audio", model: "s2-pro", voice: fishVoice, speed: "fast"},
	} {
		t.Run(test.name, func(t *testing.T) {
			cfg.Speech.TTSProvider = test.provider
			cfg.Speech.AutoReadRepliesDefault = test.autoRead
			if test.provider == "mimo" {
				cfg.Speech.MiMoModel = test.model
			}
			runtime.Store(cfg)
			capabilities := service.Capabilities()
			if capabilities.SelectedInputProvider != "deepseek" || len(capabilities.ASR) != 1 || capabilities.ASR[0].ID != "deepseek" {
				t.Fatalf("TTS configuration changed DeepSeek ASR: %+v", capabilities.ASR)
			}
			if capabilities.SelectedTTSProvider != test.provider || len(capabilities.TTS) != 1 || capabilities.AutoReadRepliesDefault != test.autoRead {
				t.Fatalf("unexpected playback selection or autoplay default: %+v", capabilities)
			}
			tts := capabilities.TTS[0]
			if tts.ID != test.provider || tts.Model != test.model || tts.DefaultVoice != test.voice || tts.DefaultSpeed != test.speed ||
				tts.SupportsStyle != test.supportsStyle || tts.DefaultStyle != "" || tts.ConfigurationVersion == "" {
				t.Fatalf("unexpected TTS defaults: %+v", tts)
			}
			if test.voice == "" && len(tts.Voices) != 0 {
				t.Fatalf("voice-design model exposed preset voices: %+v", tts.Voices)
			}
		})
	}
}
