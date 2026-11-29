package usersettings

import (
	"context"
	"errors"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/usersettings"
	"testing"
)

func TestSpeechPreferencesValidateWithoutEnablingPaidSpeechByDefault(t *testing.T) {
	if _, ok := allowedKeys["chat.speech_input_provider"]; ok {
		t.Fatal("input provider is administrator-controlled")
	}
	if allowedKeys["chat.auto_read_replies"] != "inherit" {
		t.Fatal("new users must follow the site auto-read preference")
	}
	for _, preference := range []string{"inherit", "true", "false"} {
		if err := validateValue("chat.auto_read_replies", preference); err != nil {
			t.Fatal(err)
		}
	}
	if allowedKeys["chat.speech_voice"] != "" {
		t.Fatal("empty legacy choice must inherit the site default")
	}
	for _, item := range []struct{ key, value string }{
		{"chat.auto_read_replies", "yes"},
		{"chat.speech_voice", "tide\x00"},
	} {
		if err := validateValue(item.key, item.value); err == nil {
			t.Fatalf("accepted %q=%q", item.key, item.value)
		}
	}
	for _, voice := range []string{"", "stella", "tide", "future-voice_2"} {
		if err := validateValue("chat.speech_voice", voice); err != nil {
			t.Fatal(err)
		}
	}
}

type obsoleteSpeechSettingsRepo struct {
	rows    []domain.UserSetting
	deleted bool
}

func (r *obsoleteSpeechSettingsRepo) ListByUserID(_ context.Context, user uint) ([]domain.UserSetting, error) {
	var matches []domain.UserSetting
	for _, row := range r.rows {
		if row.UserID == user {
			matches = append(matches, row)
		}
	}
	return matches, nil
}
func (r *obsoleteSpeechSettingsRepo) Upsert(_ context.Context, rows []domain.UserSetting) error {
	for _, row := range rows {
		found := false
		for i := range r.rows {
			if r.rows[i].UserID == row.UserID && r.rows[i].Key == row.Key {
				r.rows[i] = row
				found = true
				break
			}
		}
		if !found {
			r.rows = append(r.rows, row)
		}
	}
	return nil
}
func (r *obsoleteSpeechSettingsRepo) Delete(ctx context.Context, user uint, key string) error {
	if user != 1 || key != "chat.speech_input_provider" {
		return errors.New("wrong deletion scope")
	}
	r.deleted = true
	return nil
}
func TestLegacyUserInputProviderIsRemovedAndCannotOverrideSite(t *testing.T) {
	repo := &obsoleteSpeechSettingsRepo{rows: []domain.UserSetting{{UserID: 1, Key: "chat.speech_input_provider", Value: "deepseek"}, {UserID: 1, Key: "chat.speech_voice", Value: "tide"}}}
	service := NewService(repo)
	values, e := service.ListSettings(t.Context(), 1)
	if e != nil || !repo.deleted {
		t.Fatal("obsolete provider not cleaned", e)
	}
	if _, ok := values["chat.speech_input_provider"]; ok {
		t.Fatal("provider preference leaked back to client")
	}
	if values["chat.speech_voice"] != "tide" {
		t.Fatal("independent TTS preference changed")
	}
	if _, e = service.PatchSettings(t.Context(), 1, map[string]string{"chat.speech_input_provider": "wetype"}); !errors.Is(e, ErrUnknownSetting) {
		t.Fatal("user could set input provider", e)
	}
}

func TestSpeechUsersInheritByDefaultAndKeepExplicitLegacyPreferencesUntilReset(t *testing.T) {
	service := NewService(&obsoleteSpeechSettingsRepo{rows: []domain.UserSetting{
		{UserID: 1, Key: "chat.speech_voice", Value: "stella"},
		{UserID: 1, Key: "chat.auto_read_replies", Value: "false"},
	}})
	legacy, err := service.ListSettings(t.Context(), 1)
	if err != nil || legacy["chat.speech_voice"] != "stella" || legacy["chat.auto_read_replies"] != "false" {
		t.Fatalf("legacy explicit speech preference changed: %v (%v)", legacy, err)
	}
	inherited, err := service.ListSettings(t.Context(), 2)
	if err != nil || inherited["chat.speech_voice"] != "" || inherited["chat.auto_read_replies"] != "inherit" {
		t.Fatalf("an unconfigured user does not inherit: %v (%v)", inherited, err)
	}
	reset, err := service.PatchSettings(t.Context(), 1, map[string]string{
		"chat.speech_voice": "", "chat.speech_preferences": `{}`, "chat.auto_read_replies": "inherit",
	})
	if err != nil || reset["chat.speech_voice"] != "" || reset["chat.auto_read_replies"] != "inherit" {
		t.Fatalf("site default reset was not saved: %v (%v)", reset, err)
	}
}
