package usersettings

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSpeechPreferencesPreserveProviderDefaultsAndUnicodeVoices(t *testing.T) {
	for _, value := range []string{`{}`, `{"mimo":{}}`, `{"mimo":{"voice":"冰糖","speed":"fast","style":""},"deepseek":{"voice":"tide"}}`, `{"mimo":{"style":"自然、亲切。\nEnglish clearly."}}`} {
		if err := validateValue("chat.speech_preferences", value); err != nil {
			t.Fatalf("valid preferences rejected: %s: %v", value, err)
		}
	}
	if allowedKeys["chat.speech_preferences"] != "{}" {
		t.Fatal("new users must inherit provider defaults")
	}
	const selected = `{"fish-audio":{"voice":"0123456789abcdef0123456789abcdef","voice_name":"清朗女声"}}`
	if err := validateSpeechPreferences(selected); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{
		`{"fish-audio":{"voice_name":"orphan"}}`,
		strings.Replace(selected, "清朗女声", strings.Repeat("名", 121), 1),
		strings.Replace(selected, "清朗女声", `bad\nlabel`, 1),
	} {
		if validateSpeechPreferences(invalid) == nil {
			t.Fatal("invalid voice label accepted")
		}
	}
	for _, value := range []string{`null`, `[]`, `{} {}`, `{"mimo":{"voice":""}}`, `{"mimo":{"voice":"冰糖\u0000"}}`, `{"mimo":{"speed":123}}`, `{"mimo":{"key":"must-not-store-credentials"}}`, `{"bad provider":{}}`} {
		if err := validateValue("chat.speech_preferences", value); err == nil {
			t.Fatalf("invalid preferences accepted: %s", value)
		}
	}
	long, _ := json.Marshal(map[string]any{"mimo": map[string]string{"style": strings.Repeat("字", 501)}})
	if validateSpeechPreferences(string(long)) == nil {
		t.Fatal("unbounded style accepted")
	}
}
