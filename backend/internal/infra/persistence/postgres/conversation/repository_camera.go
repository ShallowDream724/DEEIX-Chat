package conversation

import (
	"context"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"gorm.io/gorm/clause"
)

// The unique live question key includes the owning account, page, question and crop revision.
func (r *Repo) FindCameraConversation(ctx context.Context, userID uint, key string) (*model.Conversation, error) {
	var row models.Conversation
	if err := r.db.WithContext(ctx).Where("user_id = ? AND camera_question_key = ?", userID, key).First(&row).Error; err != nil {
		return nil, translateError(err)
	}
	item := toConversationDomain(row)
	return &item, nil
}
func (r *Repo) OpenCameraConversation(ctx context.Context, item *model.Conversation) (*model.Conversation, error) {
	row := toConversationModel(item)
	if err := r.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
		return nil, translateError(err)
	}
	return r.FindCameraConversation(ctx, item.UserID, item.CameraQuestionKey)
}
func (r *Repo) LatestCameraMode(ctx context.Context, userID uint) (string, error) {
	var modes []string
	err := r.db.WithContext(ctx).Model(&models.Conversation{}).Where("user_id = ? AND camera_question_key IS NOT NULL AND message_count > 0", userID).Order("updated_at DESC,id DESC").Limit(1).Pluck("camera_mode", &modes).Error
	if len(modes) == 0 {
		return "", translateError(err)
	}
	return modes[0], translateError(err)
}

func (r *Repo) SetCameraMode(ctx context.Context, userID, id uint, mode, modelName, provider, quote string) error {
	return translateError(r.db.WithContext(ctx).Model(&models.Conversation{}).Where("user_id = ? AND id = ? AND camera_question_key IS NOT NULL", userID, id).Updates(map[string]any{"camera_mode": mode, "model": modelName, "provider": provider, "camera_quote": quote}).Error)
}
