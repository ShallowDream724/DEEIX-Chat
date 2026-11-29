package speech

import (
	"net/url"
	"slices"
	"strings"
)

func IsOfficialDeepSeekURL(baseURL string) bool {
	return isOfficialSpeechURL(baseURL, "api.deepseek.com")
}

func IsOfficialFishAudioURL(baseURL string) bool {
	return isOfficialSpeechURL(baseURL, "api.fish.audio")
}

func isOfficialSpeechURL(baseURL, host string) bool {
	baseURL = strings.TrimSpace(baseURL)
	if baseURL == "" {
		// The speech adapters use the provider's official endpoint by default.
		return true
	}
	parsed, err := url.Parse(baseURL)
	return err == nil && strings.EqualFold(strings.TrimSuffix(parsed.Hostname(), "."), host)
}

// FishAudioTTSModels lists the model IDs accepted by the official Fish Audio API.
func FishAudioTTSModels() []string {
	return []string{"s2.1-pro-free", "s2.1-pro", "s2-pro", "drama-3", "s3-pro", "s1"}
}

func IsFishAudioTTSModel(model string) bool {
	return slices.Contains(FishAudioTTSModels(), model)
}
