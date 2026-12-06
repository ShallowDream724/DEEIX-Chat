package speech

import (
	"bytes"
	"encoding/binary"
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
	pcm := make([]byte, 36_000*2)
	for frame := 0; frame < len(pcm)/2; frame++ {
		binary.LittleEndian.PutUint16(pcm[frame*2:], uint16(frame*997))
	}
	wantWAV := append(testWAV()[:44:44], pcm...)
	chunkEnds := map[string][]int{
		"测试":        {len(pcm)},
		"拆分 PCM 样本": {1, 16, 33, 511, 1_024, len(pcm)},
		"跨过读取缓冲区":   {32_767, 32_769, 65_537, len(pcm)},
	}
	var requests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/model":
			io.WriteString(w, `{"items":[{"_id":"`+voiceID+`","title":"中文朗读","state":"trained","type":"tts","visibility":"public"}]}`)
		case "/v1/tts":
			requests.Add(1)
			var body struct {
				Text       string `json:"text"`
				Voice      string `json:"reference_id"`
				Format     string `json:"format"`
				SampleRate int    `json:"sample_rate"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Voice != voiceID || r.Header.Get("model") != "s3-pro-free" || body.Format != "pcm" || body.SampleRate != 24_000 {
				t.Error("synthesis did not request 24 kHz PCM with the selected voice and free model")
			}
			w.Header().Set("Content-Type", "audio/pcm")
			ends := chunkEnds[body.Text]
			if len(ends) == 0 {
				t.Errorf("unexpected synthesis text %q", body.Text)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			start := 0
			for _, end := range ends {
				_, _ = w.Write(pcm[start:end])
				w.(http.Flusher).Flush()
				start = end
			}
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
	router.Use(middleware.Compress())
	auth := router.Group(app.APIBasePath, func(c *gin.Context) { c.Set(middleware.ContextKeyUserID, uint(1)); c.Next() })
	NewModule(NewHandler(service)).RegisterRoutes(auth, router.Group(app.APIBasePath))
	call := func(t *testing.T, method, path, payload, accept string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, path, strings.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", accept)
		req.Header.Set("Accept-Encoding", "gzip")
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s: %d %s", method, path, rec.Code, rec.Body.String())
		}
		return rec
	}
	voices := call(t, "GET", app.APIBasePath+"/speech/tts/voices?provider=fish-audio", "", "")
	if !strings.Contains(voices.Body.String(), voiceID) || requests.Load() != 0 {
		t.Fatal("voice search must not synthesize audio")
	}
	capabilities := call(t, "GET", app.APIBasePath+"/speech/capabilities", "", "")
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
		out := call(t, "POST", ttsPath, string(raw), "")
		var envelope struct{ Data TTSResult }
		if err := json.Unmarshal(out.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		return envelope.Data
	}
	checkWAV := func(t *testing.T, audio *httptest.ResponseRecorder) {
		t.Helper()
		if encoding := audio.Header().Get("Content-Encoding"); encoding != "" {
			t.Fatalf("unexpected WAV content encoding %q", encoding)
		}
		if audio.Header().Get("Content-Type") != "audio/wav" || !bytes.Equal(audio.Body.Bytes(), wantWAV) {
			t.Fatalf("wanted %d byte-for-byte WAV bytes, received %d bytes of %q", len(wantWAV), audio.Body.Len(), audio.Header().Get("Content-Type"))
		}
	}
	first := play()
	audio := call(t, "GET", first.MediaURL, "", "")
	checkWAV(t, audio)
	payload.RequestID = "reply-reopened"
	if again := play(); !again.CacheHit || again.ID != first.ID || again.AudioBytes != int64(audio.Body.Len()) || requests.Load() != 1 {
		t.Fatalf("replay submitted another synthesis: %+v", again)
	}
	for _, text := range []string{"拆分 PCM 样本", "跨过读取缓冲区"} {
		t.Run(text, func(t *testing.T) {
			payload.Text, payload.RequestID = text, text
			raw, err := json.Marshal(payload)
			if err != nil {
				t.Fatal(err)
			}
			stream := call(t, "POST", ttsPath, string(raw), "audio/wav")
			checkWAV(t, stream)
			id := stream.Header().Get(synthesisIDHeader)
			if id == "" {
				t.Fatal("missing synthesis ID on the negotiated WAV response")
			}
			checkWAV(t, call(t, "GET", ttsPath+"/"+id+"/audio", "", ""))
		})
	}
	if count := requests.Load(); count != 3 {
		t.Fatalf("got %d upstream syntheses, want one per chunking pattern", count)
	}
}
