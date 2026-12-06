package conversation

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strconv"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

const MaxCameraSnapshotBytes = 4 << 20

var cameraHistoryID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

type CameraHistoryWrite struct {
	FileID        string
	CaptureMode   string
	QuestionCount int
	BaseRevision  int64
	Preview       *model.CameraHistoryPreview
	Snapshot      json.RawMessage
}

func validHistoryPreview(preview *model.CameraHistoryPreview) bool {
	if preview == nil {
		return true
	}
	const epsilon = 1e-6
	return preview.X >= 0 && preview.Y >= 0 && preview.Width > 0 && preview.Height > 0 &&
		preview.X+preview.Width <= 1+epsilon && preview.Y+preview.Height <= 1+epsilon &&
		(preview.Rotation == 0 || preview.Rotation == 90 || preview.Rotation == 180 || preview.Rotation == 270)
}

func (s *Service) SaveCameraHistory(ctx context.Context, userID uint, pageID string, input CameraHistoryWrite) (*model.CameraHistoryPage, error) {
	var header struct {
		Version int `json:"version"`
	}
	if userID == 0 || !cameraHistoryID.MatchString(pageID) || !cameraHistoryID.MatchString(input.FileID) ||
		(input.CaptureMode != "single" && input.CaptureMode != "page") || input.QuestionCount < 0 || input.QuestionCount > 1000 ||
		!validHistoryPreview(input.Preview) || input.BaseRevision < 0 || len(input.Snapshot) > MaxCameraSnapshotBytes ||
		json.Unmarshal(input.Snapshot, &header) != nil || header.Version != 1 {
		return nil, ErrInvalidCameraHistory
	}
	page, err := s.repo.SaveCameraHistoryPage(ctx, userID, model.CameraHistoryPage{PageID: pageID, FileID: input.FileID,
		CaptureMode: input.CaptureMode, QuestionCount: input.QuestionCount, Preview: input.Preview, Snapshot: input.Snapshot}, input.BaseRevision)
	switch {
	case errors.Is(err, repository.ErrConflict):
		return nil, ErrCameraHistoryConflict
	case errors.Is(err, repository.ErrFileNotFound):
		return nil, ErrFileNotFound
	case errors.Is(err, repository.ErrInvalidInput):
		return nil, ErrInvalidCameraHistory
	default:
		return page, err
	}
}

func (s *Service) ReadCameraHistory(ctx context.Context, userID uint, pageID string) (*model.CameraHistoryPage, error) {
	if !cameraHistoryID.MatchString(pageID) {
		return nil, ErrInvalidCameraHistory
	}
	page, err := s.repo.GetCameraHistoryPage(ctx, userID, pageID)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, ErrCameraHistoryMissing
	}
	return page, err
}

type CameraHistoryList struct {
	Items      []model.CameraHistoryPage
	NextCursor string
}

func (s *Service) ListCameraHistory(ctx context.Context, userID uint, mode, cursor string) (CameraHistoryList, error) {
	var result CameraHistoryList
	if mode != "" && mode != "page" && mode != "single" {
		return result, ErrInvalidCameraHistory
	}
	var before uint64
	if cursor != "" {
		var err error
		before, err = strconv.ParseUint(cursor, 10, strconv.IntSize)
		if err != nil || before == 0 {
			return result, ErrInvalidCameraHistory
		}
	}
	const limit = 30
	items, err := s.repo.ListCameraHistoryPages(ctx, userID, uint(before), mode, limit+1)
	if err != nil {
		return result, err
	}
	if len(items) > limit {
		items = items[:limit]
		result.NextCursor = strconv.FormatUint(uint64(items[limit-1].ID), 10)
	}
	result.Items = items
	return result, nil
}

func (s *Service) DeleteCameraHistory(ctx context.Context, userID uint, pageID string) error {
	if !cameraHistoryID.MatchString(pageID) {
		return ErrInvalidCameraHistory
	}
	return s.repo.DeleteCameraHistoryPage(ctx, userID, pageID)
}
