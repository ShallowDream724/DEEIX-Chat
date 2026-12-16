package llm

import (
	"strings"
	"testing"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/tokenestimate"
)

func TestResponsesReplayTokensIncludeHostedLogsWithoutCountingCiphertext(t *testing.T) {
	adapter := portllm.AdapterOpenAIResponses
	call := portllm.ToolCall{ToolCallID: "call_1", ToolName: "check_file", ToolType: "function_call", ArgumentsJSON: `{"path":"go.mod"}`}
	estimate := func(log, ciphertext string) int64 {
		output := &portllm.GenerateOutput{
			Text:      "The lint command finished.",
			Usage:     portllm.Usage{ReasoningTokens: 100},
			ToolCalls: []portllm.ToolCall{call},
		}
		output.NativeReplay = encodeNativeProviderReplay(adapter, []map[string]any{
			{"type": "reasoning", "encrypted_content": ciphertext, "summary": []any{map[string]any{"type": "summary_text", "text": "Private reasoning summary"}}},
			{"type": "code_interpreter_call", "code": "print(log)", "outputs": []any{map[string]any{"type": "logs", "logs": log}}},
			{"type": "message", "content": []any{map[string]any{"type": "output_text", "text": output.Text}}},
			{"type": "function_call", "call_id": call.ToolCallID, "name": call.ToolName, "arguments": call.ArgumentsJSON},
		})
		setNativeContentTokens(output, adapter)
		return output.NativeContentTokens
	}
	shortLog := "warning at line 42"
	longLog := strings.Repeat(shortLog+"\n", 4000)
	small := estimate(shortLog, "opaque")
	if got := estimate(shortLog, strings.Repeat("ciphertext", 10000)); got != small {
		t.Fatalf("ciphertext length changed the estimate from %d to %d", small, got)
	}
	want := tokenestimate.Estimate(longLog) - tokenestimate.Estimate(shortLog)
	if got := estimate(longLog, "opaque") - small; got != want {
		t.Fatalf("growing hosted logs added %d tokens, want %d", got, want)
	}
	if small < 100 || small > 200 {
		t.Fatalf("short replay with 100 reasoning tokens estimated at %d", small)
	}
}
