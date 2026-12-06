package conversation

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type storedHistoryPreview struct {
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Width    float64 `json:"width"`
	Height   float64 `json:"height"`
	Rotation int     `json:"rotation"`
}

func historyPage(row models.CameraHistoryPage) (*domain.CameraHistoryPage, error) {
	page := &domain.CameraHistoryPage{ID: row.ID, PageID: row.PageID, FileID: row.FileID,
		CaptureMode: row.CaptureMode, QuestionCount: row.QuestionCount, Revision: row.Revision, CreatedAt: row.CreatedAt}
	if row.Preview != "" {
		var preview storedHistoryPreview
		if err := json.Unmarshal([]byte(row.Preview), &preview); err != nil {
			return nil, err
		}
		page.Preview = (*domain.CameraHistoryPreview)(&preview)
	}
	if row.Snapshot != "" {
		page.Snapshot = json.RawMessage(row.Snapshot)
	}
	return page, nil
}

func (r *Repo) SaveCameraHistoryPage(ctx context.Context, userID uint, page domain.CameraHistoryPage, base int64) (*domain.CameraHistoryPage, error) {
	preview := ""
	if page.Preview != nil {
		data, err := json.Marshal((*storedHistoryPreview)(page.Preview))
		if err != nil {
			return nil, err
		}
		preview = string(data)
	}
	var saved models.CameraHistoryPage
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Lock the owned file while publishing the revision, including on a replayed PUT.
		var file models.FileObject
		if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).Select("id, file_category, detected_mime, expires_at").
			Where("user_id = ? AND file_id = ? AND status = ? AND expires_at IS NULL", userID, page.FileID, "active").Take(&file).Error; err != nil {
			if err == gorm.ErrRecordNotFound {
				return repository.ErrFileNotFound
			}
			return err
		}
		legacyImage := (file.FileCategory == "" || file.FileCategory == "unknown") && strings.HasPrefix(file.DetectedMIME, "image/")
		if file.FileCategory != "image" && !legacyImage {
			return repository.ErrInvalidInput
		}
		if base == 0 {
			saved = models.CameraHistoryPage{UserID: userID, PageID: page.PageID, FileID: page.FileID,
				CaptureMode: page.CaptureMode, QuestionCount: page.QuestionCount, Revision: 1, Preview: preview, Snapshot: string(page.Snapshot)}
			insert := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "user_id"}, {Name: "page_id"}}, DoNothing: true}).Create(&saved)
			if insert.Error != nil {
				return insert.Error
			}
			if insert.RowsAffected == 1 {
				return nil
			}
		} else {
			update := tx.Model(&models.CameraHistoryPage{}).Where("user_id = ? AND page_id = ? AND file_id = ? AND capture_mode = ? AND revision = ?",
				userID, page.PageID, page.FileID, page.CaptureMode, base).Updates(map[string]any{
				"question_count": page.QuestionCount, "preview": preview, "snapshot": string(page.Snapshot), "revision": base + 1,
			})
			if update.Error != nil {
				return update.Error
			}
		}
		saved = models.CameraHistoryPage{}
		err := tx.Where("user_id = ? AND page_id = ?", userID, page.PageID).Take(&saved).Error
		if err == gorm.ErrRecordNotFound {
			return repository.ErrConflict
		}
		if err != nil {
			return err
		}
		// A retry after a lost success response gets the committed revision. A stale edit cannot replace it.
		if saved.Revision != base+1 || saved.FileID != page.FileID || saved.CaptureMode != page.CaptureMode ||
			saved.QuestionCount != page.QuestionCount || saved.Preview != preview || saved.Snapshot != string(page.Snapshot) {
			return repository.ErrConflict
		}
		return nil
	})
	if err != nil {
		return nil, translateError(err)
	}
	return historyPage(saved)
}

func (r *Repo) GetCameraHistoryPage(ctx context.Context, userID uint, pageID string) (*domain.CameraHistoryPage, error) {
	var row models.CameraHistoryPage
	if err := r.db.WithContext(ctx).Where("user_id = ? AND page_id = ?", userID, pageID).Take(&row).Error; err != nil {
		return nil, translateError(err)
	}
	return historyPage(row)
}

func (r *Repo) ListCameraHistoryPages(ctx context.Context, userID, before uint, mode string, limit int) ([]domain.CameraHistoryPage, error) {
	q := r.db.WithContext(ctx).Omit("snapshot").Where("user_id = ?", userID)
	if before != 0 {
		q = q.Where("id < ?", before)
	}
	if mode != "" {
		q = q.Where("capture_mode = ?", mode)
	}
	var rows []models.CameraHistoryPage
	if err := q.Order("id DESC").Limit(limit).Find(&rows).Error; err != nil {
		return nil, translateError(err)
	}
	pages := make([]domain.CameraHistoryPage, 0, len(rows))
	for _, row := range rows {
		p, err := historyPage(row)
		if err != nil {
			return nil, err
		}
		pages = append(pages, *p)
	}
	return pages, nil
}

func (r *Repo) DeleteCameraHistoryPage(ctx context.Context, userID uint, pageID string) error {
	// Keep a tombstone so a delayed create cannot resurrect the page. Files and formal chats have separate owners.
	return r.db.WithContext(ctx).Model(&models.CameraHistoryPage{}).Where("user_id = ? AND page_id = ?", userID, pageID).
		Updates(map[string]any{"snapshot": "", "preview": "", "file_id": "", "question_count": 0, "deleted_at": time.Now()}).Error
}
