package llm

import portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"

func inspectAnthropicReplay(blocks []map[string]any) ([]portllm.ToolCall, bool) {
	var calls []portllm.ToolCall
	serverCalls := make(map[string]struct{})
	for _, block := range blocks {
		typ := getString(block["type"])
		switch typ {
		case "text":
			if _, ok := block["text"].(string); !ok {
				return nil, false
			}
		case "thinking":
			if _, ok := block["thinking"].(string); !ok || getString(block["signature"]) == "" {
				return nil, false
			}
		case "redacted_thinking":
			if getString(block["data"]) == "" {
				return nil, false
			}
		case "tool_use", "server_tool_use", "mcp_tool_use":
			id, name := getString(block["id"]), getString(block["name"])
			if _, ok := block["input"].(map[string]any); !ok || id == "" || name == "" {
				return nil, false
			}
			if typ == "tool_use" {
				calls = append(calls, portllm.ToolCall{ToolCallID: id, ToolName: name})
			} else {
				serverCalls[id] = struct{}{}
			}
		default:
			if !isAnthropicServerToolResultBlockType(typ) {
				return nil, false
			}
			id := getString(block["tool_use_id"])
			if _, ok := serverCalls[id]; !ok {
				return nil, false
			}
			delete(serverCalls, id)
		}
	}
	return calls, len(blocks) > 0 && len(serverCalls) == 0
}

func saveAnthropicReplay(result *portllm.GenerateOutput, blocks []map[string]any) {
	switch result.TerminalReason {
	case "", "end_turn", "stop_sequence", "tool_use":
	default:
		return
	}
	if _, ok := inspectAnthropicReplay(blocks); ok {
		result.NativeReplay = encodeNativeProviderReplay(portllm.AdapterAnthropicMessages, blocks)
	}
}

func updateAnthropicReplayStream(state *nativeReplayStream, parsed map[string]any) {
	typ := getString(parsed["type"])
	switch typ {
	case "content_block_start", "content_block_delta", "content_block_stop":
	default:
		return
	}
	index, ok := nativeReplayIndex(parsed["index"])
	if !ok {
		state.invalid = true
		return
	}
	if typ == "content_block_start" {
		state.start(index, parsed["content_block"])
		return
	}
	block := state.active(index)
	if block == nil {
		return
	}
	if typ == "content_block_stop" {
		state.invalid = !block.stop("input") || state.invalid
		return
	}
	delta := asMap(parsed["delta"])
	blockType := getString(block.object["type"])
	switch getString(delta["type"]) {
	case "text_delta":
		state.invalid = state.invalid || blockType != "text"
		block.object["text"] = getString(block.object["text"]) + getString(delta["text"])
	case "thinking_delta":
		state.invalid = state.invalid || blockType != "thinking"
		block.object["thinking"] = getString(block.object["thinking"]) + getString(delta["thinking"])
	case "signature_delta":
		state.invalid = state.invalid || blockType != "thinking"
		block.object["signature"] = getString(block.object["signature"]) + getString(delta["signature"])
	case "input_json_delta":
		state.invalid = state.invalid || (blockType != "tool_use" && blockType != "server_tool_use" && blockType != "mcp_tool_use")
		block.args.WriteString(getString(delta["partial_json"]))
	case "citations_delta":
		if citation := asMap(delta["citation"]); blockType == "text" && len(citation) > 0 {
			block.object["citations"] = append(asSlice(block.object["citations"]), citation)
		} else {
			state.invalid = true
		}
	default:
		state.invalid = true
	}
}

func anthropicReasoningRemoved(transformations any) bool {
	for _, raw := range asSlice(transformations) {
		if getString(asMap(raw)["type"]) == "thinking_dropped" {
			return true
		}
	}
	return false
}
