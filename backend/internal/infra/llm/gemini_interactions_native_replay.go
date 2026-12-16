package llm

import (
	"strings"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func inspectGeminiInteractionReplay(steps []map[string]any) ([]portllm.ToolCall, bool) {
	var calls []portllm.ToolCall
	serverCalls := make(map[string]string)
	for _, step := range steps {
		typ := getString(step["type"])
		switch typ {
		case "model_output":
			if len(asSlice(step["content"])) == 0 {
				return nil, false
			}
		case "thought":
			if getString(step["signature"]) == "" {
				return nil, false
			}
		case "function_call":
			call, ok := geminiInteractionToolCallFromMap(step)
			if _, argsOK := step["arguments"].(map[string]any); !argsOK || !ok || call.ToolCallID == "" {
				return nil, false
			}
			calls = append(calls, call)
		default:
			tool, isResult := geminiInteractionReplayServerTool(typ)
			if tool == "" {
				return nil, false
			}
			if isResult {
				id := getString(step["call_id"])
				if serverCalls[id] != tool {
					return nil, false
				}
				delete(serverCalls, id)
			} else {
				id := getString(step["id"])
				if id == "" || serverCalls[id] != "" {
					return nil, false
				}
				serverCalls[id] = tool
			}
		}
	}
	return calls, len(steps) > 0 && len(serverCalls) == 0
}

func geminiInteractionReplayServerTool(typ string) (string, bool) {
	if tool, isResult := geminiInteractionServerToolName(typ); tool != "" {
		return tool, isResult
	}
	tool := strings.TrimSuffix(strings.TrimSuffix(typ, "_call"), "_result")
	switch tool {
	case "file_search", "google_maps", "mcp_server_tool", "processing", "tool_search":
		if typ == tool+"_call" || typ == tool+"_result" {
			return tool, typ == tool+"_result"
		}
	}
	return "", false
}

func saveGeminiInteractionReplay(result *portllm.GenerateOutput, status string, steps []map[string]any) {
	if status != "" && status != "completed" && status != "requires_action" {
		return
	}
	if calls, ok := inspectGeminiInteractionReplay(steps); ok && len(calls) == len(result.ToolCalls) {
		result.NativeReplay = encodeNativeProviderReplay(portllm.AdapterGeminiInteractions, steps)
	}
}

func updateGeminiInteractionReplayStream(state *nativeReplayStream, typ string, parsed map[string]any) {
	switch typ {
	case "step.start", "step.delta", "step.stop":
	default:
		return
	}
	index, ok := nativeReplayIndex(parsed["index"])
	if !ok {
		state.invalid = true
		return
	}
	if typ == "step.start" {
		state.start(index, parsed["step"])
		return
	}
	step := state.active(index)
	if step == nil {
		return
	}
	if typ == "step.stop" {
		state.invalid = !step.stop("arguments") || state.invalid
		return
	}
	delta := asMap(parsed["delta"])
	state.invalid = !applyGeminiInteractionReplayDelta(step, delta) || state.invalid
}

func applyGeminiInteractionReplayDelta(step *nativeReplayStreamEntry, delta map[string]any) bool {
	stepType, deltaType := getString(step.object["type"]), getString(delta["type"])
	switch stepType {
	case "thought":
		switch deltaType {
		case "thought_signature":
			step.object["signature"] = getString(delta["signature"])
			return true
		case "thought_summary":
			if summary := asMap(delta["content"]); len(summary) > 0 {
				step.object["summary"] = append(asSlice(step.object["summary"]), summary)
				return true
			}
		}
	case "function_call":
		if deltaType == "arguments_delta" {
			step.args.WriteString(getString(delta["arguments"]))
			return true
		}
	case "model_output":
		return appendGeminiInteractionReplayContent(step.object, delta, deltaType)
	default:
		if tool, _ := geminiInteractionReplayServerTool(stepType); tool != "" && deltaType == stepType {
			for key, value := range delta {
				step.object[key] = value
			}
			return true
		}
	}
	return false
}

func appendGeminiInteractionReplayContent(step, delta map[string]any, typ string) bool {
	content := asSlice(step["content"])
	var last map[string]any
	if len(content) > 0 {
		last = asMap(content[len(content)-1])
	}
	switch typ {
	case "text":
		if getString(last["type"]) != "text" {
			break
		}
		last = cloneMap(last)
		last["text"] = getString(last["text"]) + getString(delta["text"])
		content[len(content)-1] = last
		return true
	case "image_annotation_delta", "text_annotation_delta":
		if getString(last["type"]) != strings.TrimSuffix(typ, "_annotation_delta") {
			return false
		}
		last = cloneMap(last)
		last["annotations"] = append(asSlice(last["annotations"]), asSlice(delta["annotations"])...)
		content[len(content)-1] = last
		return true
	case "image", "audio", "video", "document":
	default:
		return false
	}
	step["content"] = append(content, delta)
	return true
}
