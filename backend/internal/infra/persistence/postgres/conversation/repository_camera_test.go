package conversation

import (
	"errors"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"testing"
)

func TestCameraQuestionBindingReopensTheSameOwnedConversation(t *testing.T) {
	db, repo, _ := createMessageDeleteFixture(t)
	ctx := t.Context()
	c := model.Conversation{UserID: 1, PublicID: "camera-one", SessionKey: "session-one", CameraQuestionKey: "account1-page1-q1-v1", CameraMode: "standard", CameraLocale: "zh", Model: "first"}
	first, err := repo.OpenCameraConversation(ctx, &c)
	if err != nil {
		t.Fatal(err)
	}
	c.PublicID, c.SessionKey = "camera-two", "session-two"
	again, err := repo.OpenCameraConversation(ctx, &c)
	if err != nil || again.ID != first.ID {
		t.Fatalf("repeat click: %+v %v", again, err)
	}
	if _, err := repo.FindCameraConversation(ctx, 2, c.CameraQuestionKey); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("other account: %v", err)
	}
	if err := repo.SetCameraMode(ctx, 1, first.ID, "advanced", "model2", "example", "current-price"); err != nil {
		t.Fatal(err)
	}
	again, err = repo.FindCameraConversation(ctx, 1, c.CameraQuestionKey)
	if err != nil || again.CameraMode != "advanced" || again.Model != "model2" {
		t.Fatalf("mode not restored: %+v %v", again, err)
	}
	if err = db.Delete(&models.Conversation{}, first.ID).Error; err != nil {
		t.Fatal(err)
	}
	replacement, err := repo.OpenCameraConversation(ctx, &c)
	if err != nil || replacement.ID == first.ID {
		t.Fatalf("replacement: %+v %v", replacement, err)
	}
}
