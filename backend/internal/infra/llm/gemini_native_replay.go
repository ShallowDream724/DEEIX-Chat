package llm

import (
	"crypto/rand"
	"strings"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

const geminiLocalCallIDPrefix = "deeix_gc_"

// GenerateContent correlates calls without provider IDs by name and position.
// DEEIX uses a local identity to persist and match each execution, including
// parallel calls to the same function. The provider parts remain untouched.
func geminiLocalToolCallID(providerID string) string {
	if providerID != "" {
		return providerID
	}
	return geminiLocalCallIDPrefix + rand.Text()
}

func geminiProviderToolCallID(id string) string {
	id = strings.TrimSpace(id)
	if strings.HasPrefix(id, geminiLocalCallIDPrefix) {
		return ""
	}
	return id
}

func inspectGeminiReplayWithCalls(parts []map[string]any, recorded []portllm.ToolCall) ([]portllm.ToolCall, bool) {
	calls, ok := inspectGeminiReplay(parts)
	if !ok || len(calls) != len(recorded) {
		return nil, false
	}
	for i, call := range calls {
		if call.ToolName != recorded[i].ToolName || call.ToolCallID != geminiProviderToolCallID(recorded[i].ToolCallID) ||
			call.ArgumentsJSON != recorded[i].ArgumentsJSON {
			return nil, false
		}
		calls[i].ToolCallID = recorded[i].ToolCallID
	}
	return calls, true
}

func inspectGeminiReplay(parts []map[string]any) ([]portllm.ToolCall, bool) {
	var calls []portllm.ToolCall
	for _, part := range parts {
		if len(part) == 0 {
			return nil, false
		}
		if rawCall, exists := part["functionCall"]; exists {
			call := asMap(rawCall)
			name := strings.TrimSpace(getString(call["name"]))
			if name == "" || geminiHasPartialFunctionArguments(call) {
				return nil, false
			}
			if raw, hasArgs := call["args"]; hasArgs {
				if _, ok := raw.(map[string]any); !ok {
					return nil, false
				}
			}
			calls = append(calls, portllm.ToolCall{
				ToolCallID:    strings.TrimSpace(getString(call["id"])),
				ToolName:      name,
				ArgumentsJSON: geminiFunctionArgumentsJSON(call),
			})
		}
	}
	return calls, len(parts) > 0
}

func geminiFunctionArgumentsJSON(call map[string]any) string {
	if arguments := normalizeJSONString(call["args"]); arguments != "" {
		return arguments
	}
	return "{}"
}

func geminiHasPartialFunctionArguments(call map[string]any) bool {
	more, _ := call["willContinue"].(bool)
	return more || len(asSlice(call["partialArgs"])) > 0
}

func saveGeminiReplay(result *portllm.GenerateOutput, parts []map[string]any) {
	if _, ok := inspectGeminiReplay(parts); ok && !geminiMissingRequiredSignature(result, result.ModelVersion) {
		result.NativeReplay = encodeNativeProviderReplay(portllm.AdapterGoogleGenerateContent, parts)
	}
}

func geminiMissingRequiredSignature(result *portllm.GenerateOutput, model string) bool {
	if len(result.ToolCalls) == 0 || result.ToolCalls[0].ThoughtSignature != "" {
		return false
	}
	model = strings.TrimPrefix(strings.ToLower(strings.TrimSpace(model)), "models/")
	return strings.HasPrefix(model, "gemini-3") || strings.HasPrefix(model, "gemini-4")
}
