package conversation

import (
	"context"
	"fmt"
	"slices"

	domainconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/dberror"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"gorm.io/gorm"
)

const (
	maxContinuationToolCalls       = 64
	maxContinuationToolInputBytes  = 32 * 1024
	maxContinuationToolOutputBytes = 128 * 1024
)

func (r *Repo) ListContinuationToolCalls(ctx context.Context, scope repository.HistoricalMessageScope, messageIDs []uint) ([]domainconversation.ToolCall, error) {
	if !scope.Valid() || len(messageIDs) == 0 {
		return nil, nil
	}
	db := r.db.WithContext(ctx)
	// Limit IDs before reading the payload columns. Match every part of the event's ownership to the message.
	recent := continuationToolCallsQuery(db, scope, messageIDs).
		Select("chat_run_events.id").
		Order("chat_run_events.started_at DESC, chat_run_events.id DESC").
		Limit(maxContinuationToolCalls)
	inputSize := conversationEventJSONSizeExpression(db, "input_json")
	outputSize := conversationEventJSONSizeExpression(db, "output_json")

	var calls []domainconversation.ToolCall
	if err := db.Model(&models.ChatRunEvent{}).
		Select([]string{
			"id", "message_id", "conversation_id", "user_id", "run_id", "tool_call_id", "event_type AS tool_type",
			"tool_name", "mcp_server_id", "mcp_server_name", "status", "created_at", "updated_at",
			fmt.Sprintf("CASE WHEN %s <= %d THEN input_json ELSE '' END AS input_json", inputSize, maxContinuationToolInputBytes),
			fmt.Sprintf("%s > %d AS input_omitted", inputSize, maxContinuationToolInputBytes),
			fmt.Sprintf("CASE WHEN %s <= %d THEN output_json ELSE '' END AS output_json", outputSize, maxContinuationToolOutputBytes),
			fmt.Sprintf("%s > %d AS output_omitted", outputSize, maxContinuationToolOutputBytes),
		}).
		Where("id IN (?)", recent).
		Order("started_at DESC, id DESC").
		Scan(&calls).Error; err != nil {
		return nil, dberror.Translate(err)
	}
	slices.Reverse(calls)
	return calls, nil
}

func (r *Repo) FindCompletedContinuationToolCall(ctx context.Context, scope repository.HistoricalMessageScope, messageIDs []uint, serverID uint, toolName, canonicalInput string) (*domainconversation.ToolCall, error) {
	if !scope.Valid() || len(messageIDs) == 0 || serverID == 0 || toolName == "" || canonicalInput == "" {
		return nil, nil
	}
	db := r.db.WithContext(ctx)
	// Model MCP calls persist the same canonical JSON they dispatch. Attachment
	// processors log an audit summary in input_json instead of the arguments.
	match := continuationToolCallsQuery(db, scope, messageIDs).
		Select("chat_run_events.id").
		Where("chat_run_events.mcp_server_id = ? AND chat_run_events.tool_name = ? AND chat_run_events.input_json = ?", serverID, toolName, canonicalInput).
		Where("chat_run_events.event_type <> ? AND chat_run_events.status IN ?", "mcp_attachment", []string{"completed", "success", "reused"}).
		Order("CASE WHEN chat_run_events.status = 'reused' THEN 1 ELSE 0 END").
		Order("chat_run_events.started_at DESC, chat_run_events.id DESC").
		Limit(1)
	outputSize := conversationEventJSONSizeExpression(db, "output_json")
	var call domainconversation.ToolCall
	result := db.Model(&models.ChatRunEvent{}).
		Select([]string{
			"id", "message_id", "run_id", "status",
			fmt.Sprintf("CASE WHEN %s <= %d THEN output_json ELSE '' END AS output_json", outputSize, maxContinuationToolOutputBytes),
			fmt.Sprintf("%s > %d AS output_omitted", outputSize, maxContinuationToolOutputBytes),
		}).
		Where("id IN (?)", match).
		Scan(&call)
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, dberror.Translate(result.Error)
	}
	return &call, nil
}

func continuationToolCallsQuery(db *gorm.DB, scope repository.HistoricalMessageScope, messageIDs []uint) *gorm.DB {
	return db.Model(&models.ChatRunEvent{}).
		Joins(`JOIN chat_messages AS owner ON owner.id = chat_run_events.message_id
			AND owner.conversation_id = chat_run_events.conversation_id
			AND owner.user_id = chat_run_events.user_id
			AND owner.run_id = chat_run_events.run_id
			AND owner.deleted_at IS NULL`).
		Where("owner.role = ? AND owner.status IN ? AND owner.run_id <> ''", "assistant", []string{"interrupted", "canceled"}).
		Where("chat_run_events.event_scope = ?", chatRunEventScopeToolCall).
		Where("chat_run_events.message_id IN ?", messageIDs).
		Where("chat_run_events.message_id IN (?)", historicalMessageScopeSubquery(db, scope))
}
