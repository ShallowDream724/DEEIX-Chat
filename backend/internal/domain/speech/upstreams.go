package speech

import (
	"net/url"
	"strings"
)

func IsOfficialDeepSeekURL(baseURL string) bool {
	baseURL = strings.TrimSpace(baseURL)
	if baseURL == "" {
		// The adapter uses the official endpoint by default.
		return true
	}
	parsed, err := url.Parse(baseURL)
	return err == nil && strings.EqualFold(strings.TrimSuffix(parsed.Hostname(), "."), "api.deepseek.com")
}

// ValidFishAudioModelID validates a model ID sent in the Fish Audio model header.
func ValidFishAudioModelID(model string) bool {
	if len(model) == 0 || len(model) > 256 {
		return false
	}
	for i := 0; i < len(model); i++ {
		if model[i] < '!' || model[i] > '~' {
			return false
		}
	}
	return true
}
