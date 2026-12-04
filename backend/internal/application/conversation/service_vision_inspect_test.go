package conversation

import (
	"errors"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
)

func TestVisionQuestionBankIsIndependentOfCameraAnalysis(t *testing.T) {
	if visionCapabilities(config.Config{}).QuestionBankEnabled {
		t.Fatal("question bank should default to disabled")
	}

	cfg := config.Config{VisionQuestionBankEnabled: true}
	service := &Service{cfg: config.NewRuntime(cfg)}
	caps := service.VisionCapabilities()
	if !caps.QuestionBankEnabled || caps.Enabled || caps.QuestionsEnabled || caps.SuggestionsEnabled {
		t.Fatalf("unexpected capabilities with only the question bank enabled: %+v", caps)
	}
	for _, mode := range []string{"questions", "suggestions"} {
		if _, err := service.InspectVision(t.Context(), 1, "test", mode, "", nil); !errors.Is(err, ErrVisionDisabled) {
			t.Errorf("inspection mode %s returned %v, want %v", mode, err, ErrVisionDisabled)
		}
	}

	cfg = config.Config{VisionInspectEnabled: true, VisionSuggestionsEnabled: true, VisionQuestionsEnabled: true, VisionInspectModel: "test-model"}
	caps = visionCapabilities(cfg)
	if caps.QuestionBankEnabled || !caps.Enabled || !caps.QuestionsEnabled || !caps.SuggestionsEnabled {
		t.Fatalf("unexpected capabilities with only camera analysis enabled: %+v", caps)
	}
}
