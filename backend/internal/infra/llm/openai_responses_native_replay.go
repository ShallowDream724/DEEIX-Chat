package llm

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func responsesReplayCompleted(response map[string]any) bool {
	status := getString(response["status"])
	return (status == "" || status == "completed") && len(asMap(response["error"])) == 0
}

func responsesReasoningRemoved(adapter string, response map[string]any) bool {
	if adapter != portllm.AdapterOpenAIResponses && adapter != portllm.AdapterOpenRouterResponses {
		return false
	}
	for _, raw := range asSlice(response["input_transformations"]) {
		item := asMap(raw)
		if getString(item["type"]) == "reasoning" && getString(item["action"]) == "removed" {
			return true
		}
	}
	return false
}

func captureResponsesNativeReplay(adapter string, items []any, calls []portllm.ToolCall) json.RawMessage {
	switch adapter {
	case portllm.AdapterOpenAIResponses, portllm.AdapterOpenRouterResponses, portllm.AdapterXAIResponses, portllm.AdapterDeepSeekResponses:
	default:
		return nil
	}
	if len(items) == 0 {
		return nil
	}
	entries := nativeReplayObjects(items)
	if _, ok := responsesReplayCalls(adapter, entries, calls); !ok {
		if adapter != portllm.AdapterOpenAIResponses || len(calls) == 0 {
			return nil
		}
		entries = responsesCompatibleToolItems(entries)
		if _, ok := responsesReplayCalls(adapter, entries, calls); !ok {
			return nil
		}
	}
	return encodeNativeProviderReplay(adapter, entries)
}

// Older Responses relays can return hosted items that are unsuitable as input.
// Keep the standard tool exchange, including only the reasoning that precedes
// a retained item. The caller still verifies every local call against the wire.
func responsesCompatibleToolItems(items []map[string]any) []map[string]any {
	var replay, reasoning []map[string]any
	for _, item := range items {
		itemType := getString(item["type"])
		if itemType == "" || !responsesReplayItemCompleted(item) {
			return nil
		}
		switch itemType {
		case "reasoning":
			if strings.TrimSpace(getString(item["id"])) != "" && isResponsesReplayItem(portllm.AdapterOpenAIResponses, item) {
				reasoning = append(reasoning, item)
				continue
			}
		case "message", "function_call":
			if !isResponsesReplayItem(portllm.AdapterOpenAIResponses, item) {
				return nil
			}
			replay = append(append(replay, reasoning...), item)
		}
		reasoning = reasoning[:0]
	}
	return replay
}

func responsesReplayItemCompleted(item map[string]any) bool {
	status := getString(item["status"])
	return status == "" || status == "completed" || (status == "failed" && isResponsesServerToolCallItem(item))
}

func isResponsesReplayItem(adapter string, item map[string]any) bool {
	itemType := getString(item["type"])
	serverTool := isResponsesServerToolCallItem(item)
	if !responsesReplayItemCompleted(item) {
		return false
	}
	switch itemType {
	case "reasoning":
		encrypted, _ := item["encrypted_content"].(string)
		if adapter == portllm.AdapterDeepSeekResponses {
			return encrypted == "" && len(asSlice(item["content"])) > 0
		}
		// OpenRouter may also return native plaintext reasoning from a provider
		// that exposes it. A summary alone cannot stand in for native reasoning.
		return strings.TrimSpace(encrypted) != "" || (adapter == portllm.AdapterOpenRouterResponses && len(asSlice(item["content"])) > 0)
	case "message":
		parts := asSlice(item["content"])
		for _, raw := range parts {
			if getString(asMap(raw)["type"]) == "refusal" {
				return false
			}
		}
		return getString(item["role"]) == "assistant" && len(parts) > 0
	case "function_call":
		_, arguments := item["arguments"].(string)
		return arguments && getString(item["call_id"]) != "" && getString(item["name"]) != ""
	case "custom_tool_call":
		if adapter == portllm.AdapterXAIResponses && isXAIResponsesNativeCustomToolCall(item) {
			return true
		}
		_, input := item["input"].(string)
		return input && getString(item["call_id"]) != "" && getString(item["name"]) != ""
	case "tool_search_call", "tool_search_output":
		return adapter != portllm.AdapterDeepSeekResponses && getString(item["execution"]) == "server"
	case "compaction":
		return (adapter == portllm.AdapterOpenAIResponses || adapter == portllm.AdapterOpenRouterResponses) && getString(item["encrypted_content"]) != ""
	}
	switch adapter {
	case portllm.AdapterDeepSeekResponses:
		return itemType == "web_search_call"
	case portllm.AdapterXAIResponses:
		if itemType == "custom_tool_call_output" {
			return getString(item["encrypted_content"]) != "" || isXAIResponsesNativeCustomToolName(getString(item["name"]))
		}
		return serverTool
	case portllm.AdapterOpenAIResponses, portllm.AdapterOpenRouterResponses:
		switch itemType {
		case "web_search_call", "file_search_call", "code_interpreter_call", "mcp_call", "mcp_list_tools",
			"image_generation_call", "shell_call", "shell_call_output":
			// DeepSeek web state has its own protocol, even on a compatible relay.
			return itemType != "web_search_call" || getString(item["kind"]) == ""
		}
	}
	return false
}

func responsesReplayCalls(adapter string, items []map[string]any, calls []portllm.ToolCall) ([]portllm.ToolCall, bool) {
	byID := make(map[string]portllm.ToolCall, len(calls))
	for _, call := range calls {
		byID[call.ToolCallID] = call
	}
	ordered := make([]portllm.ToolCall, 0, len(calls))
	for _, item := range items {
		if !isResponsesReplayItem(adapter, item) {
			return nil, false
		}
		itemType := getString(item["type"])
		if isResponsesServerToolCallItem(item) || !isResponsesClientToolCallType(itemType) {
			continue
		}
		call := parseResponseToolCall(item)
		if !sameOpenAIReplayToolCall(call, byID[call.ToolCallID]) {
			return nil, false
		}
		delete(byID, call.ToolCallID)
		ordered = append(ordered, call)
	}
	return ordered, len(ordered) == len(calls)
}

// Replay the entire assistant step only when each locally executed call has
// exactly one result in the adjacent tool message. Successful calls and
// confirmed failures both have outputs that the model can read.
func responsesNativeInput(adapter string, messages []portllm.Message, index, inputIndex int) ([]map[string]any, bool) {
	msg := messages[index]
	if normalizeRole(msg.Role) != "assistant" || len(msg.NativeReplay) == 0 {
		return nil, false
	}
	var replay nativeProviderReplay
	if decodeNativeProviderJSON(msg.NativeReplay, &replay) != nil || replay.Adapter != adapter || len(replay.Entries) == 0 {
		return nil, false
	}
	calls, ok := responsesReplayCalls(adapter, replay.Entries, msg.ToolCalls)
	if !ok {
		return nil, false
	}
	if len(calls) == 0 {
		return replay.Entries, false
	}
	if index+1 >= len(messages) {
		return nil, false
	}
	toolMsg := messages[index+1]
	if normalizeRole(toolMsg.Role) != "tool" {
		return nil, false
	}
	results, ok := orderNativeProviderResults(calls, toolMsg.ToolResults)
	if !ok {
		return nil, false
	}
	for index, result := range results {
		call := calls[index]
		id := call.ToolCallID
		outputType := call.ToolType + "_output"
		row := map[string]any{"type": outputType, "call_id": id, "output": buildToolResultContent(result)}
		if adapter == portllm.AdapterOpenRouterResponses {
			row["id"] = openRouterResponsesItemID("fc_output", inputIndex+len(replay.Entries), id)
		}
		replay.Entries = append(replay.Entries, row)
	}
	return replay.Entries, true
}

func (s *responsesStreamText) recordResponsesReplayItem(eventType string, event map[string]any) {
	index, ok := nativeReplayIndex(event["output_index"])
	if !ok || index >= maxUpstreamBodyBytes {
		return
	}
	s.replayItemCount = max(s.replayItemCount, int64(index)+1)
	if eventType == "response.output_item.done" {
		if s.completedReplayItems == nil {
			s.completedReplayItems = make(map[int64]map[string]any)
		}
		s.completedReplayItems[int64(index)] = asMap(event["item"])
	}
}

func (s *responsesStreamText) responsesReplayItems(snapshot []any) []any {
	if len(s.completedReplayItems) == 0 && s.replayItemCount <= int64(len(snapshot)) {
		return snapshot
	}
	count := max(int64(len(snapshot)), s.replayItemCount)
	if count > int64(len(snapshot))+int64(len(s.completedReplayItems)) {
		return nil // A reported index has no finished item.
	}
	items := make([]any, count)
	for index := int64(0); index < count; index++ {
		done := s.completedReplayItems[index]
		if index >= int64(len(snapshot)) {
			if len(done) == 0 {
				return nil
			}
			items[index] = done
			continue
		}
		item := asMap(snapshot[index])
		if len(done) == 0 {
			items[index] = item
			continue
		}
		if !responsesReplayItemCompleted(done) || getString(item["type"]) != getString(done["type"]) || getString(item["id"]) != getString(done["id"]) || getString(item["call_id"]) != getString(done["call_id"]) {
			return nil
		}
		items[index] = mergeCompletedResponsesItem(done, item)
	}
	return items
}

// Some terminal snapshots omit private fields returned by their corresponding
// output_item.done event, including fields nested inside server tool results.
func mergeCompletedResponsesItem(done, snapshot map[string]any) map[string]any {
	merged := cloneMap(done)
	for key, value := range snapshot {
		if isResponsesPrivateField(key) && getString(value) == "" && getString(done[key]) != "" {
			continue
		}
		merged[key] = mergeCompletedResponsesValue(done[key], value)
	}
	return merged
}

func mergeCompletedResponsesValue(done, snapshot any) any {
	switch value := snapshot.(type) {
	case map[string]any:
		if earlier := asMap(done); len(earlier) > 0 {
			return mergeCompletedResponsesItem(earlier, value)
		}
	case []any:
		return mergeCompletedResponsesArray(asSlice(done), value)
	}
	return snapshot
}

func mergeCompletedResponsesArray(done, snapshot []any) []any {
	if len(done) == 0 || len(snapshot) == 0 {
		return snapshot
	}
	// IDs can establish correspondence if the snapshot rearranged the array.
	// Arrays without IDs use their original position and matching public data.
	doneByID := make(map[string]any)
	for _, item := range done {
		id := getString(asMap(item)["id"])
		if id == "" {
			continue
		}
		if _, duplicate := doneByID[id]; duplicate {
			doneByID[id] = nil
		} else {
			doneByID[id] = item
		}
	}
	var merged []any
	for index, item := range snapshot {
		var earlier any
		if id := getString(asMap(item)["id"]); id != "" {
			earlier = doneByID[id]
			delete(doneByID, id)
		} else if len(done) == len(snapshot) {
			earlier = done[index]
		}
		before, private := responsesPublicValue(earlier)
		if !private {
			continue
		}
		after, _ := responsesPublicValue(item)
		if reflect.DeepEqual(before, after) {
			if merged == nil {
				merged = slices.Clone(snapshot)
			}
			merged[index] = mergeCompletedResponsesValue(earlier, item)
		}
	}
	if merged != nil {
		return merged
	}
	return snapshot
}
