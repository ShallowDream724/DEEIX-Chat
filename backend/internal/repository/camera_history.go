package repository

import (
	"context"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
)

type CameraHistoryRepository interface {
	SaveCameraHistoryPage(ctx context.Context, userID uint, page model.CameraHistoryPage, base int64) (*model.CameraHistoryPage, error)
	GetCameraHistoryPage(ctx context.Context, userID uint, pageID string) (*model.CameraHistoryPage, error)
	ListCameraHistoryPages(ctx context.Context, userID, before uint, mode string, limit int) ([]model.CameraHistoryPage, error)
	DeleteCameraHistoryPage(ctx context.Context, userID uint, pageID string) error
}
