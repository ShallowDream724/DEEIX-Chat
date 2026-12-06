package conversation

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

func TestCameraHistoryRestoresOwnedSnapshotAndRejectsStaleWrites(t *testing.T) {
	ctx := context.Background()
	db, repo, _ := createMessageDeleteFixture(t)
	if err := db.AutoMigrate(&models.CameraHistoryPage{}); err != nil {
		t.Fatal(err)
	}
	file := models.FileObject{UserID: 1, FileID: "camera-file", FileName: "page.jpg", DetectedMIME: "image/jpeg", FileCategory: "image", Status: "active"}
	if err := db.Create(&file).Error; err != nil {
		t.Fatal(err)
	}
	first := domain.CameraHistoryPage{PageID: "shared", FileID: file.FileID, CaptureMode: "single", QuestionCount: 2,
		Preview: &domain.CameraHistoryPreview{X: 0.15, Y: 0.2, Width: 0.5, Height: 0.3, Rotation: 90}, Snapshot: json.RawMessage(`{"version":1,"selected":1}`)}
	if _, err := repo.SaveCameraHistoryPage(ctx, 2, first, 0); !errors.Is(err, repository.ErrFileNotFound) {
		t.Fatalf("foreign file: %v", err)
	}
	for range 2 {
		page, err := repo.SaveCameraHistoryPage(ctx, 1, first, 0)
		if err != nil || page.Revision != 1 {
			t.Fatalf("create/replay: %#v %v", page, err)
		}
	}
	if _, _, _, err := repo.DeleteFileObjectAndReleaseQuota(ctx, 1, file.FileID, 1024, repository.DeleteFileObjectOptions{ProtectCameraHistory: true}); !errors.Is(err, repository.ErrConflict) {
		t.Fatalf("deleting a file still shown in history: %v", err)
	}
	if _, err := repo.GetCameraHistoryPage(ctx, 2, first.PageID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("foreign get: %v", err)
	}
	updated := first
	updated.Snapshot = json.RawMessage(`{"version":1,"selected":2}`)
	if _, err := repo.SaveCameraHistoryPage(ctx, 1, updated, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.SaveCameraHistoryPage(ctx, 1, first, 1); !errors.Is(err, repository.ErrConflict) {
		t.Fatalf("stale revision: %v", err)
	}
	items, err := repo.ListCameraHistoryPages(ctx, 1, 0, "single", 30)
	if err != nil || len(items) != 1 || items[0].Snapshot != nil || items[0].Preview == nil || *items[0].Preview != *first.Preview {
		t.Fatalf("summary: %+v, %v", items, err)
	}
	_ = repo.DeleteCameraHistoryPage(ctx, 2, first.PageID)
	detail, err := repo.GetCameraHistoryPage(ctx, 1, first.PageID)
	if err != nil || string(detail.Snapshot) != string(updated.Snapshot) {
		t.Fatalf("restore: %#v %v", detail, err)
	}
	if err = repo.DeleteCameraHistoryPage(ctx, 1, first.PageID); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.SaveCameraHistoryPage(ctx, 1, first, 0); !errors.Is(err, repository.ErrConflict) {
		t.Fatalf("resurrected: %v", err)
	}
	if _, err = repo.GetCameraHistoryPage(ctx, 1, first.PageID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("deleted get: %v", err)
	}
}
