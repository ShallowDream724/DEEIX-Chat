package speech

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
)

func TestFishAudioRequestAndStreamingWAV(t *testing.T) {
	first, last := []byte{1, 2}, []byte{3, 4}
	release := make(chan struct{})
	const input = " 原文 Fish Audio，不增删。\n"
	const voiceID = "9a9cf47702da476aa4629e2506d4a857"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/proxy/v1/tts" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer test-only" ||
			r.Header.Get("model") != "s2-pro" || r.Header.Get("Content-Type") != "application/json" {
			t.Error("incorrect Fish Audio request route, headers or authentication")
		}
		var body struct {
			Text        string `json:"text"`
			ReferenceID string `json:"reference_id"`
			Format      string `json:"format"`
			SampleRate  int    `json:"sample_rate"`
			Latency     string `json:"latency"`
			Prosody     struct {
				Speed float64 `json:"speed"`
			} `json:"prosody"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if body.Text != input || body.ReferenceID != voiceID || body.Format != "pcm" || body.SampleRate != 24000 || body.Latency != "balanced" || body.Prosody.Speed != 1.2 {
			t.Errorf("unexpected synthesis payload: %+v", body)
		}
		w.Header().Set("Content-Type", "audio/pcm")
		w.Header().Set("X-Request-ID", "fish-request")
		_, _ = w.Write(first)
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		_, _ = w.Write(last)
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	provider := NewFishAudio(ProviderConfig{BaseURL: server.URL + "/proxy/v1/tts/", APIKey: "test-only", Model: "s2-pro"}, server.Client())
	stream, contentType, err := provider.Synthesize(ctx, domain.Synthesis{Text: input, Voice: strings.ToUpper(voiceID), Format: "wav", Speed: "fast"})
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if contentType != "audio/wav" || provider.TTSCapability().Model != "s2-pro" {
		t.Fatalf("content type %q, capability %+v", contentType, provider.TTSCapability())
	}
	started := make([]byte, 44+len(first))
	if _, err := io.ReadFull(stream, started); err != nil || !bytes.Equal(started[44:], first) {
		t.Fatalf("audio unavailable before synthesis finished: %x, %v", started, err)
	}
	if string(started[:4]) != "RIFF" || string(started[8:16]) != "WAVEfmt " || binary.LittleEndian.Uint32(started[24:]) != 24000 ||
		binary.LittleEndian.Uint16(started[22:]) != 1 || binary.LittleEndian.Uint16(started[34:]) != 16 || binary.LittleEndian.Uint32(started[40:]) != ^uint32(0) {
		t.Fatalf("invalid streaming WAV header: %x", started[:44])
	}
	close(release)
	rest, err := io.ReadAll(stream)
	if err != nil || !bytes.Equal(rest, last) {
		t.Fatalf("final sample bytes = %x, error = %v", rest, err)
	}
	if metadata := stream.(domain.SynthesisMetadataSource).Metadata(); metadata.RequestID != "fish-request" || metadata.Usage != nil {
		t.Fatalf("unexpected metadata: %+v", metadata)
	}
}

func TestFishAudioDefaults(t *testing.T) {
	var requests int
	audio := &mimoTrackedBody{Reader: bytes.NewReader([]byte{1, 2})}
	client := &http.Client{Transport: mimoTestTransport(func(r *http.Request) (*http.Response, error) {
		requests++
		if r.URL.String() != "https://api.fish.audio/v1/tts" || r.Header.Get("model") != "s3-pro-free" {
			t.Errorf("incorrect default endpoint or model: %s, %q", r.URL, r.Header.Get("model"))
		}
		var body map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if _, hasReference := body["reference_id"]; hasReference || string(body["prosody"]) != `{"speed":1}` {
			t.Errorf("incorrect default voice or speed: %s, %s", body["reference_id"], body["prosody"])
		}
		return &http.Response{StatusCode: http.StatusOK, Body: audio, Header: http.Header{"Content-Type": {"application/octet-stream"}}}, nil
	})}
	provider := NewFishAudio(ProviderConfig{APIKey: "test-only"}, client)
	stream, _, err := provider.Synthesize(context.Background(), domain.Synthesis{Text: "测试"})
	if err != nil {
		t.Fatal(err)
	}
	_ = stream.Close()
	if !audio.closed.Load() {
		t.Fatal("closing the WAV stream did not close the upstream body")
	}
	if _, _, err := provider.Synthesize(context.Background(), domain.Synthesis{Text: "测试", Voice: "bad-voice"}); !errors.Is(err, domain.ErrInvalid) || requests != 1 {
		t.Fatalf("invalid voice reached upstream: %d requests, error %v", requests, err)
	}
}

func TestFishAudioModelHeader(t *testing.T) {
	const model = "Future/Voice-TTS:preview"
	var requests int
	client := &http.Client{Transport: mimoTestTransport(func(r *http.Request) (*http.Response, error) {
		requests++
		if r.URL.Host != "api.fish.audio" || r.Header.Get("model") != model {
			t.Errorf("unexpected host %q or model %q", r.URL.Host, r.Header.Get("model"))
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(bytes.NewReader([]byte{1, 2})),
			Header:     http.Header{"Content-Type": {"audio/pcm"}},
		}, nil
	})}
	provider := NewFishAudio(ProviderConfig{APIKey: "test-only", Model: model}, client)
	stream, _, err := provider.Synthesize(t.Context(), domain.Synthesis{Text: "测试"})
	if err != nil {
		t.Fatal(err)
	}
	_ = stream.Close()
	if requests != 1 {
		t.Fatalf("got %d requests, want 1", requests)
	}
	for _, invalidModel := range []string{"model id", "model\r\nid", "模型", strings.Repeat("a", 257)} {
		provider := NewFishAudio(ProviderConfig{APIKey: "test-only", Model: invalidModel}, client)
		_, _, err := provider.Synthesize(t.Context(), domain.Synthesis{Text: "测试"})
		if !errors.Is(err, domain.ErrInvalid) || requests != 1 {
			t.Errorf("invalid model %q reached upstream: %d requests, error %v", invalidModel, requests, err)
		}
	}
}

func TestFishAudioConfiguredDefaultsAndExplicitOverrides(t *testing.T) {
	const siteVoice = "9a9cf47702da476aa4629e2506d4a857"
	const otherVoice = "ca3007f96ae7499ab87d27ea3599956a"
	for _, tc := range []struct {
		name, voice, speed string
		wantReference      string
		wantSpeed          float64
	}{
		{name: "omitted controls use site defaults", wantReference: siteVoice, wantSpeed: 0.85},
		{name: "explicit vendor default omits reference", voice: "default", wantSpeed: 0.85},
		{name: "explicit controls override site defaults", voice: otherVoice, speed: "normal", wantReference: otherVoice, wantSpeed: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := &http.Client{Transport: mimoTestTransport(func(r *http.Request) (*http.Response, error) {
				var body struct {
					ReferenceID *string     `json:"reference_id"`
					Prosody     fishProsody `json:"prosody"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Fatal(err)
				}
				if tc.wantReference == "" {
					if body.ReferenceID != nil {
						t.Errorf("reference_id must be omitted, got %q", *body.ReferenceID)
					}
				} else if body.ReferenceID == nil || *body.ReferenceID != tc.wantReference {
					t.Errorf("reference_id did not select %q", tc.wantReference)
				}
				if body.Prosody.Speed != tc.wantSpeed {
					t.Errorf("prosody speed is %g, want %g", body.Prosody.Speed, tc.wantSpeed)
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader([]byte{1, 2})), Header: http.Header{"Content-Type": {"audio/pcm"}}}, nil
			})}
			provider := NewFishAudio(ProviderConfig{APIKey: "test-only", DefaultVoice: " " + strings.ToUpper(siteVoice) + " ", DefaultSpeed: " SLOW "}, client)
			capability := provider.TTSCapability()
			if capability.DefaultVoice != siteVoice || capability.DefaultSpeed != "slow" || len(capability.Voices) != 2 ||
				capability.Voices[0].ID != "default" || capability.Voices[1].ID != siteVoice || !strings.Contains(capability.Voices[1].Name, siteVoice) {
				t.Fatalf("unexpected capability: %+v", capability)
			}
			stream, _, err := provider.Synthesize(t.Context(), domain.Synthesis{Text: "测试", Voice: tc.voice, Speed: tc.speed})
			if err != nil {
				t.Fatal(err)
			}
			_ = stream.Close()
		})
	}
}

func TestFishAudioErrorClassification(t *testing.T) {
	for _, tt := range []struct {
		name, contentType string
		status            int
		contentLength     int
		body              []byte
		readError         bool
		want              error
	}{
		{name: "insufficient credit", status: 402, want: domain.ErrRejected},
		{name: "concurrency limit", status: 429, want: domain.ErrRejected},
		{name: "service error", status: 503, want: domain.ErrUncertain},
		{name: "invalid MIME", status: 200, contentType: "application/json", body: []byte(`{"message":"failed"}`), want: domain.ErrUncertain},
		{name: "empty PCM", status: 200, contentType: "audio/pcm", readError: true, want: domain.ErrUncertain},
		{name: "truncated PCM sample", status: 200, contentType: "audio/pcm", body: []byte{1}, readError: true, want: domain.ErrUncertain},
		{name: "truncated HTTP body", status: 200, contentType: "application/octet-stream", contentLength: 6, body: []byte{1, 2}, readError: true, want: io.ErrUnexpectedEOF},
	} {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", tt.contentType)
				if tt.contentLength > 0 {
					w.Header().Set("Content-Length", strconv.Itoa(tt.contentLength))
				}
				w.WriteHeader(tt.status)
				_, _ = w.Write(tt.body)
			}))
			defer server.Close()
			provider := NewFishAudio(ProviderConfig{BaseURL: server.URL, APIKey: "test-only"}, server.Client())
			stream, _, err := provider.Synthesize(context.Background(), domain.Synthesis{Text: "测试"})
			if tt.readError {
				if err != nil {
					t.Fatal(err)
				}
				defer stream.Close()
				_, err = io.ReadAll(stream)
				if !errors.Is(err, domain.ErrUncertain) {
					t.Fatalf("stream failure not classified as uncertain: %v", err)
				}
			}
			if !errors.Is(err, tt.want) {
				t.Fatalf("expected %v, got %v", tt.want, err)
			}
		})
	}
}

func TestFishAudioCacheIdentityUsesUpstreamParameters(t *testing.T) {
	const endpoint = "https://api.fish.audio"
	base := NewFishAudio(ProviderConfig{BaseURL: endpoint, APIKey: "new-key", Model: "s3-pro-free"}, nil).CacheIdentity("tts")
	equivalent := NewFishAudio(ProviderConfig{BaseURL: endpoint + "/v1/tts", APIKey: "new-key"}, nil).CacheIdentity("tts")
	if base != equivalent {
		t.Fatal("equivalent upstream settings gave different cache identities")
	}
	for _, provider := range []*FishAudio{
		NewFishAudio(ProviderConfig{BaseURL: endpoint + "/proxy", APIKey: "new-key"}, nil),
		NewFishAudio(ProviderConfig{BaseURL: endpoint, APIKey: "prior-key"}, nil),
		NewFishAudio(ProviderConfig{BaseURL: endpoint, APIKey: "new-key", Model: "s2.1-pro"}, nil),
	} {
		if provider.CacheIdentity("tts") == base {
			t.Fatal("different upstream settings produced the same cache identity")
		}
	}
}

func TestFishAudioSearchVoices(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if r.Method != http.MethodGet || r.URL.Path != "/proxy/model" || r.Header.Get("Authorization") != "Bearer test-only" ||
			query.Get("title") != "中文&悦耳" || query.Get("page_size") != "20" || query.Get("page_number") != "1" || query.Get("self") != "false" {
			t.Errorf("incorrect voice catalog request: %s %s", r.Method, r.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"items":[
			{"_id":"9A9CF47702DA476AA4629E2506D4A857","title":"  清晰朗读  ","type":"tts","state":"trained","visibility":"public","description":"  平稳\n柔\u0000和\u202E，保留 <3  ","languages":[" EN ","en","zh_hant","en-US",false,null,"und","en<script>"]},
			{"_id":"9a9cf47702da476aa4629e2506d4a857","title":"重复音色","type":"tts","state":"trained","visibility":"public"},
			{"_id":"ca3007f96ae7499ab87d27ea3599956a","title":"私有音色","type":"tts","state":"trained","visibility":"private","description":"私有音色说明","languages":["zh"]},
			{"_id":"a026f4478538469a9a902a97712570c4","title":"训练中","type":"tts","state":"training","visibility":"public"},
			{"_id":"a026f4478538469a9a902a97712570c5","title":"其他类型","type":"svc","state":"trained","visibility":"public"},
			{"_id":"a026f4478538469a9a902a97712570c6","title":"已下架","type":"tts","state":"trained","visibility":"public","dmca_taken_down":true},
			{"_id":"broken-id","title":"无效音色","type":"tts","state":"trained","visibility":"public"},
			{"_id":"a026f4478538469a9a902a97712570c7","title":"可用音色","type":"tts","state":"trained","visibility":"public","description":false,"languages":{"language":"en"}},
			{"_id":"a026f4478538469a9a902a97712570c8","title":"长描述","type":"tts","state":"trained","visibility":"public","description":"`+strings.Repeat("测", fishVoiceDescriptionMaxRunes+5)+`","languages":null}
		],"total":9}`)
	}))
	defer server.Close()
	provider := NewFishAudio(ProviderConfig{BaseURL: server.URL + "/proxy/v1", APIKey: "test-only"}, server.Client())
	voices, err := provider.SearchVoices(t.Context(), " 中文&悦耳  ")
	want := []domain.Voice{
		{
			ID:          "9a9cf47702da476aa4629e2506d4a857",
			Name:        "清晰朗读",
			Description: "平稳 柔和，保留 <3",
			Languages:   []string{"en", "zh-Hant", "en-US"},
		},
		{ID: "a026f4478538469a9a902a97712570c7", Name: "可用音色"},
		{ID: "a026f4478538469a9a902a97712570c8", Name: "长描述", Description: strings.Repeat("测", fishVoiceDescriptionMaxRunes)},
	}
	if err != nil || !reflect.DeepEqual(voices, want) {
		t.Fatalf("unexpected voice catalog: %+v, error %v", voices, err)
	}
	if _, err := provider.SearchVoices(t.Context(), strings.Repeat("测", 121)); !errors.Is(err, domain.ErrInvalid) {
		t.Fatalf("oversized query was accepted: %v", err)
	}
}

func TestFishAudioSearchVoiceResponseLimit(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Has("title") {
			t.Error("blank search should browse the voice catalog")
		}
		_, _ = io.WriteString(w, `{"items":[]}`+strings.Repeat(" ", fishVoiceResponseSizeLimit))
	}))
	defer server.Close()
	provider := NewFishAudio(ProviderConfig{BaseURL: server.URL, APIKey: "test-only"}, server.Client())
	if _, err := provider.SearchVoices(t.Context(), ""); !errors.Is(err, domain.ErrUnavailable) {
		t.Fatalf("oversized catalog was accepted: %v", err)
	}
}

func TestFishAudioSpeedSteps(t *testing.T) {
	want := map[string]float64{"x-slow": 0.7, "slow": 0.85, "normal": 1, "fast": 1.2, "x-fast": 1.5}
	speeds := NewFishAudio(ProviderConfig{APIKey: "test-only"}, nil).TTSCapability().Speeds
	if len(speeds) != len(want) {
		t.Fatalf("Fish speeds = %+v", speeds)
	}
	for _, speed := range speeds {
		got, ok := fishSpeedMultiplier(speed.ID)
		if !ok || got != want[speed.ID] {
			t.Errorf("%s multiplier = %g, %v; want %g", speed.ID, got, ok, want[speed.ID])
		}
	}
	if len(domain.TTSSpeeds()) != 3 {
		t.Fatal("outer speed steps must stay Fish-only")
	}
	for _, speed := range []string{" X-FAST ", "x-slow"} {
		if NewFishAudio(ProviderConfig{DefaultSpeed: speed}, nil).TTSCapability().DefaultSpeed != strings.ToLower(strings.TrimSpace(speed)) {
			t.Errorf("site default %q was not accepted", speed)
		}
	}
}

func TestFishAudioNeverSendsControlSyntax(t *testing.T) {
	const input = "[Na+] 与 A[1]<|speaker:2|>，<Whisper>悄悄</whisper><|phoneme_start|>ni3<|phoneme_end|>。3 < 5 > 2"
	client := &http.Client{Transport: mimoTestTransport(func(r *http.Request) (*http.Response, error) {
		var body struct {
			Text string `json:"text"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body.Text != " Na+  与 A 1  ， 悄悄  ni3 。3 < 5 > 2" {
			t.Errorf("text sent to Fish = %q", body.Text)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader([]byte{1, 2})), Header: http.Header{"Content-Type": {"application/octet-stream"}}}, nil
	})}
	provider := NewFishAudio(ProviderConfig{APIKey: "test-only"}, client)
	stream, _, err := provider.Synthesize(t.Context(), domain.Synthesis{Text: input})
	if err != nil {
		t.Fatal(err)
	}
	_ = stream.Close()
	if _, _, err := provider.Synthesize(t.Context(), domain.Synthesis{Text: "<|speaker:1|>[]"}); !errors.Is(err, domain.ErrInvalid) {
		t.Fatalf("control-only text: %v", err)
	}
}
