package settings

import (
	"context"
	"strconv"
	"strings"

	domainspeech "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
)

func (s *Service) validateSpeechConfiguration(ctx context.Context, patches []PatchItem) error {
	relevant := false
	fishConnectionTouched := false
	for _, p := range patches {
		if p.Namespace != "speech" {
			continue
		}
		relevant = true
		fishConnectionTouched = fishConnectionTouched || p.Key == "fish_audio_model" || p.Key == "fish_audio_base_url"
	}
	if !relevant {
		return nil
	}
	effective, err := s.loadEffectiveSettings(ctx, "speech")
	if err != nil {
		return err
	}
	applyPatchesToEffectiveSettings(effective, patches, "speech")
	value := func(key string) string { return effective[settingKey("speech", key)] }
	invalid := func(key, rule string) error {
		return newSettingValidationError(settingValidationCode("speech", key), SettingValidationDetails{Field: "speech:" + key, Rule: rule})
	}
	asrSource, ttsSource := value("deepseek_asr_credentials_source"), value("deepseek_tts_credentials_source")
	if asrSource == "tts" && ttsSource == "asr" {
		return invalid("deepseek_tts_credentials_source", "cyclic_reference")
	}
	legacy := asrSource == "" && ttsSource == "" && value("deepseek_asr_api_key") == "" && value("deepseek_tts_api_key") == ""
	ttsProvider := value("tts_provider")
	if ttsProvider == "" {
		ttsProvider = "deepseek"
	}
	ttsEnabled, _ := strconv.ParseBool(value("deepseek_tts_enabled"))
	fishModel := value("fish_audio_model")
	if (fishConnectionTouched || ttsEnabled && ttsProvider == "fish-audio") &&
		domainspeech.IsOfficialFishAudioURL(value("fish_audio_base_url")) &&
		fishModel != "" && !domainspeech.IsFishAudioTTSModel(fishModel) {
		return settingValidationForKey("speech", "fish_audio_model", settingRule("enum", strings.Join(domainspeech.FishAudioTTSModels(), ",")))
	}
	if ttsEnabled {
		var key string
		switch ttsProvider {
		case "mimo":
			key = "mimo_api_key"
		case "fish-audio":
			key = "fish_audio_api_key"
		}
		if key != "" && value(key) == "" {
			return invalid(key, "required")
		}
	}
	for _, role := range []string{"asr", "tts"} {
		enabled := role == "asr" && value("input_provider") == "deepseek" || role == "tts" && ttsEnabled && ttsProvider == "deepseek"
		if !enabled {
			continue
		}
		key := "deepseek_" + role + "_api_key"
		if role == "asr" && asrSource == "tts" {
			key = "deepseek_tts_api_key"
		} else if role == "tts" && ttsSource == "asr" {
			key = "deepseek_asr_api_key"
		}
		if legacy {
			key = "deepseek_api_key"
		}
		if strings.TrimSpace(value(key)) == "" {
			return invalid(key, "required")
		}
	}
	return nil
}
