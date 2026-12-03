package settings

import (
	"math"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	domainspeech "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
)

func speechSettingSpecs() []settingSpec {
	return []settingSpec{
		{Namespace: "speech", Key: "input_provider", ValueType: "string", Default: "browser", Description: "全站统一语音输入来源", Validate: oneOf("browser", "doubao-ime", "wetype", "deepseek"), Apply: applyField(func(c *config.Config) *string { return &c.Speech.InputProvider }, trimmedText)},
		{Namespace: "speech", Key: "tts_provider", ValueType: "string", Default: "deepseek", Description: "朗读回复渠道", Validate: oneOf("deepseek", "mimo", "fish-audio"), Apply: applyField(func(c *config.Config) *string { return &c.Speech.TTSProvider }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_asr_credentials_source", ValueType: "string", Default: "own", Description: "语音输入连接配置来源", Validate: oneOf("own", "tts"), Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekASRCredentialsSource }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_tts_credentials_source", ValueType: "string", Default: "own", Description: "朗读回复连接配置来源", Validate: oneOf("own", "asr"), Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekTTSCredentialsSource }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_asr_base_url", ValueType: "string", Default: "https://api.deepseek.com", Description: "DeepSeek 语音输入服务地址", Validate: validateSpeechBaseURL, Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekASRBaseURL }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_asr_api_key", ValueType: "string", Default: "", Description: "DeepSeek 语音输入 API Key", Sensitive: true, Validate: maxLength(4096), Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekASRAPIKey }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_tts_base_url", ValueType: "string", Default: "https://api.deepseek.com", Description: "DeepSeek 朗读回复服务地址", Validate: validateSpeechBaseURL, Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekTTSBaseURL }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_tts_api_key", ValueType: "string", Default: "", Description: "DeepSeek 朗读回复 API Key", Sensitive: true, Validate: maxLength(4096), Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekTTSAPIKey }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_tts_model", ValueType: "string", Default: "", Description: "DeepSeek 自定义朗读服务模型 ID", Validate: speechIdentifier(false), Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekTTSModel }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_tts_voice", ValueType: "string", Default: domainspeech.DefaultDeepSeekTTSVoice, Description: "DeepSeek 默认朗读音色", Validate: speechControl(domainspeech.DeepSeekTTSVoices()), Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekTTSVoice }, trimmedText)},
		{Namespace: "speech", Key: "mimo_base_url", ValueType: "string", Default: "https://api.xiaomimimo.com/v1", Description: "MiMo 朗读回复服务地址", Validate: validateSpeechBaseURL, Apply: applyField(func(c *config.Config) *string { return &c.Speech.MiMoBaseURL }, trimmedText)},
		{Namespace: "speech", Key: "mimo_api_key", ValueType: "string", Default: "", Description: "MiMo 朗读回复 API Key", Sensitive: true, Validate: maxLength(4096), Apply: applyField(func(c *config.Config) *string { return &c.Speech.MiMoAPIKey }, trimmedText)},
		{Namespace: "speech", Key: "mimo_model", ValueType: "string", Default: config.DefaultMiMoTTSModel, Description: "MiMo 朗读回复模型 ID", Validate: validateMiMoTTSModel, Apply: applyField(func(c *config.Config) *string { return &c.Speech.MiMoModel }, trimmedText)},
		{Namespace: "speech", Key: "mimo_voice", ValueType: "string", Default: domainspeech.DefaultMiMoTTSVoice, Description: "MiMo 默认朗读音色", Validate: speechControl(domainspeech.MiMoTTSVoices()), Apply: applyField(func(c *config.Config) *string { return &c.Speech.MiMoVoice }, trimmedText)},
		{Namespace: "speech", Key: "mimo_speed", ValueType: "string", Default: domainspeech.DefaultMiMoTTSSpeed, Description: "MiMo 默认朗读语速", Validate: speechControl(domainspeech.TTSSpeeds()), Apply: applyField(func(c *config.Config) *string { return &c.Speech.MiMoSpeed }, trimmedText)},
		{Namespace: "speech", Key: "mimo_style", ValueType: "string", Default: domainspeech.DefaultMiMoTTSStyle, Description: "MiMo 默认朗读风格", Validate: validateMiMoTTSStyle, Apply: func(c *config.Config, value string) {
			style := strings.TrimSpace(value)
			c.Speech.MiMoStyle = &style
		}},
		{Namespace: "speech", Key: "fish_audio_base_url", ValueType: "string", Default: config.DefaultFishAudioBaseURL, Description: "Fish Audio 朗读回复服务地址", Validate: validateSpeechBaseURL, Apply: applyField(func(c *config.Config) *string { return &c.Speech.FishAudioBaseURL }, trimmedText)},
		{Namespace: "speech", Key: "fish_audio_api_key", ValueType: "string", Default: "", Description: "Fish Audio 朗读回复 API Key", Sensitive: true, Validate: maxLength(4096), Apply: applyField(func(c *config.Config) *string { return &c.Speech.FishAudioAPIKey }, trimmedText)},
		{Namespace: "speech", Key: "fish_audio_model", ValueType: "string", Default: config.DefaultFishAudioTTSModel, Description: "Fish Audio 朗读回复模型 ID", Validate: validateFishAudioModel, Apply: applyField(func(c *config.Config) *string { return &c.Speech.FishAudioModel }, trimmedText)},
		{Namespace: "speech", Key: "fish_audio_voice", ValueType: "string", Default: domainspeech.DefaultFishAudioTTSVoice, Description: "Fish Audio 默认朗读音色", Validate: validateFishAudioTTSVoice, Apply: func(c *config.Config, value string) {
			c.Speech.FishAudioVoice = strings.ToLower(strings.TrimSpace(value))
		}},
		{Namespace: "speech", Key: "fish_audio_speed", ValueType: "string", Default: domainspeech.DefaultFishAudioTTSSpeed, Description: "Fish Audio 默认朗读语速", Validate: speechControl(domainspeech.TTSSpeeds()), Apply: applyField(func(c *config.Config) *string { return &c.Speech.FishAudioSpeed }, trimmedText)},
		{Namespace: "speech", Key: "auto_read_replies_default", ValueType: "bool", Default: "false", Description: "自动朗读回复的站点默认设置", Validate: boolValue(), Apply: applyField(func(c *config.Config) *bool { return &c.Speech.AutoReadRepliesDefault }, toBool)},
		{Namespace: "speech", Key: "charge_asr", ValueType: "bool", Default: "false", Description: "向用户收取语音输入费用", Validate: boolValue(), Apply: applyField(func(c *config.Config) *bool { return &c.Speech.ChargeASR }, toBool)},
		{Namespace: "speech", Key: "android_direct", ValueType: "bool", Default: "false", Description: "允许 Android 直连所选输入渠道", Validate: boolValue(), Apply: applyField(func(c *config.Config) *bool { return &c.Speech.AndroidDirect }, toBool)},
		{Namespace: "speech", Key: "charge_tts", ValueType: "bool", Default: "false", Description: "向用户收取朗读费用", Validate: boolValue(), Apply: applyField(func(c *config.Config) *bool { return &c.Speech.ChargeTTS }, toBool)},
		{Namespace: "speech", Key: "deepseek_tts_enabled", ValueType: "bool", Default: "false", Description: "启用朗读回复", Validate: boolValue(), Apply: applyField(func(c *config.Config) *bool { return &c.Speech.TTSEnabled }, toBool)},
		{Namespace: "speech", Key: "deepseek_base_url", ValueType: "string", Default: "https://api.deepseek.com", Description: "DeepSeek 语音服务地址", Validate: validateSpeechBaseURL, Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekBaseURL }, trimmedText)},
		{Namespace: "speech", Key: "deepseek_api_key", ValueType: "string", Default: "", Description: "DeepSeek API Key", Sensitive: true, Validate: maxLength(4096), Apply: applyField(func(c *config.Config) *string { return &c.Speech.DeepSeekAPIKey }, trimmedText)},
		{Namespace: "speech", Key: "max_recording_seconds", ValueType: "int", Default: "120", Description: "单次录音上限（秒）", Validate: intRange(10, 1800), Apply: applyField(func(c *config.Config) *int { return &c.Speech.MaxRecordingSeconds }, toInt)},
		{Namespace: "speech", Key: "max_concurrent_per_user", ValueType: "int", Default: "2", Description: "每用户同时进行的语音请求上限", Validate: intRange(1, 8), Apply: applyField(func(c *config.Config) *int { return &c.Speech.MaxConcurrentPerUser }, toInt)},
		{Namespace: "speech", Key: "cache_max_bytes", ValueType: "int", Default: "268435456", Description: "语音缓存总大小上限（字节）", Validate: int64Min(1), Apply: applyField(func(c *config.Config) *int64 { return &c.Speech.CacheMaxBytes }, toInt64)},
		{Namespace: "speech", Key: "cache_ttl_hours", ValueType: "int", Default: "6", Description: "语音缓存保留时长（小时）", Validate: intRange(1, 8760), Apply: applyField(func(c *config.Config) *int { return &c.Speech.CacheTTLHours }, toInt)},
		{Namespace: "speech", Key: "asr_cny_per_hour", ValueType: "string", Default: "0.39", Description: "语音输入费率（元/小时）", Validate: speechPrice(), Apply: applyField(func(c *config.Config) *float64 { return &c.Speech.ASRCNYPerHour }, toFloat)},
		{Namespace: "speech", Key: "tts_cny_per_10000_characters", ValueType: "string", Default: "1.5", Description: "朗读费率（元/万计费字符）", Validate: speechPrice(), Apply: applyField(func(c *config.Config) *float64 { return &c.Speech.TTSCNYPer10000Characters }, toFloat)},
	}
}

func speechControl(options []domainspeech.Voice) settingValidator {
	ids := make([]string, 0, len(options))
	for _, option := range options {
		ids = append(ids, option.ID)
	}
	return oneOf(ids...)
}

func validateMiMoTTSStyle(value, key string) error {
	if err := maxLength(domainspeech.MaxMiMoTTSStyleCharacters)(value, key); err != nil {
		return err
	}
	if !utf8.ValidString(value) {
		return settingRule("invalid", "")
	}
	for _, r := range value {
		if unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' {
			return settingRule("invalid", "")
		}
	}
	return nil
}

func validateFishAudioTTSVoice(value, _ string) error {
	if value == domainspeech.DefaultFishAudioTTSVoice || domainspeech.ValidFishVoiceID(value) {
		return nil
	}
	return settingRule("fish_audio_voice_id", "")
}

func validateFishAudioModel(value, _ string) error {
	if !domainspeech.ValidFishAudioModelID(value) {
		return settingRule("invalid", "")
	}
	return nil
}

func validateMiMoTTSModel(value, key string) error {
	if value == "mimo-v2.5-tts-voiceclone" {
		return settingRule("reference_audio_required", "")
	}
	return speechIdentifier(true)(value, key)
}

func speechIdentifier(required bool) settingValidator {
	return func(value, key string) error {
		if required && value == "" {
			return settingRule("required", "")
		}
		if err := maxLength(256)(value, key); err != nil {
			return err
		}
		for _, r := range value {
			if !unicode.IsGraphic(r) || unicode.IsSpace(r) {
				return settingRule("invalid", "")
			}
		}
		return nil
	}
}

func speechPrice() settingValidator {
	return func(value, key string) error {
		price, err := strconv.ParseFloat(value, 64)
		if err != nil || math.IsNaN(price) || math.IsInf(price, 0) || price < 0 || price > 1000000 {
			return settingRule("float_range", "0,1000000")
		}
		return nil
	}
}

func validateSpeechBaseURL(value, key string) error {
	if value == "" {
		return settingRule("required", "")
	}
	if err := maxLength(2048)(value, key); err != nil {
		return err
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.User != nil || strings.ContainsAny(value, "?#") {
		return settingRule("trusted_http_url", "")
	}
	return optionalTrustedHTTPURL()(value, key)
}
