package settings

import (
	"context"
	"strings"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
)

func (s *Service) SetCameraModeValidator(check func(context.Context, string, string, string) error) {
	s.cameraModeValidator = check
}

func (s *Service) validateCameraModes(ctx context.Context, patches []PatchItem) error {
	if s.cameraModeValidator == nil {
		return nil
	}
	for _, mode := range []string{"standard", "advanced"} {
		prefix := "camera_explanation_" + mode + "_"
		changed := false
		for _, patch := range patches {
			if patch.Namespace == "chat" && strings.HasPrefix(patch.Key, prefix) {
				changed = true
				break
			}
		}
		if !changed {
			continue
		}
		values, err := s.loadEffectiveSettings(ctx, "chat")
		if err != nil {
			return err
		}
		applyPatchesToEffectiveSettings(values, patches, "chat")
		name := values["chat:"+prefix+"model"]
		if name == "" {
			continue
		}
		if err = s.cameraModeValidator(ctx, mode, name, values["chat:"+prefix+"options"]); err != nil {
			return newSettingValidationError(settingValidationCode("chat", prefix+"model"), SettingValidationDetails{Field: "chat." + prefix + "model", Rule: "camera_explanation_model_unavailable"})
		}
	}
	return nil
}

func validateCameraModeOptions(value, key string) error {
	if _, err := config.ParseCameraModeOptions(value); err != nil {
		return settingRule("json", key)
	}
	return nil
}
