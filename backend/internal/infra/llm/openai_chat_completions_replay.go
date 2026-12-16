package llm

import (
	"encoding/json"
	"slices"
	"strings"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

const maxChatCompletionsReplayBytes = 8 * 1024 * 1024

type chatCompletionsReplay struct {
	Protocol         string           `json:"protocol"`
	Content          json.RawMessage  `json:"content,omitempty"`
	ReasoningContent *string          `json:"reasoning_content,omitempty"`
	Reasoning        *string          `json:"reasoning,omitempty"`
	ReasoningDetails json.RawMessage  `json:"reasoning_details,omitempty"`
	ToolCalls        []map[string]any `json:"tool_calls,omitempty"`
}

func applyChatCompletionsReplay(payload map[string]any, adapter string, msg portllm.Message) bool {
	if len(msg.NativeReplay) == 0 || len(msg.NativeReplay) > maxChatCompletionsReplayBytes {
		return false
	}
	var replay chatCompletionsReplay
	if decodeNativeProviderJSON(msg.NativeReplay, &replay) != nil || replay.Protocol != portllm.NormalizeAdapter(adapter) {
		return false
	}
	rawCalls := make([]any, len(replay.ToolCalls))
	for i := range replay.ToolCalls {
		rawCalls[i] = replay.ToolCalls[i]
	}
	if !slices.EqualFunc(parseChatToolCalls(rawCalls), msg.ToolCalls, sameOpenAIReplayToolCall) {
		return false
	}
	if len(replay.Content) > 0 {
		var content any
		if len(msg.Parts) > 0 || decodeNativeProviderJSON(replay.Content, &content) != nil || strings.TrimSpace(extractChatVisibleContentText(content)) != strings.TrimSpace(msg.Content) {
			return false
		}
		if msg.CacheControl == nil {
			payload["content"] = replay.Content
		}
	}
	if len(replay.ToolCalls) > 0 {
		payload["tool_calls"] = replay.ToolCalls
	}
	switch replay.Protocol {
	case portllm.AdapterOpenAIChatCompletions:
		if replay.ReasoningContent != nil {
			payload["reasoning_content"] = *replay.ReasoningContent
		}
	case portllm.AdapterOpenRouterChat:
		if len(replay.ReasoningDetails) > 0 {
			payload["reasoning_details"] = replay.ReasoningDetails
		} else if replay.Reasoning != nil {
			payload["reasoning"] = *replay.Reasoning
		}
	}
	return true
}

func (r chatCompletionsReplay) store(result *portllm.GenerateOutput) {
	if result.ResponseRefused || (r.ReasoningContent == nil && r.Reasoning == nil && len(r.ReasoningDetails) == 0 && len(r.ToolCalls) == 0 && result.ProviderStateJSON == "") {
		return
	}
	for _, call := range result.ToolCalls {
		if call.ToolCallID == "" || call.ToolName == "" || (call.ToolType == "function" && !json.Valid([]byte(call.ArgumentsJSON))) {
			return
		}
	}
	raw, err := json.Marshal(r)
	if err == nil && len(raw) <= maxChatCompletionsReplayBytes {
		result.NativeReplay = raw
	}
}

func captureChatCompletionsReplay(adapter string, choice, message map[string]any, result *portllm.GenerateOutput) {
	if len(message) == 0 || getString(message["refusal"]) != "" || !chatReplayComplete(getString(choice["finish_reason"]), true) {
		return
	}
	replay := chatCompletionsReplay{Protocol: portllm.NormalizeAdapter(adapter)}
	switch replay.Protocol {
	case portllm.AdapterOpenAIChatCompletions:
		if reasoning, ok := message["reasoning_content"].(string); ok {
			replay.ReasoningContent = &reasoning
		}
	case portllm.AdapterOpenRouterChat:
		if details := asSlice(message["reasoning_details"]); len(details) > 0 {
			replay.ReasoningDetails, _ = json.Marshal(details)
		} else if reasoning, ok := chatReplayReasoning(replay.Protocol, message); ok {
			replay.Reasoning = &reasoning
		}
	default:
		return
	}
	for _, raw := range asSlice(message["tool_calls"]) {
		replay.ToolCalls = append(replay.ToolCalls, asMap(raw))
	}
	if len(replay.ToolCalls) == 0 && len(result.ToolCalls) > 0 {
		replay.ToolCalls = buildChatCompletionsToolCalls(result.ToolCalls)
	}
	content, exists := message["content"]
	if !exists || extractChatVisibleContentText(content) != result.Text {
		content = result.Text
	}
	replay.Content, _ = json.Marshal(content)
	replay.store(result)
}

// Accept the compatibility terminator when a gateway omits finish_reason.
// A provider-reported truncation or refusal bars replay even with [DONE].
func chatReplayComplete(reason string, done bool) bool {
	switch reason {
	case "stop", "tool_calls", "function_call":
		return true
	case "":
		return done
	default:
		return false
	}
}

type chatCompletionsStreamReplay struct {
	protocol         string
	reasoning        strings.Builder
	hasReasoning     bool
	nullContent      bool
	reasoningDetails openRouterChatReasoningDetails
	toolCalls        map[int]map[string]any
	bytes            int
}

func chatReplayReasoning(adapter string, message map[string]any) (string, bool) {
	if adapter == portllm.AdapterOpenRouterChat {
		if reasoning, ok := message["reasoning"].(string); ok {
			return reasoning, true
		}
	}
	reasoning, ok := message["reasoning_content"].(string)
	return reasoning, ok
}

func (r *chatCompletionsStreamReplay) append(parsed map[string]any, size int) {
	if r.bytes > maxChatCompletionsReplayBytes {
		return
	}
	r.bytes += size
	if r.bytes > maxChatCompletionsReplayBytes {
		r.reasoning.Reset()
		r.reasoningDetails = nil
		r.toolCalls = nil
		return
	}
	choice := firstMapItem(asSlice(parsed["choices"]))
	delta := asMap(choice["delta"])
	if content, ok := delta["content"]; ok && content == nil {
		r.nullContent = true
	}
	if text, ok := chatReplayReasoning(r.protocol, delta); ok {
		r.hasReasoning = true
		r.reasoning.WriteString(text)
	}
	if r.protocol == portllm.AdapterOpenRouterChat {
		if details := asSlice(delta["reasoning_details"]); len(details) > 0 {
			r.reasoningDetails.append(details)
		}
	} else if getString(asMap(choice["server_tool_event"])["type"]) == "step_reasoning_done" {
		// The terminal server_tool_calls preserve the reasoning of prior web tool
		// steps. The assistant reasoning_content contains only the last step.
		r.reasoning.Reset()
	}
	for fallback, raw := range asSlice(delta["tool_calls"]) {
		fragment := asMap(raw)
		index := streamToolCallIndex(fragment["index"], fallback)
		if r.toolCalls == nil {
			r.toolCalls = make(map[int]map[string]any)
		}
		if r.toolCalls[index] == nil {
			r.toolCalls[index] = make(map[string]any)
		}
		mergeChatReplayToolCall(r.toolCalls[index], fragment)
	}
}

func mergeChatReplayToolCall(call, fragment map[string]any) {
	for key, value := range fragment {
		if key == "index" || value == nil {
			continue
		}
		if (key == "id" || key == "type") && getString(value) == "" {
			continue
		}
		if key != "function" && key != "custom" {
			call[key] = value
			continue
		}
		fields := asMap(call[key])
		if fields == nil {
			fields = make(map[string]any)
		}
		for field, fieldValue := range asMap(value) {
			if fieldValue == nil || (field == "name" && getString(fieldValue) == "") {
				continue
			}
			if field == "arguments" || field == "input" {
				fields[field] = getString(fields[field]) + getString(fieldValue)
			} else {
				fields[field] = fieldValue
			}
		}
		call[key] = fields
	}
}

func (r *chatCompletionsStreamReplay) finish(result *portllm.GenerateOutput, done bool) {
	if r.bytes > maxChatCompletionsReplayBytes || !chatReplayComplete(result.TerminalReason, done) {
		return
	}
	replay := chatCompletionsReplay{Protocol: r.protocol}
	if r.reasoningDetails != nil {
		replay.ReasoningDetails, _ = json.Marshal(r.reasoningDetails)
	} else if r.hasReasoning {
		reasoning := r.reasoning.String()
		if r.protocol == portllm.AdapterOpenRouterChat {
			replay.Reasoning = &reasoning
		} else {
			replay.ReasoningContent = &reasoning
		}
	}
	if len(r.toolCalls) > 0 {
		for i := range result.ToolCalls {
			replay.ToolCalls = append(replay.ToolCalls, r.toolCalls[i])
		}
	} else if len(result.ToolCalls) > 0 {
		replay.ToolCalls = buildChatCompletionsToolCalls(result.ToolCalls)
	}
	if r.nullContent && result.Text == "" {
		replay.Content = json.RawMessage("null")
	} else {
		replay.Content, _ = json.Marshal(result.Text)
	}
	replay.store(result)
}
