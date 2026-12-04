package conversation

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	appcompact "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/compact"
	appconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	convrepo "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/postgres/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestConversationAndMessageEditsHandleConcurrentSaves(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	sqlDB.SetMaxOpenConns(1)
	if err := db.AutoMigrate(&models.Conversation{}, &models.ConversationShare{}, &models.ConversationProject{}, &models.Message{}, &models.FileObject{}, &models.Attachment{}, &models.ConversationMessageFeedback{}); err != nil {
		t.Fatal(err)
	}
	conversation := models.Conversation{UserID: 1, PublicID: "conversation-public", Title: "original", SessionKey: "conversation-key", LabelsJSON: "[]", Status: "active"}
	if err := db.Create(&conversation).Error; err != nil {
		t.Fatal(err)
	}
	message := models.Message{UserID: 1, ConversationID: conversation.ID, PublicID: "message-public", Content: "original", Role: "user", ContentType: "text", Status: "success"}
	if err := db.Create(&message).Error; err != nil {
		t.Fatal(err)
	}
	cfg := config.NewRuntime(config.Config{})
	service := appconversation.NewServiceWithRuntime(appconversation.Dependencies{Config: cfg, Repository: convrepo.NewRepo(db), CompactService: &appcompact.Service{}})
	t.Cleanup(service.Close)
	handler := NewHandler(service, nil, nil, cfg, nil)
	app := gin.New()
	app.Use(func(c *gin.Context) {
		// Both authenticated clients are editing as the same owner.
		userID := uint(1)
		if c.GetHeader("X-Test-Actor") == "other" {
			userID = 2
		}
		c.Set(middleware.ContextKeyUserID, userID)
	})
	app.PATCH("/conversations/:id/title", handler.RenameConversation)
	app.PATCH("/messages/:id", handler.UpdateMessage)

	for _, tc := range []struct{ path, field, expected, current, code string }{
		{"/conversations/conversation-public/title", "title", "expectedTitle", "currentTitle", "conversation.title_conflict"},
		{"/messages/message-public", "content", "expectedContent", "currentContent", "message.content_conflict"},
	} {
		t.Run(tc.field, func(t *testing.T) {
			type result struct {
				status int
				body   struct {
					Code    string            `json:"errorCode"`
					Details map[string]string `json:"details"`
					Data    map[string]any    `json:"data"`
				}
			}
			save := func(actor, value string, expected *string) result {
				body := map[string]string{tc.field: value}
				if expected != nil {
					body[tc.expected] = *expected
				}
				data, _ := json.Marshal(body)
				request := httptest.NewRequest(http.MethodPatch, tc.path, strings.NewReader(string(data)))
				request.Header.Set("Content-Type", "application/json")
				request.Header.Set("X-Test-Actor", actor)
				recorder := httptest.NewRecorder()
				app.ServeHTTP(recorder, request)
				res := result{status: recorder.Code}
				if err := json.Unmarshal(recorder.Body.Bytes(), &res.body); err != nil {
					t.Errorf("decode HTTP %d body %s: %v", recorder.Code, recorder.Body.String(), err)
				}
				return res
			}
			original := "original"
			start := make(chan struct{})
			results := make(chan result, 2)
			for _, draft := range []string{"web draft", "app draft"} {
				go func() { <-start; results <- save("owner", draft, &original) }()
			}
			close(start)
			winner, conflict := <-results, <-results
			if winner.status == http.StatusConflict {
				winner, conflict = conflict, winner
			}
			value, ok := winner.body.Data[tc.field].(string)
			if winner.status != http.StatusOK || !ok || conflict.status != http.StatusConflict || conflict.body.Code != tc.code || conflict.body.Details[tc.current] != value {
				t.Fatalf("winner = %#v, conflict = %#v", winner, conflict)
			}
			retry := save("owner", value, &original)
			if retry.status != http.StatusOK || retry.body.Data[tc.field] != value || retry.body.Data["updatedAt"] != winner.body.Data["updatedAt"] {
				t.Fatalf("idempotent retry = %#v, want unchanged winner %#v", retry, winner)
			}
			if denied := save("other", "spoofed", &value); denied.status != http.StatusNotFound || denied.body.Details != nil {
				t.Fatalf("unauthorized edit disclosed the target: %#v", denied)
			}
			if reconciled := save("owner", "confirmed draft", &value); reconciled.status != http.StatusOK || reconciled.body.Data[tc.field] != "confirmed draft" {
				t.Fatalf("confirmed draft = %#v", reconciled)
			}
			if legacy := save("owner", "legacy client", nil); legacy.status != http.StatusOK || legacy.body.Data[tc.field] != "legacy client" {
				t.Fatalf("legacy edit = %#v", legacy)
			}
		})
	}
}
