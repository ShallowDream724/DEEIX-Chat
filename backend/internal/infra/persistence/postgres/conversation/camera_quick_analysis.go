package conversation

import (
	"context"
	"errors"
	"time"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func cameraQuickDomain(row models.CameraQuickAnalysis) domain.CameraQuickAnalysis {
	return domain.CameraQuickAnalysis{
		UserID: row.UserID, TaskID: row.TaskID, BindingKey: row.BindingKey, BindingDigest: row.BindingDigest,
		InputDigest: row.InputDigest, OperationID: row.OperationID, Status: row.Status, Markdown: row.Markdown, Verdict: row.Verdict,
		Reason: row.Reason, Retryable: row.Retryable, Version: row.Version, CreatedAt: row.CreatedAt,
		UpdatedAt: row.UpdatedAt, StopRequested: row.StopRequested, Dispatched: row.Dispatched,
		UpstreamResponseID: row.UpstreamResponseID,
		ObservedUsageJSON:  row.ObservedUsageJSON,
	}
}

func (r *Repo) StageCameraQuickUsage(ctx context.Context, task domain.CameraQuickAnalysis, observed string) error {
	result := r.db.WithContext(ctx).Model(&models.CameraQuickAnalysis{}).
		Where("task_id = ? AND user_id = ?", task.TaskID, task.UserID).
		Updates(map[string]any{"observed_usage_json": observed, "usage_retryable": true})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return repository.ErrNotFound
	}
	return nil
}

func (r *Repo) CloseCameraQuickUsage(ctx context.Context, task domain.CameraQuickAnalysis, settled bool) error {
	query := r.db.WithContext(ctx).Model(&models.CameraQuickAnalysis{}).
		Where("task_id = ? AND user_id = ? AND usage_retryable = ?", task.TaskID, task.UserID, true)
	values := map[string]any{"usage_retryable": false}
	if settled {
		values["observed_usage_json"] = ""
		values["reason"] = gorm.Expr("CASE WHEN reason <> ? THEN reason WHEN status = 'stopped' THEN 'interrupted' WHEN status = 'failed' THEN 'upstream_error' ELSE '' END", "reconciliation_pending")
		values["version"] = gorm.Expr("version + 1")
	}
	return query.Updates(values).Error
}

func (r *Repo) ListRecoverableCameraQuickUsage(ctx context.Context, limit int) ([]domain.CameraQuickAnalysis, error) {
	var rows []models.CameraQuickAnalysis
	err := r.db.WithContext(ctx).Where(
		"usage_retryable = ? AND observed_usage_json <> '' AND (status NOT IN ? OR expires_at <= ?)", true, []string{"queued", "running"}, time.Now(),
	).Order("updated_at ASC").Limit(limit).Find(&rows).Error
	if err != nil {
		return nil, err
	}
	result := make([]domain.CameraQuickAnalysis, 0, len(rows))
	for _, row := range rows {
		result = append(result, cameraQuickDomain(row))
	}
	return result, nil
}

func (r *Repo) ClaimCameraQuickAnalysis(ctx context.Context, input domain.CameraQuickAnalysis, expiresAt time.Time) (domain.CameraQuickAnalysis, bool, error) {
	var selected models.CameraQuickAnalysis
	created := false
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		binding := func() *gorm.DB {
			return tx.Where("user_id = ? AND binding_digest = ?", input.UserID, input.BindingDigest)
		}
		candidate := models.CameraQuickAnalysis{
			UserID: input.UserID, TaskID: input.TaskID, BindingKey: input.BindingKey,
			BindingDigest: input.BindingDigest, InputDigest: input.InputDigest, OperationID: input.OperationID, Status: "queued", ExpiresAt: expiresAt,
		}
		if input.OperationID != "" {
			// All explicit retries for one binding serialize on the original row.
			var original models.CameraQuickAnalysis
			err := binding().Clauses(clause.Locking{Strength: "UPDATE"}).Where("operation_id = ''").First(&original).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return repository.ErrNotFound
			} else if err != nil {
				return err
			} else {
				if original.InputDigest != input.InputDigest {
					return repository.ErrConflict
				}
				err = binding().Where("operation_id = ?", input.OperationID).First(&selected).Error
				if err == nil {
					return nil
				}
				if !errors.Is(err, gorm.ErrRecordNotFound) {
					return err
				}
				if err := binding().Order("id DESC").First(&selected).Error; err != nil {
					return err
				}
				if !selected.Retryable {
					return nil
				}
			}
		}
		result := tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "user_id"}, {Name: "binding_digest"}, {Name: "operation_id"}}, DoNothing: true,
		}).Create(&candidate)
		if result.Error != nil {
			return result.Error
		}
		created = result.RowsAffected == 1
		if created {
			selected = candidate
			return nil
		}
		if err := binding().Order("id DESC").First(&selected).Error; err != nil {
			return err
		}
		if selected.InputDigest != input.InputDigest {
			return repository.ErrConflict
		}
		return nil
	})
	return cameraQuickDomain(selected), created, err
}

func (r *Repo) FindCameraQuickAnalysis(ctx context.Context, userID uint, bindingDigest, operationID string) (domain.CameraQuickAnalysis, error) {
	query := r.db.WithContext(ctx).Where("user_id = ? AND binding_digest = ?", userID, bindingDigest)
	if operationID != "" {
		query = query.Where("operation_id = ?", operationID)
	}
	var row models.CameraQuickAnalysis
	if err := query.Order("id DESC").First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return domain.CameraQuickAnalysis{}, repository.ErrNotFound
		}
		return domain.CameraQuickAnalysis{}, err
	}
	return r.GetCameraQuickAnalysis(ctx, userID, row.TaskID)
}

func (r *Repo) GetCameraQuickAnalysis(ctx context.Context, userID uint, taskID string) (domain.CameraQuickAnalysis, error) {
	query := r.db.WithContext(ctx).Model(&models.CameraQuickAnalysis{}).Where("task_id = ? AND user_id = ?", taskID, userID)
	var row models.CameraQuickAnalysis
	if err := query.First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return domain.CameraQuickAnalysis{}, repository.ErrNotFound
		}
		return domain.CameraQuickAnalysis{}, err
	}
	if (row.Status == "queued" || row.Status == "running") && !row.ExpiresAt.After(time.Now()) {
		reason := "interrupted"
		if row.Dispatched {
			reason = "reconciliation_pending"
		}
		if err := query.Where("status IN ? AND expires_at <= ?", []string{"queued", "running"}, time.Now()).Updates(map[string]any{
			"status": "failed", "reason": reason, "retryable": !row.Dispatched, "version": gorm.Expr("version + 1"),
		}).Error; err != nil {
			return domain.CameraQuickAnalysis{}, err
		}
		if err := query.First(&row).Error; err != nil {
			return domain.CameraQuickAnalysis{}, err
		}
	}
	return cameraQuickDomain(row), nil
}

func (r *Repo) UpdateCameraQuickAnalysis(ctx context.Context, task domain.CameraQuickAnalysis, publish bool) (bool, error) {
	query := r.db.WithContext(ctx).Model(&models.CameraQuickAnalysis{}).
		Where("task_id = ? AND user_id = ? AND status IN ? AND expires_at > ?", task.TaskID, task.UserID, []string{"queued", "running"}, time.Now())
	if publish {
		query = query.Where("stop_requested = ?", false)
	}
	updates := map[string]any{
		"status": task.Status, "markdown": task.Markdown, "verdict": task.Verdict, "reason": task.Reason,
		"retryable": task.Retryable, "dispatched": task.Dispatched, "version": gorm.Expr("version + 1"),
	}
	if task.UpstreamResponseID != "" {
		updates["upstream_response_id"] = task.UpstreamResponseID
	}
	if task.AuthorizationJSON != "" {
		updates["authorization_json"] = task.AuthorizationJSON
	}
	result := query.Updates(updates)
	return result.RowsAffected == 1, result.Error
}

func (r *Repo) StopCameraQuickAnalysis(ctx context.Context, userID uint, taskID string) (domain.CameraQuickAnalysis, error) {
	result := r.db.WithContext(ctx).Model(&models.CameraQuickAnalysis{}).
		Where("task_id = ? AND user_id = ? AND status IN ? AND stop_requested = ?", taskID, userID, []string{"queued", "running"}, false).
		Updates(map[string]any{"stop_requested": true, "version": gorm.Expr("version + 1")})
	if result.Error != nil {
		return domain.CameraQuickAnalysis{}, result.Error
	}
	return r.GetCameraQuickAnalysis(ctx, userID, taskID)
}
