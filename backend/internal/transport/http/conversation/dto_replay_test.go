package conversation

import (
	"encoding/json"
	"strings"
	"testing"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
)

func TestMessageResponseReportsSavedProgressWithoutExposingReplayState(t *testing.T) {
	const secret = "private-replay-material"
	m := model.Message{Role: "assistant", Status: "interrupted", ProviderStateJSON: secret}
	for _, tc := range []struct {
		status string
		state  string
		tools  int
		want   bool
	}{
		{"interrupted", secret, 0, true},
		{"canceled", "", 1, true},
		{"interrupted", "", 0, false},
		{"blocked", secret, 1, false},
		{"success", secret, 1, false},
	} {
		m.Status, m.ProviderStateJSON = tc.status, tc.state
		var run model.Run
		if tc.tools > 0 {
			run.ToolCallsCount = 1
		}
		resp := toMessageResponseWithRun(m, run)
		if resp.HasResumableWork != tc.want {
			t.Errorf("status=%s, tools=%d: got resumable=%t", tc.status, tc.tools, resp.HasResumableWork)
		}
		data, err := json.Marshal(resp)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), secret) {
			t.Fatal("private replay material exposed in message JSON")
		}
	}
}
