package conversation

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

func TestAssistantReplayAppendsAtomicallyAndClearsOnEdit(t *testing.T) {
	db := openConversationRepositoryTestDB(t)
	if err := db.AutoMigrate(&models.AssistantReplayStep{}); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	repo := NewRepo(db)
	chat := models.Conversation{UserID: 1, PublicID: "replay_chat"}
	if err := db.Create(&chat).Error; err != nil {
		t.Fatal(err)
	}
	msg := models.Message{ConversationID: chat.ID, UserID: chat.UserID, PublicID: "replay_message", RunID: "replay_run", Role: "assistant", Status: "pending"}
	if err := db.Create(&msg).Error; err != nil {
		t.Fatal(err)
	}
	first := repository.AssistantReplayAppend{UserID: msg.UserID, ConversationID: chat.ID, MessageID: msg.ID, RunID: msg.RunID, Ciphertext: "前一步"}
	manifest := repository.AssistantReplayManifestPrefix + `tool"}`
	if err := repo.SaveAssistantCheckpoint(ctx, first, manifest); err != nil {
		t.Fatal(err)
	}
	if err := repo.SaveAssistantCheckpoint(ctx, first, manifest); !errors.Is(err, repository.ErrConflict) {
		t.Fatalf("retry with stale manifest returned %v", err)
	}
	final := first
	final.PreviousManifest = manifest
	final.Ciphertext = "最终步"
	completion := repository.AssistantMessageCompletionUpdate{Status: "success", Content: "answer", ReplayAppend: &final,
		ProviderStateJSON: repository.AssistantReplayManifestPrefix + `final"}`}
	if err := repo.UpdateAssistantMessageCompletion(ctx, msg.ID, completion); err == nil {
		t.Fatal("completion committed a duplicate step")
	}
	var stored models.Message
	if err := db.First(&stored, msg.ID).Error; err != nil || stored.Status != "pending" || stored.ProviderStateJSON != manifest || stored.Content != "" {
		t.Fatalf("failed completion changed message to %#v, %v", stored, err)
	}
	final.StepIndex = 1
	if err := repo.UpdateAssistantMessageCompletion(ctx, msg.ID, completion); err != nil {
		t.Fatal(err)
	}
	read := func(userID uint, budget int) []repository.AssistantReplayStep {
		t.Helper()
		rows, err := repo.ListAssistantReplaySteps(ctx, userID, chat.ID, []uint{msg.ID}, budget)
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	if got := read(msg.UserID, len(first.Ciphertext)-1); len(got) != 0 {
		t.Fatalf("query exceeded byte budget: %#v", got)
	}
	if got := read(msg.UserID+1, 64); len(got) != 0 {
		t.Fatalf("query crossed ownership: %#v", got)
	}
	if got := read(msg.UserID, len(first.Ciphertext)+len(final.Ciphertext)); len(got) != 2 || got[0].Ciphertext != first.Ciphertext || got[1].Ciphertext != final.Ciphertext {
		t.Fatalf("stored steps = %#v", got)
	}
	updated, err := repo.UpdateMessageContent(ctx, msg.UserID, msg.PublicID, "edited answer", nil, time.Now())
	if err != nil || updated == nil || updated.ProviderStateJSON != "" {
		t.Fatalf("edit retained replay manifest: %#v, %v", updated, err)
	}
	var count int64
	if err := db.Model(&models.AssistantReplayStep{}).Where("message_id = ?", msg.ID).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("edit retained %d replay rows: %v", count, err)
	}
}

func TestListMessageAncestorsBoundsInlineReplayStateInSQL(t *testing.T) {
	db := openConversationRepositoryTestDB(t)
	repo := NewRepo(db)
	old := models.Message{ConversationID: 7, UserID: 1, PublicID: "old", Role: "assistant", Status: "success", Content: "retained",
		ReasoningContent: "opaque", ProviderStateJSON: repository.AssistantReplayV1Prefix + strings.Repeat("a", 64) + `"}`}
	if err := db.Create(&old).Error; err != nil {
		t.Fatal(err)
	}
	recent := models.Message{ConversationID: old.ConversationID, UserID: old.UserID, PublicID: "recent", ParentMessageID: &old.ID,
		Role: "assistant", Status: "success", ProviderStateJSON: repository.AssistantReplayManifestPrefix + `latest"}`}
	if err := db.Create(&recent).Error; err != nil {
		t.Fatal(err)
	}
	path, err := repo.ListMessageAncestorsWithReplayBudget(t.Context(), old.ConversationID, recent.ID, 2, len(recent.ProviderStateJSON))
	if err != nil || len(path) != 2 {
		t.Fatalf("load path: %#v, %v", path, err)
	}
	if path[0].Content != old.Content || path[0].ProviderStateJSON != "" || path[0].ReasoningContent != "" || path[1].ProviderStateJSON != recent.ProviderStateJSON {
		t.Fatalf("unexpected projections under byte budget: %#v", path)
	}
}
