package speech

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
)

const (
	fishDefaultVoice = domain.DefaultFishAudioTTSVoice
	fishDefaultSpeed = domain.DefaultFishAudioTTSSpeed
	fishSampleRate   = 24000
	fishMaxTextBytes = 64 << 10
)

type FishAudio struct {
	cfg    ProviderConfig
	client *http.Client
}

func NewFishAudio(cfg ProviderConfig, client *http.Client) *FishAudio {
	cfg.BaseURL = strings.TrimSpace(cfg.BaseURL)
	if cfg.BaseURL == "" {
		cfg.BaseURL = config.DefaultFishAudioBaseURL
	}
	cfg.Model = strings.TrimSpace(cfg.Model)
	if cfg.Model == "" {
		cfg.Model = config.DefaultFishAudioTTSModel
	}
	cfg.DefaultVoice = strings.ToLower(strings.TrimSpace(cfg.DefaultVoice))
	if !domain.ValidFishVoiceID(cfg.DefaultVoice) {
		cfg.DefaultVoice = fishDefaultVoice
	}
	cfg.DefaultSpeed = strings.ToLower(strings.TrimSpace(cfg.DefaultSpeed))
	if _, ok := fishSpeedMultiplier(cfg.DefaultSpeed); !ok {
		cfg.DefaultSpeed = fishDefaultSpeed
	}
	if client == nil {
		client = newDefaultSpeechHTTPClient(defaultSpeechHTTPTimeout)
	}
	return &FishAudio{cfg: cfg, client: client}
}

func (f *FishAudio) endpoint(path string) string {
	base := strings.TrimRight(f.cfg.BaseURL, "/")
	if base, ok := strings.CutSuffix(base, "/v1/tts"); ok {
		return base + path
	}
	return strings.TrimSuffix(base, "/v1") + path
}

func (f *FishAudio) CacheIdentity(operation string) string {
	encoded, _ := json.Marshal([]string{operation, f.endpoint("/v1/tts"), f.cfg.APIKey, f.cfg.Model})
	hash := sha256.Sum256(encoded)
	return hex.EncodeToString(hash[:])
}

func (*FishAudio) ASRCapability() *domain.Capability { return nil }

func (f *FishAudio) TTSCapability() *domain.Capability {
	voices := []domain.Voice{{ID: fishDefaultVoice, Name: "Fish Audio 默认音色"}}
	if f.cfg.DefaultVoice != fishDefaultVoice {
		voices = append(voices, domain.Voice{ID: f.cfg.DefaultVoice, Name: f.cfg.DefaultVoice})
	}
	return &domain.Capability{
		ID: "fish-audio", Name: "Fish Audio", Model: f.cfg.Model, Streaming: true, Formats: []string{"wav"}, SampleRate: fishSampleRate,
		Voices: voices, DefaultVoice: f.cfg.DefaultVoice, SupportsVoiceSearch: true,
		Speeds: domain.FishTTSSpeeds(), DefaultSpeed: f.cfg.DefaultSpeed,
		MaxWeightedCharacters: 10000, MaxTextBytes: fishMaxTextBytes,
	}
}

func (*FishAudio) Transcribe(context.Context, domain.Audio) (domain.Transcript, error) {
	return domain.Transcript{}, domain.ErrUnavailable
}

func (*FishAudio) Stream(context.Context, domain.StreamRequest, <-chan []byte, func(domain.Event) error) (domain.Transcript, error) {
	return domain.Transcript{}, domain.ErrUnavailable
}

type fishProsody struct {
	Speed float64 `json:"speed"`
}

func fishSpeedMultiplier(speed string) (float64, bool) {
	switch speed {
	case "x-slow":
		return 0.7, true
	case "slow":
		return 0.85, true
	case fishDefaultSpeed:
		return 1, true
	case "fast":
		return 1.2, true
	case "x-fast":
		return 1.5, true
	default:
		return 0, false
	}
}

// S3 performs [text] as a direction instead of speaking it, and treats its
// scoped tags and <|…|> tokens as controls. Clients already project replies
// into plain speech; this keeps any client, including older app builds, from
// silencing bracketed content or injecting controls.
var (
	fishBrackets = strings.NewReplacer("[", " ", "]", " ")
	fishControls = regexp.MustCompile(`(?i:<\|(?:speaker:\d{1,3}|phoneme_start|phoneme_end)\|>|</?(?:emphasis|forceful|stress|slow|fast|soft|whisper)\s*>)`)
)

func fishSpeechText(text string) string {
	return fishControls.ReplaceAllString(fishBrackets.Replace(text), " ")
}

func (f *FishAudio) Synthesize(ctx context.Context, in domain.Synthesis) (io.ReadCloser, string, error) {
	if strings.TrimSpace(f.cfg.APIKey) == "" {
		return nil, "", domain.ErrUnavailable
	}
	if !domain.ValidFishAudioModelID(f.cfg.Model) {
		return nil, "", fmt.Errorf("%w: invalid Fish Audio model ID", domain.ErrInvalid)
	}
	if (in.Format != "" && in.Format != "wav") || in.Style != "" || !utf8.ValidString(in.Text) || len(in.Text) > fishMaxTextBytes {
		return nil, "", domain.ErrInvalid
	}
	if in.Text = fishSpeechText(in.Text); strings.TrimSpace(in.Text) == "" {
		return nil, "", domain.ErrInvalid
	}
	referenceID := in.Voice
	if referenceID == "" {
		referenceID = f.cfg.DefaultVoice
	}
	if referenceID == fishDefaultVoice {
		referenceID = ""
	}
	if referenceID != "" && !domain.ValidFishVoiceID(referenceID) {
		return nil, "", domain.ErrInvalid
	}
	if in.Speed == "" {
		in.Speed = f.cfg.DefaultSpeed
	}
	speed, ok := fishSpeedMultiplier(in.Speed)
	if !ok {
		return nil, "", domain.ErrInvalid
	}
	body, err := json.Marshal(struct {
		Text        string      `json:"text"`
		ReferenceID string      `json:"reference_id,omitempty"`
		Format      string      `json:"format"`
		SampleRate  int         `json:"sample_rate"`
		Prosody     fishProsody `json:"prosody"`
		Latency     string      `json:"latency"`
	}{in.Text, strings.ToLower(referenceID), "pcm", fishSampleRate, fishProsody{Speed: speed}, "balanced"})
	if err != nil {
		return nil, "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, f.endpoint("/v1/tts"), bytes.NewReader(body))
	if err != nil {
		return nil, "", fmt.Errorf("%w: invalid Fish Audio endpoint", domain.ErrInvalid)
	}
	req.Header.Set("Authorization", "Bearer "+f.cfg.APIKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "audio/pcm, application/octet-stream")
	req.Header.Set("model", f.cfg.Model)
	res, err := f.client.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("%w: Fish Audio request failed", domain.ErrUncertain)
	}
	if res.StatusCode != http.StatusOK {
		_ = res.Body.Close()
		kind := domain.ErrUncertain
		if res.StatusCode >= 400 && res.StatusCode < 500 && res.StatusCode != http.StatusRequestTimeout {
			kind = domain.ErrRejected
		}
		return nil, "", fmt.Errorf("%w: Fish Audio HTTP %d", kind, res.StatusCode)
	}
	mediaType, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || (mediaType != "audio/pcm" && mediaType != "application/octet-stream") {
		_ = res.Body.Close()
		return nil, "", fmt.Errorf("%w: invalid Fish Audio response type", domain.ErrUncertain)
	}
	return &fishAudioStream{
		ReadCloser: res.Body, header: streamingWAVHeader(),
		requestID: res.Header.Get("X-Request-ID"),
	}, "audio/wav", nil
}

type fishAudioStream struct {
	io.ReadCloser
	header    []byte
	pcmBytes  int64
	requestID string
}

func (s *fishAudioStream) Read(p []byte) (int, error) {
	if len(s.header) > 0 {
		n := copy(p, s.header)
		s.header = s.header[n:]
		return n, nil
	}
	n, err := s.ReadCloser.Read(p)
	s.pcmBytes += int64(n)
	if err == io.EOF {
		if s.pcmBytes == 0 || s.pcmBytes%2 != 0 {
			return n, fmt.Errorf("%w: incomplete Fish Audio PCM samples", domain.ErrUncertain)
		}
	} else if err != nil {
		return n, fmt.Errorf("%w: Fish Audio stream read failed: %w", domain.ErrUncertain, err)
	}
	return n, err
}

func (s *fishAudioStream) Metadata() domain.SynthesisMetadata {
	return domain.SynthesisMetadata{RequestID: s.requestID}
}
