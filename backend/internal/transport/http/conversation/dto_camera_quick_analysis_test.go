package conversation

import (
	"encoding/json"
	"testing"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
)

func TestCameraQuickAnalysisDTOExposesOnlyPublicSnapshot(t *testing.T) {
	task := domain.CameraQuickAnalysis{
		UserID: 3, TaskID: "task", BindingKey: "selection", Status: "completed", Markdown: "public", Verdict: "OK",
		Version: 4, BindingDigest: "private digest", UpstreamResponseID: "private upstream", AuthorizationJSON: "private billing",
	}
	data, err := json.Marshal(toCameraQuickAnalysis(task))
	if err != nil {
		t.Fatal(err)
	}
	var result map[string]any
	if err := json.Unmarshal(data, &result); err != nil {
		t.Fatal(err)
	}
	if len(result) != 8 || result["taskId"] != "task" || result["bindingKey"] != "selection" ||
		result["status"] != "completed" || result["markdown"] != "public" || result["verdict"] != "OK" ||
		result["version"] != float64(4) || result["retryable"] != false || result["updatedAt"] == nil {
		t.Fatalf("unexpected snapshot contract: %s", data)
	}
}
