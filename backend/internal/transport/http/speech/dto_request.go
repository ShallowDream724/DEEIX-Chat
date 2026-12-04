package speech

type sessionInput struct {
	Provider           string `json:"provider"`
	Format             string `json:"format"`
	SampleRate         int    `json:"sample_rate"`
	DraftID            string `json:"draft_id"`
	ReadyAfterProvider bool   `json:"ready_after_provider,omitempty"`
	ClientPlatform     string `json:"client_platform,omitempty"`
}

type TTSInput struct {
	// ConfigurationVersion 是语音能力接口返回的可选配置预检值。
	ConfigurationVersion string  `json:"configuration_version,omitempty"`
	Provider             string  `json:"provider,omitempty"`
	Text                 string  `json:"text"`
	Voice                string  `json:"voice,omitempty"`
	Format               string  `json:"format,omitempty"`
	Speed                string  `json:"speed,omitempty"`
	Style                *string `json:"style,omitempty"`
	RequestID            string  `json:"request_id"`
	Retry                bool    `json:"retry,omitempty"`
}
