package chatreplay

import (
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Clear removes matching manifests and their steps in the caller's transaction.
func Clear(tx, messages *gorm.DB) error {
	var cleared []models.Message
	result := messages.Where("substr(provider_state_json, 1, ?) = ?", len(repository.AssistantReplayManifestPrefix), repository.AssistantReplayManifestPrefix).
		Clauses(clause.Returning{Columns: []clause.Column{{Name: "id"}}}).
		Model(&cleared).UpdateColumn("provider_state_json", "")
	if result.Error != nil || len(cleared) == 0 {
		return result.Error
	}
	ids := make([]uint, len(cleared))
	for i, item := range cleared {
		ids[i] = item.ID
	}
	for start := 0; start < len(ids); start += 256 {
		if err := tx.Where("message_id IN ?", ids[start:min(start+256, len(ids))]).Delete(&models.AssistantReplayStep{}).Error; err != nil {
			return err
		}
	}
	return nil
}
