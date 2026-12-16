package conversation

import (
	"context"
	"fmt"
	"strings"

	domainconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/chatreplay"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/dberror"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func lockReplayConversation(tx *gorm.DB, conversationID, userID uint) error {
	var item models.Conversation
	return tx.Clauses(clause.Locking{Strength: "SHARE"}).Select("id").
		Where("id = ? AND user_id = ?", conversationID, userID).First(&item).Error
}

func lockReplayCompletion(tx *gorm.DB, completion repository.AssistantMessageCompletionUpdate) error {
	if step := completion.ReplayAppend; step != nil {
		return lockReplayConversation(tx, step.ConversationID, step.UserID)
	}
	return nil
}

// SaveAssistantCheckpoint commits a step and its manifest without changing message status or timestamps.
func (r *Repo) SaveAssistantCheckpoint(ctx context.Context, appendStep repository.AssistantReplayAppend, manifest string) error {
	return dberror.Translate(r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockReplayConversation(tx, appendStep.ConversationID, appendStep.UserID); err != nil {
			return err
		}
		return appendAssistantReplayStep(tx, appendStep, manifest)
	}))
}

func appendAssistantReplayStep(tx *gorm.DB, step repository.AssistantReplayAppend, manifest string) error {
	if step.StepIndex < 0 || step.StepIndex >= repository.MaxAssistantReplayStepCount ||
		len(step.Ciphertext) == 0 || len(step.Ciphertext) > repository.MaxAssistantReplayCipherBytes ||
		!strings.HasPrefix(manifest, repository.AssistantReplayManifestPrefix) {
		return repository.ErrInvalidInput
	}
	result := tx.Model(&models.Message{}).
		Where("id = ? AND user_id = ? AND conversation_id = ? AND run_id = ?", step.MessageID, step.UserID, step.ConversationID, step.RunID).
		Where("role = 'assistant' AND status = 'pending' AND edited_at IS NULL AND provider_state_json = ?", step.PreviousManifest).
		UpdateColumn("provider_state_json", manifest)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return repository.ErrConflict
	}
	return tx.Create(&models.AssistantReplayStep{MessageID: step.MessageID, StepIndex: step.StepIndex, Ciphertext: step.Ciphertext}).Error
}

func (r *Repo) ClearAssistantCheckpoint(ctx context.Context, m domainconversation.Message) error {
	return dberror.Translate(r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return chatreplay.Clear(tx, tx.Model(&models.Message{}).
			Where("id = ? AND user_id = ? AND conversation_id = ? AND run_id = ?", m.ID, m.UserID, m.ConversationID, m.RunID).
			Where("role = 'assistant' AND status IN ('pending', 'interrupted', 'canceled') AND provider_state_json = ?", m.ProviderStateJSON))
	}))
}

// ListAssistantReplaySteps filters ownership and byte counts before selecting ciphertext.
func (r *Repo) ListAssistantReplaySteps(ctx context.Context, userID, conversationID uint, messageIDs []uint, budget int) ([]repository.AssistantReplayStep, error) {
	if userID == 0 || conversationID == 0 || len(messageIDs) == 0 || budget <= 0 {
		return nil, nil
	}
	db := r.db.WithContext(ctx)
	byteLength := replayByteLength(db, "s.ciphertext")
	query := fmt.Sprintf(`
WITH sizes AS (
    SELECT s.message_id, s.step_index, %s AS byte_size
    FROM chat_assistant_replay_steps s
    JOIN chat_messages m ON m.id = s.message_id
    JOIN chat_conversations c ON c.id = m.conversation_id AND c.user_id = m.user_id AND c.deleted_at IS NULL
    WHERE m.user_id = ? AND m.conversation_id = ? AND m.id IN ?
      AND m.deleted_at IS NULL AND m.edited_at IS NULL AND m.role = 'assistant'
      AND m.status IN ('success', 'interrupted', 'canceled')
      AND substr(m.provider_state_json, 1, ?) = ?
      AND s.step_index >= 0 AND s.step_index < ?
), bounded AS (
    SELECT message_id, step_index, SUM(byte_size) OVER (ORDER BY message_id DESC, step_index) AS total_bytes
    FROM sizes
    WHERE byte_size > 0 AND byte_size <= ?
)
SELECT s.message_id, s.step_index, s.ciphertext
FROM bounded b
JOIN chat_assistant_replay_steps s ON s.message_id = b.message_id AND s.step_index = b.step_index
WHERE b.total_bytes <= ?
ORDER BY s.message_id DESC, s.step_index`, byteLength)
	var rows []repository.AssistantReplayStep
	err := db.Raw(query, userID, conversationID, messageIDs, len(repository.AssistantReplayManifestPrefix), repository.AssistantReplayManifestPrefix,
		repository.MaxAssistantReplayStepCount, repository.MaxAssistantReplayCipherBytes, min(budget, repository.MaxAssistantReplayReadBytes)).Scan(&rows).Error
	return rows, dberror.Translate(err)
}

func replayByteLength(db *gorm.DB, column string) string {
	if db.Dialector.Name() == "sqlite" {
		return fmt.Sprintf("LENGTH(CAST(%s AS BLOB))", column)
	}
	return fmt.Sprintf("OCTET_LENGTH(%s)", column)
}

func updateAssistantCompletion(tx *gorm.DB, messageID uint, completion repository.AssistantMessageCompletionUpdate, updates map[string]any) error {
	query := tx.Model(&models.Message{}).Where("id = ?", messageID)
	if step := completion.ReplayAppend; step != nil {
		if messageID != step.MessageID || completion.Status != "success" {
			return repository.ErrInvalidInput
		}
		if err := appendAssistantReplayStep(tx, *step, completion.ProviderStateJSON); err != nil {
			return err
		}
	} else if strings.HasPrefix(completion.ProviderStateJSON, repository.AssistantReplayManifestPrefix) &&
		(completion.Status == "interrupted" || completion.Status == "canceled") {
		// Retain the manifest already committed by the checkpoint writer.
		delete(updates, "provider_state_json")
		query = query.Where("role = 'assistant' AND edited_at IS NULL AND status IN ('pending', 'interrupted', 'canceled')")
	} else {
		if err := chatreplay.Clear(tx, tx.Model(&models.Message{}).Where("id = ?", messageID)); err != nil {
			return err
		}
		if strings.HasPrefix(completion.ProviderStateJSON, repository.AssistantReplayManifestPrefix) {
			updates["provider_state_json"] = ""
		}
	}
	return query.Updates(updates).Error
}
