package conversation

import (
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"gorm.io/gorm"
)

func TestListContinuationToolCalls(t *testing.T) {
	t.Run("SQLite", func(t *testing.T) {
		testListContinuationToolCalls(t, openConversationRepositoryTestDB(t))
	})
	t.Run("Postgres", func(t *testing.T) {
		dsn := strings.TrimSpace(os.Getenv("DEEIX_TEST_DATABASE_DSN"))
		if dsn == "" {
			t.Skip("set DEEIX_TEST_DATABASE_DSN to run PostgreSQL continuation tool lookup")
		}
		db, cleanup := openConversationPostgresIntegrationDB(t, dsn)
		t.Cleanup(cleanup)
		if err := db.AutoMigrate(&models.Message{}, &models.ChatRunEvent{}); err != nil {
			t.Fatalf("migrate continuation models: %v", err)
		}
		testListContinuationToolCalls(t, db)
	})
}

func testListContinuationToolCalls(t *testing.T, db *gorm.DB) {
	t.Helper()
	const conversationID, userID = 8, 17
	startedAt := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	message := func(name, role, status string, parent *uint) models.Message {
		t.Helper()
		row := models.Message{ConversationID: conversationID, UserID: userID, PublicID: name, RunID: "run_" + name, Role: role, Status: status, ParentMessageID: parent}
		if err := db.Create(&row).Error; err != nil {
			t.Fatalf("create message %s: %v", name, err)
		}
		return row
	}
	event := func(owner models.Message, id, status string, seconds int) models.ChatRunEvent {
		return models.ChatRunEvent{
			MessageID: owner.ID, ConversationID: owner.ConversationID, UserID: owner.UserID, RunID: owner.RunID,
			EventScope: chatRunEventScopeToolCall, EventID: id, EventType: "function", ToolCallID: id,
			ToolName: "lookup", MCPServerID: 19, MCPServerName: "archive", Status: status,
			InputJSON: `{"query":"example"}`, ErrorJSON: "hidden error detail", PayloadJSON: "hidden trace detail",
			StartedAt: startedAt.Add(time.Duration(seconds) * time.Second),
		}
	}
	write := func(rows []models.ChatRunEvent) {
		t.Helper()
		if err := db.CreateInBatches(&rows, 20).Error; err != nil {
			t.Fatalf("create tool events: %v", err)
		}
	}
	root := message("older", "assistant", "interrupted", nil)
	user := message("user", "user", "interrupted", &root.ID)
	prior := message("prior", "assistant", "interrupted", &user.ID)
	complete := message("complete", "assistant", "success", &prior.ID)
	target := message("target", "assistant", "canceled", &complete.ID)
	leaf := message("leaf", "assistant", "interrupted", &target.ID)
	sibling := message("sibling", "assistant", "interrupted", &complete.ID)
	deleted := message("deleted", "assistant", "interrupted", &leaf.ID)
	if err := db.Delete(&deleted).Error; err != nil {
		t.Fatalf("delete message: %v", err)
	}
	foreignUserEvent := event(target, "foreign_user", "success", 40)
	foreignUserEvent.UserID++
	foreignConversationEvent := event(target, "foreign_conversation", "success", 40)
	foreignConversationEvent.ConversationID++
	foreignRunEvent := event(target, "foreign_run", "success", 40)
	foreignRunEvent.RunID = "run_other"
	trace := event(target, "trace", "success", 40)
	trace.EventScope = chatRunEventScopeTraceEvent
	large := event(target, "large", "success", 4)
	large.InputJSON = `{"query":"` + strings.Repeat("猫", maxContinuationToolInputBytes/3+1) + `"}`
	large.OutputJSON = `"` + strings.Repeat("猫", maxContinuationToolOutputBytes/3+1) + `"`
	withinLimit := event(prior, "within_limit", "success", 1)
	withinLimit.InputJSON = `"` + strings.Repeat("a", maxContinuationToolInputBytes-2) + `"`
	withinLimit.OutputJSON = `"` + strings.Repeat("b", maxContinuationToolOutputBytes-2) + `"`
	deletedEvent := event(target, "deleted_event", "success", 40)
	deletedEvent.DeletedAt = gorm.DeletedAt{Time: time.Now(), Valid: true}
	write([]models.ChatRunEvent{
		event(target, "failed", "error", 3), large, event(target, "uncompleted", "requested", 2), withinLimit,
		event(root, "outside_selection", "success", 40), event(user, "wrong_role", "success", 40),
		event(complete, "complete_owner", "success", 40), event(sibling, "sibling", "success", 40),
		event(leaf, "leaf", "success", 40), event(deleted, "deleted", "success", 40), deletedEvent,
		foreignUserEvent, foreignConversationEvent, foreignRunEvent, trace,
	})
	scope := repository.HistoricalMessageScope{ConversationID: conversationID, UserID: userID, LeafMessageID: leaf.ID}
	selected := []uint{user.ID, prior.ID, complete.ID, target.ID, sibling.ID, leaf.ID, deleted.ID}
	repo := NewRepo(db)
	calls, err := repo.ListContinuationToolCalls(t.Context(), scope, selected)
	if err != nil {
		t.Fatalf("read continuation tools: %v", err)
	}
	ids := make([]string, 0, len(calls))
	for _, call := range calls {
		ids = append(ids, call.ToolCallID)
		if call.ID == 0 || call.ConversationID != conversationID || call.UserID != userID ||
			call.ToolName != "lookup" || call.ToolType != "function" || call.MCPServerID != 19 || call.MCPServerName != "archive" || call.ErrorJSON != "" {
			t.Errorf("unexpected continuation tool metadata for %s", call.ToolCallID)
		}
	}
	if want := []string{"within_limit", "uncompleted", "failed", "large"}; !slices.Equal(ids, want) {
		t.Fatalf("tool calls = %v, want %v", ids, want)
	}
	if call := calls[0]; call.MessageID != prior.ID || call.RunID != prior.RunID || call.Status != "success" ||
		call.InputOmitted || call.OutputOmitted || call.InputJSON != withinLimit.InputJSON || call.OutputJSON != withinLimit.OutputJSON {
		t.Error("expected complete payload and ownership at the exact byte limits")
	}
	if calls[1].Status != "requested" || calls[1].OutputJSON != "" || calls[1].OutputOmitted || calls[2].Status != "error" {
		t.Error("expected original unfinished and failed states, with an explicit empty result")
	}
	if call := calls[3]; call.MessageID != target.ID || call.RunID != target.RunID || call.Status != "success" ||
		!call.InputOmitted || !call.OutputOmitted || call.InputJSON != "" || call.OutputJSON != "" {
		t.Error("expected omission markers for both oversized payloads")
	}

	boundedScope := scope
	boundedScope.ExcludeThroughMessageID = prior.ID
	calls, err = repo.ListContinuationToolCalls(t.Context(), boundedScope, selected)
	if err != nil || len(calls) != 3 {
		t.Fatalf("tool calls past historical boundary = %d, err = %v", len(calls), err)
	}
	foreignScope := scope
	foreignScope.UserID++
	calls, err = repo.ListContinuationToolCalls(t.Context(), foreignScope, selected)
	if err != nil || len(calls) != 0 {
		t.Fatalf("tool calls for foreign user = %d, err = %v", len(calls), err)
	}

	more := make([]models.ChatRunEvent, 0, maxContinuationToolCalls+2)
	for index := 0; index < maxContinuationToolCalls+2; index++ {
		more = append(more, event(target, fmt.Sprintf("batch_%d", index), "reused", 50))
	}
	write(more)
	calls, err = repo.ListContinuationToolCalls(t.Context(), scope, selected)
	if err != nil || len(calls) != maxContinuationToolCalls {
		t.Fatalf("bounded tool calls = %d, err = %v", len(calls), err)
	}
	for index, call := range calls {
		if want := fmt.Sprintf("batch_%d", index+2); call.ToolCallID != want || call.Status != "reused" {
			t.Errorf("call %d = %s (%s), want %s (reused)", index, call.ToolCallID, call.Status, want)
		}
	}

	// The bounded observations no longer include the large call. It still
	// matches by the complete arguments without retrieving its large payload.
	attachment := event(target, "attachment_audit", "success", 60)
	attachment.EventType = "mcp_attachment"
	attachment.InputJSON = large.InputJSON
	failedRepeat := event(target, "failed_repeat", "error", 61)
	failedRepeat.InputJSON = large.InputJSON
	wrongRun := event(target, "large_wrong_run", "success", 62)
	wrongRun.RunID, wrongRun.InputJSON = "run_other", large.InputJSON
	siblingRepeat := event(sibling, "large_sibling", "success", 63)
	siblingRepeat.InputJSON = large.InputJSON
	differentTool := event(target, "case_distinct_tool", "success", 64)
	differentTool.ToolName, differentTool.InputJSON = "LOOKUP", large.InputJSON
	write([]models.ChatRunEvent{attachment, failedRepeat, wrongRun, siblingRepeat, differentTool})
	match, err := repo.FindCompletedContinuationToolCall(t.Context(), scope, selected, large.MCPServerID, large.ToolName, large.InputJSON)
	if err != nil || match == nil || match.MessageID != target.ID || match.RunID != target.RunID || match.Status != "success" ||
		match.InputJSON != "" || match.OutputJSON != "" || !match.OutputOmitted {
		t.Fatalf("lookup skipped or returned an unbounded result for the completed operation: %+v, err = %v", match, err)
	}
	match, err = repo.FindCompletedContinuationToolCall(t.Context(), scope, selected, large.MCPServerID, large.ToolName, strings.Replace(large.InputJSON, "猫", "犬", 1))
	if err != nil || match != nil {
		t.Fatalf("lookup matched different arguments: %+v, err = %v", match, err)
	}
}
