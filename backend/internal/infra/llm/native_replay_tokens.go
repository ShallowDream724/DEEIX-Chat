package llm

import (
	"encoding/json"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/tokenestimate"
)

// Estimate the retained assistant step once, at capture. The wire envelope,
// display projection and canonical local calls can describe the same content.
func setNativeContentTokens(output *portllm.GenerateOutput, protocol string) {
	if output == nil || (len(output.NativeReplay) == 0 && output.ProviderStateJSON == "") {
		return
	}
	adapter := portllm.NormalizeAdapter(protocol)
	var estimate nativeReplayTokenEstimate
	switch {
	case adapter == portllm.AdapterOpenAIChatCompletions || adapter == portllm.AdapterOpenRouterChat:
		estimateChatReplayTokens(&estimate, output, adapter)
	case len(output.NativeReplay) > 0:
		var replay nativeProviderReplay
		if decodeNativeProviderJSON(output.NativeReplay, &replay) != nil || replay.Adapter != adapter || len(replay.Entries) == 0 {
			return
		}
		for _, entry := range replay.Entries {
			estimate.addEntry(entry)
		}
	default:
		stateProtocol := adapter
		if adapter == portllm.AdapterDeepSeekResponses {
			stateProtocol = portllm.AdapterOpenAIResponses
		}
		state := deepSeekStateBlocks(output.ProviderStateJSON, stateProtocol)
		if len(state) == 0 {
			return
		}
		for _, entry := range state {
			estimate.addEntry(entry)
		}
		estimate.addCanonicalAssistant(output)
	}
	reasoning := estimate.reasoning
	if estimate.opaqueReasoning {
		reasoning = max(reasoning, output.Usage.ReasoningTokens)
	}
	output.NativeContentTokens = estimate.content + reasoning
}

type nativeReplayTokenEstimate struct {
	content, reasoning int64
	opaqueReasoning    bool
}

func estimateChatReplayTokens(estimate *nativeReplayTokenEstimate, output *portllm.GenerateOutput, adapter string) {
	var hostedSteps []map[string]any
	if adapter == portllm.AdapterOpenAIChatCompletions {
		hostedSteps = deepSeekStateBlocks(output.ProviderStateJSON, adapter)
	}
	if len(output.NativeReplay) > 0 {
		var replay chatCompletionsReplay
		if decodeNativeProviderJSON(output.NativeReplay, &replay) != nil || replay.Protocol != adapter {
			return
		}
		var content any
		if decodeNativeProviderJSON(replay.Content, &content) == nil {
			estimate.content += nativeWireValueTokens(content)
		} else {
			estimate.content += tokenestimate.Estimate(output.Text)
		}
		for _, call := range replay.ToolCalls {
			estimate.addEntry(call)
		}
		switch {
		case replay.ReasoningContent != nil:
			estimate.reasoning += tokenestimate.Estimate(*replay.ReasoningContent)
		case len(replay.ReasoningDetails) > 0:
			var details []map[string]any
			if decodeNativeProviderJSON(replay.ReasoningDetails, &details) == nil {
				for _, detail := range details {
					estimate.addEntry(detail)
				}
			}
		case replay.Reasoning != nil:
			estimate.reasoning += tokenestimate.Estimate(*replay.Reasoning)
		}
	} else if len(hostedSteps) > 0 {
		estimate.addCanonicalAssistant(output)
	}
	// DeepSeek Chat Completions sends earlier hosted steps in a separate field.
	for _, step := range hostedSteps {
		estimate.addEntry(step)
	}
}

func (estimate *nativeReplayTokenEstimate) addCanonicalAssistant(output *portllm.GenerateOutput) {
	estimate.content += tokenestimate.Estimate(output.Text)
	for _, call := range output.ToolCalls {
		estimate.content += 8 + tokenestimate.Estimate(call.ToolCallID) +
			tokenestimate.Estimate(call.ToolName) + tokenestimate.Estimate(call.ArgumentsJSON)
	}
}

func (estimate *nativeReplayTokenEstimate) addEntry(entry map[string]any) {
	estimate.content += 4 // Block or tool item framing.
	switch getString(entry["type"]) {
	case "reasoning":
		estimate.reasoning += nativeWireValueTokens(entry["content"])
		estimate.opaqueReasoning = estimate.opaqueReasoning || getString(entry["encrypted_content"]) != ""
		return
	case "thought", "redacted_thinking", "reasoning.encrypted":
		estimate.opaqueReasoning = true
		return
	case "thinking", "reasoning.text":
		estimate.reasoning += tokenestimate.Estimate(textField(entry, "thinking", "text"))
		return
	case "message", "model_output":
		estimate.content += nativeWireValueTokens(entry["content"])
		return
	case "compaction", "reasoning.summary":
		return
	case "image_generation_call":
		// The image result is encoded media. The prompt/size/format remain text.
		estimate.content += 255 + tokenestimate.Estimate(getString(entry["prompt"]))
		return
	}
	if thought, _ := entry["thought"].(bool); thought {
		estimate.reasoning += tokenestimate.Estimate(getString(entry["text"]))
		estimate.opaqueReasoning = estimate.opaqueReasoning || getString(entry["thoughtSignature"]) != ""
		return
	}
	estimate.opaqueReasoning = estimate.opaqueReasoning || getString(entry["thoughtSignature"]) != ""
	for key, value := range entry {
		switch key {
		case "id", "call_id", "tool_use_id", "role", "type", "status":
			// The outer provider protocol already frames the item.
			continue
		}
		estimate.content += nativeWireFieldTokens(key, value)
	}
}

func textField(entry map[string]any, keys ...string) string {
	for _, key := range keys {
		if text := getString(entry[key]); text != "" {
			return text
		}
	}
	return ""
}

func nativeWireValueTokens(value any) int64 {
	switch content := value.(type) {
	case string:
		return tokenestimate.Estimate(content)
	case json.Number:
		return tokenestimate.Estimate(string(content))
	case bool:
		return 1
	case []any:
		var tokens int64
		for _, child := range content {
			tokens += nativeWireValueTokens(child)
		}
		return tokens
	case map[string]any:
		switch getString(content["type"]) {
		case "text", "output_text", "reasoning_text":
			return tokenestimate.Estimate(getString(content["text"]))
		case "image", "output_image":
			return 255
		case "audio", "video", "document":
			// These are generated media blocks. Their wire bytes are not text,
			// and their model-specific expansion lacks reliable size metadata.
			return 4
		case "redacted_thinking", "reasoning.encrypted":
			return 0
		}
		var tokens int64
		for key, child := range content {
			tokens += nativeWireFieldTokens(key, child)
		}
		return tokens
	default:
		return 0
	}
}

func nativeWireFieldTokens(key string, value any) int64 {
	if isResponsesPrivateField(key) {
		return 0
	}
	switch key {
	case "annotations", "citations":
		return 0
	case "inlineData", "inline_data":
		return 255
	case "text", "reasoning_content":
		return tokenestimate.Estimate(getString(value))
	default:
		if value == nil || value == "" {
			return 0
		}
		return 1 + tokenestimate.Estimate(key) + nativeWireValueTokens(value)
	}
}
