package conversation

import (
	"strings"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestSignedToolBatchReportsUnexecutedSuffix(t *testing.T) {
	calls := []llm.ToolCall{{ToolCallID: "first", ToolName: "count"}, {ToolCallID: "second", ToolName: "publish"}}
	execution := executeAssistantToolCallsResult{ExecutedToolCalls: calls[:1], ToolResults: []llm.ToolResult{{ToolCallID: "first", ToolName: "count", OutputJSON: "42"}}}
	assistant, results := toolFollowUpMessages(llm.Message{Role: "assistant", NativeReplay: []byte(`{"signed":true}`)}, calls, execution)
	if !hasAllToolCallResults(assistant.ToolCalls, results.ToolResults) || len(results.ToolResults) != 2 || results.ToolResults[0].OutputJSON != "42" {
		t.Fatal("lost the executed result or broke the signed batch")
	}
	skipped := results.ToolResults[1]
	if skipped.ToolCallID != "second" || skipped.ToolName != "publish" || skipped.Status != "error" || !strings.Contains(skipped.Error, "Not executed") || skipped.OutputJSON != "" {
		t.Fatalf("incorrect skipped result: %+v", skipped)
	}
}

func TestStatefulToolContinuationRequiresEveryRequestedCallResult(t *testing.T) {
	calls := []llm.ToolCall{{ToolCallID: "call_a"}, {ToolCallID: "call_b"}}
	complete := []llm.ToolResult{{ToolCallID: "call_b"}, {ToolCallID: "call_a", Status: "error"}}
	if !hasAllToolCallResults(calls, complete) {
		t.Fatal("complete results in another order should allow stateful continuation")
	}
	for _, results := range [][]llm.ToolResult{
		complete[:1],
		{{ToolCallID: "call_a"}, {ToolCallID: "unrelated"}},
		{{ToolCallID: "call_b"}, {ToolCallID: "call_b"}},
	} {
		if hasAllToolCallResults(calls, results) {
			t.Fatalf("incomplete call set should use the full request, got %#v", results)
		}
	}
}
