package speech

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	infra "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/speech"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
)

func TestFishVoiceSelectionPlaybackAndReuse(t *testing.T) {
	const voiceID = "0123456789abcdef0123456789abcdef"
	var requests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/model":
			io.WriteString(w, `{"items":[{"_id":"`+voiceID+`","title":"中文朗读","state":"trained","type":"tts","visibility":"public"}]}`)
		case "/v1/tts":
			requests.Add(1)
			var body struct {
				Voice string `json:"reference_id"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Voice != voiceID || r.Header.Get("model") != "s3-pro-free" {
				t.Error("synthesis did not use the selected voice and free model")
			}
			w.Header().Set("Content-Type", "audio/pcm")
			w.Write([]byte{1, 2, 3, 4})
		default:
			t.Errorf("unexpected upstream path %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	store, err := infra.NewFileStore(t.TempDir(), 1<<20, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	p := &infra.DynamicProvider{ResolveSnapshot: func() (domain.Provider, bool, bool) {
		return infra.NewFishAudio(infra.ProviderConfig{BaseURL: upstream.URL, APIKey: "test-only"}, upstream.Client()), false, true
	}}
	service := app.NewService(t.Context(), func() app.Config {
		return app.Config{SelectedTTSProvider: "fish-audio", CapabilitySigningKey: "test-installation"}
	}, map[string]domain.Provider{"fish-audio": p}, testBilling{}, testBilling{}, store)
	defer service.Close()
	router := gin.New()
	auth := router.Group(app.APIBasePath, func(c *gin.Context) { c.Set(middleware.ContextKeyUserID, uint(1)); c.Next() })
	NewModule(NewHandler(service)).RegisterRoutes(auth, router.Group(app.APIBasePath))
	call := func(method, path, payload string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, path, strings.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s: %d %s", method, path, rec.Code, rec.Body.String())
		}
		return rec
	}
	voices := call("GET", app.APIBasePath+"/speech/tts/voices?provider=fish-audio", "")
	if !strings.Contains(voices.Body.String(), voiceID) || requests.Load() != 0 {
		t.Fatal("voice search must not synthesize audio")
	}
	capabilities := call("GET", app.APIBasePath+"/speech/capabilities", "")
	var config struct {
		Data struct {
			TTS []struct {
				ID                   string `json:"id"`
				ConfigurationVersion string `json:"configuration_version"`
			} `json:"tts"`
		} `json:"data"`
	}
	if err := json.Unmarshal(capabilities.Body.Bytes(), &config); err != nil || len(config.Data.TTS) != 1 || config.Data.TTS[0].ID != "fish-audio" || config.Data.TTS[0].ConfigurationVersion == "" {
		t.Fatalf("expected Fish Audio configuration version: %s (%v)", capabilities.Body, err)
	}
	payload := TTSInput{Text: "测试", Provider: "fish-audio", Voice: voiceID, RequestID: "first", ConfigurationVersion: config.Data.TTS[0].ConfigurationVersion}
	play := func() TTSResult {
		t.Helper()
		raw, _ := json.Marshal(payload)
		out := call("POST", app.APIBasePath+"/speech/tts", string(raw))
		var envelope struct{ Data TTSResult }
		if err := json.Unmarshal(out.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		return envelope.Data
	}
	first := play()
	audio := call("GET", first.MediaURL, "")
	if audio.Header().Get("Content-Type") != "audio/wav" || audio.Body.Len() != 48 || !bytes.Equal(audio.Body.Bytes()[44:], []byte{1, 2, 3, 4}) {
		t.Fatal("incomplete playback")
	}
	payload.RequestID = "reply-reopened"
	if again := play(); !again.CacheHit || again.ID != first.ID || again.AudioBytes != int64(audio.Body.Len()) || requests.Load() != 1 {
		t.Fatalf("replay submitted another synthesis: %+v", again)
	}
}
