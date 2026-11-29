package settings

import (
	"errors"
	"testing"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/settings"
	domainspeech "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
)

func TestSpeechRoleConnectionsMigrateEncryptedLegacyOnce(t *testing.T) {
	for _, owner := range []string{"asr", "tts"} {
		t.Run(owner, func(t *testing.T) {
			repo := newSettingsSeedRepo()
			s := NewService(repo, testKeyring())
			input := "deepseek"
			if owner == "tts" {
				input = "browser"
			}
			items, err := s.encryptSettingsForStorage([]domain.SystemSetting{
				{Namespace: "speech", Key: "input_provider", Value: input},
				{Namespace: "speech", Key: "deepseek_tts_enabled", Value: "true"},
				{Namespace: "speech", Key: "deepseek_tts_model", Value: "gateway/tts-custom"},
				{Namespace: "speech", Key: "deepseek_base_url", Value: "https://speech.example.test"},
				{Namespace: "speech", Key: "deepseek_api_key", Value: "legacy-test-secret"},
			})
			if err != nil {
				t.Fatal(err)
			}
			if err = repo.Upsert(t.Context(), items); err != nil {
				t.Fatal(err)
			}
			if err = s.Seed(t.Context()); err != nil {
				t.Fatal(err)
			}
			peer := "tts"
			if owner == "tts" {
				peer = "asr"
			}
			if repo.items["speech:deepseek_"+peer+"_credentials_source"].Value != owner {
				t.Fatal("legacy consumers no longer share one connection")
			}
			secret := repo.items["speech:deepseek_"+owner+"_api_key"]
			if secret.Value == "legacy-test-secret" || !s.settingResponse(secret).Configured || s.settingResponse(secret).Value != "" {
				t.Fatal("migrated secret exposed")
			}
			runtime := config.NewRuntime(config.Config{})
			if err = NewRuntimeSettings(repo, nil, testKeyring()).ApplyTo(t.Context(), runtime); err != nil {
				t.Fatal(err)
			}
			for _, role := range []string{"asr", "tts"} {
				url, key := runtime.Snapshot().Speech.DeepSeekConnection(role)
				if url != "https://speech.example.test" || key != "legacy-test-secret" {
					t.Fatal("migration lost effective connection", role)
				}
			}
			if speech := runtime.Snapshot().Speech; speech.DeepSeekTTSModel != "gateway/tts-custom" || speech.MiMoModel != config.DefaultMiMoTTSModel || speech.FishAudioModel != config.DefaultFishAudioTTSModel {
				t.Fatal("migration did not preserve the model override and seed other providers")
			}
			// An explicit clear must not resurrect the old shared secret next boot.
			secret.Value = ""
			repo.items["speech:deepseek_"+owner+"_api_key"] = secret
			if err = s.Seed(t.Context()); err != nil {
				t.Fatal(err)
			}
			if repo.items["speech:deepseek_"+owner+"_api_key"].Value != "" {
				t.Fatal("migration overwrote new configuration")
			}
		})
	}
}

func TestFishAudioSettingsPersistWhileAnotherProviderIsActive(t *testing.T) {
	ctx := t.Context()
	repo := newSettingsSeedRepo()
	s := NewService(repo, testKeyring())
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	patch := func(values map[string]string) (map[string][]SettingItem, error) {
		var items []PatchItem
		for key, value := range values {
			items = append(items, PatchItem{Namespace: "speech", Key: key, Value: value})
		}
		return s.BatchUpdate(ctx, items)
	}
	if _, err := patch(map[string]string{"input_provider": "deepseek", "deepseek_asr_api_key": "asr-test-key"}); err != nil {
		t.Fatal(err)
	}
	// The enabled setting accepts other Boolean spellings, including "1".
	if _, err := patch(map[string]string{"tts_provider": "fish-audio", "deepseek_tts_enabled": "1"}); err == nil {
		t.Fatal("Fish Audio activated without independent credentials")
	}
	const fishKey = "fish-audio-test-secret"
	result, err := patch(map[string]string{
		"tts_provider": "fish-audio", "deepseek_tts_enabled": "true",
		"fish_audio_api_key": fishKey,
	})
	if err != nil {
		t.Fatal(err)
	}
	readback, err := s.ListByNamespace(ctx, "speech")
	if err != nil {
		t.Fatal(err)
	}
	for _, items := range [][]SettingItem{result["speech"], readback} {
		settings := make(map[string]SettingItem)
		for _, item := range items {
			settings[item.Key] = item
		}
		key := settings["fish_audio_api_key"]
		if !key.Sensitive || !key.Configured || key.Value != "" {
			t.Fatal("admin settings did not mask the Fish Audio key")
		}
		if settings["fish_audio_model"].Value != config.DefaultFishAudioTTSModel {
			t.Fatal("admin settings lost the Fish Audio model default")
		}
	}
	stored := repo.items["speech:fish_audio_api_key"].Value
	if stored == "" || stored == fishKey {
		t.Fatal("Fish Audio key was not encrypted at rest")
	}
	if _, err := s.BatchUpdate(ctx, []PatchItem{{Namespace: "speech", Key: "fish_audio_api_key", Clear: true}}); err == nil {
		t.Fatal("active Fish Audio accepted a cleared key")
	}
	if _, err := patch(map[string]string{"tts_provider": "mimo", "mimo_api_key": "mimo-test-key", "mimo_model": "mimo-v2.5-tts-voicedesign", "fish_audio_api_key": " "}); err != nil {
		t.Fatal(err)
	}
	if _, err := patch(map[string]string{"tts_provider": "fish-audio"}); err != nil {
		t.Fatal("switching providers did not retain the saved Fish Audio key", err)
	}
	runtime := config.NewRuntime(config.Config{})
	if err := NewRuntimeSettings(repo, nil, testKeyring()).ApplyTo(ctx, runtime); err != nil {
		t.Fatal(err)
	}
	snapshot := runtime.Snapshot().Speech
	_, asrKey := snapshot.DeepSeekConnection("asr")
	if snapshot.TTSProvider != "fish-audio" || snapshot.FishAudioBaseURL != config.DefaultFishAudioBaseURL || snapshot.FishAudioAPIKey != fishKey ||
		snapshot.MiMoModel != "mimo-v2.5-tts-voicedesign" || asrKey != "asr-test-key" {
		t.Fatal("provider switch lost configuration or changed DeepSeek ASR")
	}
}

func TestFishAudioModelDependsOnEffectiveGateway(t *testing.T) {
	s := NewService(newSettingsSeedRepo(), testKeyring())
	customModel := PatchItem{Namespace: "speech", Key: "fish_audio_model", Value: "gateway/tts-v3:fast"}
	customBase := PatchItem{Namespace: "speech", Key: "fish_audio_base_url", Value: "https://speech.example.test"}
	officialBase := PatchItem{Namespace: "speech", Key: "fish_audio_base_url", Value: "https://API.FISH.AUDIO.:443/v1"}
	for _, items := range [][]PatchItem{{customModel}, {officialBase, customModel}} {
		_, err := s.BatchUpdate(t.Context(), items)
		var validation *SettingValidationError
		if !errors.As(err, &validation) || validation.Details().Field != "speech:fish_audio_model" || validation.Details().Rule != "enum" {
			t.Fatalf("expected official Fish Audio model validation, got %v", err)
		}
	}
	if _, err := s.BatchUpdate(t.Context(), []PatchItem{customModel, customBase}); err != nil {
		t.Fatal("custom gateway rejected a custom model", err)
	}
	if _, err := s.BatchUpdate(t.Context(), []PatchItem{officialBase}); err == nil {
		t.Fatal("official gateway accepted the previously saved custom model")
	}
	if _, err := s.BatchUpdate(t.Context(), []PatchItem{officialBase, {Namespace: "speech", Key: "fish_audio_model", Value: "s3-pro"}}); err != nil {
		t.Fatal("official gateway rejected a supported model", err)
	}
}

func TestSpeechPlaybackDefaultsUpgradeAndPreserveSavedValues(t *testing.T) {
	ctx := t.Context()
	repo := newSettingsSeedRepo(domain.SystemSetting{Namespace: "speech", Key: "tts_provider", Value: "deepseek"})
	s := NewService(repo, testKeyring())
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	assertSettings := func(expected map[string]string) {
		t.Helper()
		items, err := s.ListByNamespace(ctx, "speech")
		if err != nil {
			t.Fatal(err)
		}
		values := make(map[string]string, len(items))
		for _, item := range items {
			values[item.Key] = item.Value
		}
		for key, expectedValue := range expected {
			if value, ok := values[key]; !ok || value != expectedValue {
				t.Errorf("speech setting %q got %q (present=%v), want %q", key, value, ok, expectedValue)
			}
		}
	}
	assertSettings(map[string]string{
		"deepseek_tts_voice":        domainspeech.DefaultDeepSeekTTSVoice,
		"mimo_voice":                domainspeech.DefaultMiMoTTSVoice,
		"mimo_speed":                domainspeech.DefaultMiMoTTSSpeed,
		"mimo_style":                domainspeech.DefaultMiMoTTSStyle,
		"fish_audio_voice":          domainspeech.DefaultFishAudioTTSVoice,
		"fish_audio_speed":          domainspeech.DefaultFishAudioTTSSpeed,
		"auto_read_replies_default": "false",
	})
	runtime := config.NewRuntime(config.Config{})
	apply := NewRuntimeSettings(repo, nil, testKeyring())
	if err := apply.ApplyTo(ctx, runtime); err != nil {
		t.Fatal(err)
	}
	previous := runtime.Snapshot().Speech
	if previous.MiMoStyle == nil || *previous.MiMoStyle != domainspeech.DefaultMiMoTTSStyle {
		t.Fatal("runtime did not receive the seeded MiMo style")
	}
	const fishVoice = "0123456789ABCDEF0123456789ABCDEF"
	updated := map[string]string{
		"deepseek_tts_voice":        "tide",
		"mimo_voice":                "Mia",
		"mimo_speed":                "slow",
		"mimo_style":                "",
		"fish_audio_voice":          fishVoice,
		"fish_audio_speed":          "fast",
		"auto_read_replies_default": "true",
	}
	var patches []PatchItem
	for key, value := range updated {
		patches = append(patches, PatchItem{Namespace: "speech", Key: key, Value: value})
	}
	if _, err := s.BatchUpdate(ctx, patches); err != nil {
		t.Fatal(err)
	}
	if _, err := s.BatchUpdate(ctx, []PatchItem{{Namespace: "speech", Key: "tts_provider", Value: "fish-audio"}}); err != nil {
		t.Fatal(err)
	}
	if err := s.Seed(ctx); err != nil {
		t.Fatal(err)
	}
	assertSettings(updated)
	if err := apply.ApplyTo(ctx, runtime); err != nil {
		t.Fatal(err)
	}
	current := runtime.Snapshot().Speech
	if current.DeepSeekTTSVoice != "tide" || current.MiMoVoice != "Mia" || current.MiMoSpeed != "slow" || current.MiMoStyle == nil || *current.MiMoStyle != "" ||
		current.FishAudioVoice != "0123456789abcdef0123456789abcdef" || current.FishAudioSpeed != "fast" || !current.AutoReadRepliesDefault {
		t.Fatal("saved speech defaults did not reach runtime")
	}
	if *previous.MiMoStyle != domainspeech.DefaultMiMoTTSStyle {
		t.Fatal("updating the MiMo style mutated a prior runtime snapshot")
	}
}

func TestSpeechRoleConnectionValidationAndPeerDisable(t *testing.T) {
	s, _, _ := newNativeToolPricingTestService()
	patch := func(values map[string]string) error {
		items := []PatchItem{}
		for key, value := range values {
			items = append(items, PatchItem{Namespace: "speech", Key: key, Value: value})
		}
		_, err := s.BatchUpdate(t.Context(), items)
		return err
	}
	if err := patch(map[string]string{"input_provider": "deepseek", "deepseek_asr_credentials_source": "own"}); err == nil {
		t.Fatal("ASR accepted missing own key")
	}
	if err := patch(map[string]string{"input_provider": "deepseek", "deepseek_asr_credentials_source": "own", "deepseek_asr_api_key": "input-key", "deepseek_tts_enabled": "true", "deepseek_tts_credentials_source": "asr"}); err != nil {
		t.Fatal(err)
	}
	if err := patch(map[string]string{"input_provider": "browser"}); err != nil {
		t.Fatal("disabling input broke reused TTS credentials", err)
	}
	if err := patch(map[string]string{"deepseek_asr_credentials_source": "tts"}); err == nil {
		t.Fatal("cyclic credentials accepted")
	} else {
		var validation *SettingValidationError
		if !errors.As(err, &validation) || validation.Details().Rule != "cyclic_reference" {
			t.Fatal(err)
		}
	}
	if err := patch(map[string]string{"deepseek_tts_credentials_source": "own", "deepseek_tts_api_key": "output-key"}); err != nil {
		t.Fatal(err)
	}
	if err := patch(map[string]string{"input_provider": "deepseek", "deepseek_asr_credentials_source": "tts"}); err != nil {
		t.Fatal("reverse reuse failed", err)
	}
	if _, err := s.BatchUpdate(t.Context(), []PatchItem{{Namespace: "speech", Key: "deepseek_tts_api_key", Clear: true}}); err == nil {
		t.Fatal("active consumers accepted a cleared key")
	}
}

func TestMiMoUsesItsOwnEncryptedConnectionAndKeepsDeepSeekInput(t *testing.T) {
	s, repo, _ := newNativeToolPricingTestService()
	patch := func(values map[string]string) error {
		items := []PatchItem{}
		for key, value := range values {
			items = append(items, PatchItem{Namespace: "speech", Key: key, Value: value})
		}
		_, err := s.BatchUpdate(t.Context(), items)
		return err
	}
	if err := patch(map[string]string{"input_provider": "deepseek", "deepseek_asr_credentials_source": "own", "deepseek_asr_api_key": "input-secret", "deepseek_tts_credentials_source": "asr"}); err != nil {
		t.Fatal(err)
	}
	if err := patch(map[string]string{"tts_provider": "mimo", "deepseek_tts_enabled": "true"}); err == nil {
		t.Fatal("MiMo borrowed a DeepSeek key")
	}
	if err := patch(map[string]string{"tts_provider": "mimo", "deepseek_tts_enabled": "true", "mimo_base_url": "https://api.xiaomimimo.com/v1", "mimo_api_key": "mimo-test-secret"}); err != nil {
		t.Fatal(err)
	}
	values, err := s.RuntimeValuesByNamespace(t.Context(), "speech")
	if err != nil || values["mimo_api_key"] != "mimo-test-secret" || values["input_provider"] != "deepseek" {
		t.Fatal("MiMo connection did not coexist with DeepSeek input", err)
	}
	rows, err := repo.ListAll(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Namespace == "speech" && row.Key == "mimo_api_key" {
			if row.Value == "mimo-test-secret" || s.settingResponse(row).Value != "" || !s.settingResponse(row).Configured {
				t.Fatal("MiMo secret exposed")
			}
		}
	}
	if _, err := s.BatchUpdate(t.Context(), []PatchItem{{Namespace: "speech", Key: "mimo_api_key", Clear: true}}); err == nil {
		t.Fatal("active MiMo accepted a cleared key")
	}
	if err := patch(map[string]string{"tts_provider": "deepseek"}); err != nil {
		t.Fatal("saved DeepSeek connection was lost", err)
	}
}
