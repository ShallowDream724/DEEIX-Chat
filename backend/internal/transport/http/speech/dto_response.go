package speech

import (
	"time"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
)

type Capabilities struct {
	AutoReadRepliesDefault bool         `json:"auto_read_replies_default"`
	SelectedInputProvider  string       `json:"selected_input_provider"`
	SelectedTTSProvider    string       `json:"selected_tts_provider"`
	ASR                    []Capability `json:"asr"`
	TTS                    []Capability `json:"tts"`
	MaxRecordingDurationMS int64        `json:"max_recording_duration_ms"`
} // @name SpeechCapabilities

type Capability struct {
	ID                   string   `json:"id"`
	Name                 string   `json:"name"`
	Model                string   `json:"model,omitempty"`
	ConfigurationVersion string   `json:"configuration_version,omitempty"`
	Streaming            bool     `json:"streaming"`
	Formats              []string `json:"formats"`
	SampleRate           int      `json:"sample_rate,omitempty"`
	// AndroidTransport is explicit for WeType and Doubao: "direct" for free
	// input, "relay" for metered input. Other providers omit it.
	AndroidTransport      string  `json:"android_transport,omitempty"`
	MaxDurationMS         int64   `json:"max_duration_ms,omitempty"`
	MaxBytes              int64   `json:"max_bytes,omitempty"`
	Voices                []Voice `json:"voices,omitempty"`
	DefaultVoice          string  `json:"default_voice,omitempty"`
	SupportsVoiceSearch   bool    `json:"supports_voice_search,omitempty"`
	Speeds                []Voice `json:"speeds,omitempty"`
	DefaultSpeed          string  `json:"default_speed,omitempty"`
	SupportsStyle         bool    `json:"supports_style,omitempty"`
	DefaultStyle          string  `json:"default_style,omitempty"`
	MaxStyleCharacters    int64   `json:"max_style_characters,omitempty"`
	MaxWeightedCharacters int64   `json:"max_weighted_characters,omitempty"`
	MaxTextBytes          int64   `json:"max_text_bytes,omitempty"`
}

type Voice struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Languages   []string `json:"languages,omitempty"`
}

type SpeechCapabilitiesResponseDoc struct {
	ErrorMsg string       `json:"errorMsg"`
	Data     Capabilities `json:"data"`
}

type TTSResult struct {
	ID         string `json:"id"`
	Status     string `json:"status"`
	MediaURL   string `json:"media_url"`
	CacheHit   bool   `json:"cache_hit"`
	AudioBytes int64  `json:"audio_bytes,omitempty"`
	DurationMS int64  `json:"duration_ms,omitempty"`
}

type SynthesizeSpeechResponseDoc struct {
	ErrorMsg string    `json:"errorMsg"`
	Data     TTSResult `json:"data"`
}

type SpeechVoiceList struct {
	Voices []Voice `json:"voices"`
}

type SpeechVoiceListResponseDoc struct {
	ErrorMsg string          `json:"errorMsg"`
	Data     SpeechVoiceList `json:"data"`
}

type sessionResponse struct {
	ID                 string    `json:"id"`
	WSURL              string    `json:"ws_url"`
	MaxDurationMS      int64     `json:"max_duration_ms"`
	MaxBytes           int64     `json:"max_bytes"`
	Provider           string    `json:"provider"`
	SessionToken       string    `json:"session_token,omitempty"`
	ExpiresAt          time.Time `json:"expires_at"`
	ReadyAfterProvider bool      `json:"ready_after_provider,omitempty"`
}

type transcriptResponse struct {
	SessionID  string `json:"session_id"`
	Text       string `json:"text"`
	DurationMS int64  `json:"duration_ms"`
	Sequence   int64  `json:"sequence"`
	Final      bool   `json:"final"`
}

type streamEvent struct {
	Type      string `json:"type"`
	SessionID string `json:"session_id"`
	Sequence  int64  `json:"sequence"`
	Text      string `json:"text,omitempty"`
	Final     bool   `json:"final"`
	Code      string `json:"code,omitempty"`
	Message   string `json:"message,omitempty"`
}

func toCapabilities(v app.Capabilities) Capabilities {
	return Capabilities{
		AutoReadRepliesDefault: v.AutoReadRepliesDefault,
		SelectedInputProvider:  v.SelectedInputProvider,
		SelectedTTSProvider:    v.SelectedTTSProvider,
		ASR:                    toCapabilityList(v.ASR),
		TTS:                    toCapabilityList(v.TTS),
		MaxRecordingDurationMS: v.MaxRecordingDurationMS,
	}
}

func toCapabilityList(capabilities []domain.Capability) []Capability {
	if capabilities == nil {
		return nil
	}
	result := make([]Capability, len(capabilities))
	for i, v := range capabilities {
		result[i] = Capability{
			ID:                    v.ID,
			Name:                  v.Name,
			Model:                 v.Model,
			ConfigurationVersion:  v.ConfigurationVersion,
			Streaming:             v.Streaming,
			Formats:               v.Formats,
			SampleRate:            v.SampleRate,
			AndroidTransport:      v.AndroidTransport,
			MaxDurationMS:         v.MaxDurationMS,
			MaxBytes:              v.MaxBytes,
			Voices:                toVoices(v.Voices),
			DefaultVoice:          v.DefaultVoice,
			SupportsVoiceSearch:   v.SupportsVoiceSearch,
			Speeds:                toVoices(v.Speeds),
			DefaultSpeed:          v.DefaultSpeed,
			SupportsStyle:         v.SupportsStyle,
			DefaultStyle:          v.DefaultStyle,
			MaxStyleCharacters:    v.MaxStyleCharacters,
			MaxWeightedCharacters: v.MaxWeightedCharacters,
			MaxTextBytes:          v.MaxTextBytes,
		}
	}
	return result
}

func toVoices(voices []domain.Voice) []Voice {
	if voices == nil {
		return nil
	}
	result := make([]Voice, len(voices))
	for i, v := range voices {
		result[i] = Voice(v)
	}
	return result
}
