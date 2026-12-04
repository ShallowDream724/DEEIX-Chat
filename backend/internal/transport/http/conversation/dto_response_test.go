package conversation

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
)

func TestSanitizePublicTracePayloadRemovesKnowledgeEvidence(t *testing.T) {
	raw := `{
		"query":"internal policy",
		"file_names":["policy.md"],
		"citations":[{"file_id":"file_secret","file_name":"policy.md","preview":"confidential excerpt","score":0.9}],
		"stage":{"kind":"retrieval","status":"completed"}
	}`

	got := sanitizePublicTracePayloadJSON(raw)
	for _, secret := range []string{"file_secret", "policy.md", "confidential excerpt", "citations", "file_names"} {
		if strings.Contains(got, secret) {
			t.Fatalf("sanitizePublicTracePayloadJSON() leaked %q in %s", secret, got)
		}
	}
	if !strings.Contains(got, `"kind":"retrieval"`) || !strings.Contains(got, `"status":"completed"`) {
		t.Fatalf("sanitizePublicTracePayloadJSON() removed safe retrieval diagnostics: %s", got)
	}
}

func TestTraceBlockResponseCarriesStartedAtWhenSet(t *testing.T) {
	started := time.Now().Add(-time.Minute)
	resp := toTraceBlockResponse(&model.MessageTraceBlock{
		Title:       "模型思考",
		Status:      "completed",
		RoundID:     "round_1",
		StartedAt:   started,
		UpdatedAt:   started.Add(30 * time.Second),
		PayloadJSON: `{"tool_calls":[]}`,
	})
	if resp == nil || resp.StartedAt == nil || !resp.StartedAt.Equal(started) {
		t.Fatalf("expected startedAt in block response, got %#v", resp)
	}
}

func TestTraceBlockResponseOmitsZeroStartedAt(t *testing.T) {
	resp := toTraceBlockResponse(&model.MessageTraceBlock{
		Title:       "处理",
		Status:      "completed",
		PayloadJSON: `{"tool_calls":[]}`,
	})
	if resp == nil || resp.StartedAt != nil {
		t.Fatalf("expected omitted startedAt for zero value, got %#v", resp)
	}
	if resp.PayloadJSON == "" {
		t.Fatalf("expected payload to survive mapping, got %#v", resp)
	}
}

func TestMessageResponseExposesErrorRequestIDOnlyForFailedAssistantMessages(t *testing.T) {
	run := model.Run{RunID: "run_1", RequestID: "req-original-1"}
	cases := []struct {
		role   string
		status string
		want   string
	}{
		{"assistant", "error", "req-original-1"},
		{"assistant", "interrupted", "req-original-1"},
		{"assistant", "success", ""},
		{"assistant", "canceled", ""},
		{"assistant", "blocked", ""},
		{"user", "error", ""},
	}
	for _, tc := range cases {
		got := toMessageResponseWithRun(model.Message{Role: tc.role, Status: tc.status, RunID: run.RunID}, run).ErrorRequestID
		if got != tc.want {
			t.Errorf("role=%s status=%s: errorRequestID = %q, want %q", tc.role, tc.status, got, tc.want)
		}
	}
}

func TestMessageResponseKeepsProviderStatePrivate(t *testing.T) {
	message := model.Message{Role: "assistant", Content: "visible reply", ProviderStateJSON: `{"signature":"private-provider-state"}`}
	data, err := json.Marshal(toMessageResponseWithRun(message, model.Run{}))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "visible reply") || strings.Contains(string(data), "private-provider-state") {
		t.Fatalf("unexpected message response: %s", data)
	}
}

func TestFirstTokenTimingBelongsToTheMatchingAssistantRun(t *testing.T) {
	run := model.Run{RunID: "run-one", FirstTokenLatencyMS: 203}
	message := model.Message{Role: "assistant", RunID: run.RunID, LatencyMS: 1250}
	resp := toMessageResponseWithRun(message, run)
	if resp.FirstTokenLatencyMS == nil || *resp.FirstTokenLatencyMS != 203 || resp.LatencyMS != 1250 {
		t.Fatalf("expected distinct first-token and total timing, got %#v", resp)
	}
	run.FirstTokenLatencyMS = 0
	if result := toMessageResponseWithRun(message, run); result.FirstTokenLatencyMS == nil || *result.FirstTokenLatencyMS != 0 {
		t.Fatal("a known run without a timing must be distinguishable from a legacy response")
	}
	message.Role = "user"
	if toMessageResponseWithRun(message, run).FirstTokenLatencyMS != nil {
		t.Fatal("user messages have no first-token timing")
	}
	message.Role, message.RunID = "assistant", "another-run"
	if toMessageResponseWithRun(message, run).FirstTokenLatencyMS != nil {
		t.Fatal("timings crossed run IDs")
	}
}
