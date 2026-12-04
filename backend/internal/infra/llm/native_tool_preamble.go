package llm

import (
	"strings"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

// foldNativeToolPreamble moves the current answer prefix to the process trace.
// Call it at an ordered tool boundary or at the end of explicit commentary.
func foldNativeToolPreamble(result *portllm.GenerateOutput, toolCallID string) string {
	text := result.Text
	result.Text = ""
	if strings.TrimSpace(text) != "" {
		result.ProcessOrder = append(result.ProcessOrder, portllm.ProcessItemReference{AssistantText: text})
	}
	if toolCallID != "" {
		result.ProcessOrder = append(result.ProcessOrder, portllm.ProcessItemReference{ToolCallID: toolCallID})
	}
	return text
}
