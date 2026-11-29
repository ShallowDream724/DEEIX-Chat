package speech

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
)

func TestDeepSeekTTSModelOverrideIsLimitedToCompatibleGateways(t *testing.T) {
	for _, tc := range []struct{ base, configured, want string }{
		{"https://api.deepseek.com/v1", "paid-reader", ""},
		{"https://gateway.example/v1", "", ""},
		{"https://gateway.example/v1", "paid-reader", "paid-reader"},
	} {
		transport := mimoTestTransport(func(r *http.Request) (*http.Response, error) {
			var payload map[string]json.RawMessage
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatal(err)
			}
			model, present := payload["model"]
			if present != (tc.want != "") || present && string(model) != `"`+tc.want+`"` {
				t.Fatalf("%s: unexpected model %s", tc.base, model)
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("audio"))}, nil
		})
		cfg := ProviderConfig{BaseURL: tc.base, Model: tc.configured, APIKey: "test-key"}
		p := NewDeepSeek(cfg, &http.Client{Transport: transport})
		body, _, err := p.Synthesize(t.Context(), domain.Synthesis{Text: "test", Format: "wav", Voice: "stella"})
		if err != nil {
			t.Fatal(err)
		}
		body.Close()
		cfg.Model = ""
		unchanged := NewDeepSeek(cfg, nil)
		if (p.CacheIdentity("tts") != unchanged.CacheIdentity("tts")) != (tc.want != "") || p.CacheIdentity("asr") != unchanged.CacheIdentity("asr") {
			t.Fatal("connection identity does not match the wire protocol")
		}
	}
}

func TestMiMoSelectedModelOnWireAndVoiceDesignOmitsPreset(t *testing.T) {
	for _, model := range []string{"custom-paid-model", mimoVoiceDesignModel} {
		t.Run(model, func(t *testing.T) {
			client := &http.Client{Transport: mimoTestTransport(func(r *http.Request) (*http.Response, error) {
				var req struct {
					Model    string
					Audio    map[string]string
					Messages []mimoMessage
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Fatal(err)
				}
				voice, hasVoice := req.Audio["voice"]
				if req.Model != model || hasVoice != (model != mimoVoiceDesignModel) || hasVoice && voice != MiMoDefaultVoice ||
					len(req.Messages) != 2 || req.Messages[1].Content != "朗读测试" || !strings.Contains(req.Messages[0].Content, "明亮") {
					t.Fatalf("wrong model, voice or text: %+v", req)
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(mimoAudioEvent([]byte{0, 0}) + mimoStopEvent))}, nil
			})}
			defaults := ProviderConfig{APIKey: "test-only"}
			cfg := defaults
			cfg.Model = model
			p := NewMiMo(cfg, client)
			if p.TTSCapability().Model != model || p.CacheIdentity("tts") == NewMiMo(defaults, client).CacheIdentity("tts") {
				t.Fatal("model identity missing")
			}
			audio, _, err := p.Synthesize(t.Context(), domain.Synthesis{Text: "朗读测试", Style: "明亮"})
			if err != nil {
				t.Fatal(err)
			}
			defer audio.Close()
			if _, err = io.Copy(io.Discard, audio); err != nil {
				t.Fatal(err)
			}
		})
	}
}
