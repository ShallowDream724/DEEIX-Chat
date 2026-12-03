package config

const (
	DefaultMiMoTTSModel      = "mimo-v2.5-tts"
	DefaultFishAudioTTSModel = "s2.1-pro-free"
	DefaultFishAudioBaseURL  = "https://api.fish.audio"
)

// SpeechConfig is copied with the runtime snapshot so each speech request uses
// one consistent set of service limits, credentials and prices.
type SpeechConfig struct {
	InputProvider                string
	TTSProvider                  string
	DeepSeekASRCredentialsSource string
	DeepSeekTTSCredentialsSource string
	DeepSeekASRBaseURL           string
	DeepSeekASRAPIKey            string
	DeepSeekTTSBaseURL           string
	DeepSeekTTSAPIKey            string
	DeepSeekTTSModel             string
	DeepSeekTTSVoice             string
	MiMoBaseURL                  string
	MiMoAPIKey                   string
	MiMoModel                    string
	MiMoVoice                    string
	MiMoSpeed                    string
	// MiMoStyle points to the explicitly saved value, which can be empty.
	MiMoStyle              *string
	FishAudioBaseURL       string
	FishAudioAPIKey        string
	FishAudioModel         string
	FishAudioVoice         string
	FishAudioSpeed         string
	AutoReadRepliesDefault bool
	ChargeASR              bool
	ChargeTTS              bool
	// AndroidDirect lets an Android client use the selected provider's own
	// third-party transport instead of the DEEIX relay. It only affects the
	// capability response; the relay keeps working for Web and old clients.
	AndroidDirect bool
	// TTSEnabled retains the persisted deepseek_tts_enabled key for upgrades.
	TTSEnabled               bool
	DeepSeekBaseURL          string
	DeepSeekAPIKey           string
	MaxRecordingSeconds      int
	MaxConcurrentPerUser     int
	CacheMaxBytes            int64
	CacheTTLHours            int
	ASRCNYPerHour            float64
	TTSCNYPer10000Characters float64
}

// DeepSeekConnection resolves a role's saved connection without recursively
// following peer references. Validation rejects the only possible cycle.
func (c SpeechConfig) DeepSeekConnection(operation string) (string, string) {
	if c.DeepSeekASRCredentialsSource == "" && c.DeepSeekTTSCredentialsSource == "" && c.DeepSeekASRAPIKey == "" && c.DeepSeekTTSAPIKey == "" {
		return c.DeepSeekBaseURL, c.DeepSeekAPIKey
	}
	if c.DeepSeekASRCredentialsSource == "tts" && c.DeepSeekTTSCredentialsSource == "asr" {
		return "", ""
	}
	if operation == "asr" && c.DeepSeekASRCredentialsSource != "tts" || operation == "tts" && c.DeepSeekTTSCredentialsSource == "asr" {
		return c.DeepSeekASRBaseURL, c.DeepSeekASRAPIKey
	}
	return c.DeepSeekTTSBaseURL, c.DeepSeekTTSAPIKey
}
