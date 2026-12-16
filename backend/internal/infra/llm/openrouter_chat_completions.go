package llm

import (
	"context"
	"maps"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

// openRouterChatCompletionsAdapter 实现 OpenRouter Chat Completions API。
type openRouterChatCompletionsAdapter struct {
	client *Client
}

func (a *openRouterChatCompletionsAdapter) Name() string { return portllm.AdapterOpenRouterChat }

// Generate 调用 OpenRouter Chat Completions 非流式接口。
func (a *openRouterChatCompletionsAdapter) Generate(ctx context.Context, route portllm.RouteConfig, input portllm.GenerateInput) (*portllm.GenerateOutput, error) {
	route = normalizeOpenRouterChatCompletionsRoute(route)
	return a.client.generateOpenAICompatible(ctx, route, input)
}

// GenerateStream 调用 OpenRouter Chat Completions 流式接口。
func (a *openRouterChatCompletionsAdapter) GenerateStream(ctx context.Context, route portllm.RouteConfig, input portllm.GenerateInput, onEvent func(portllm.GenerateStreamEvent) error) (*portllm.GenerateOutput, error) {
	route = normalizeOpenRouterChatCompletionsRoute(route)
	return a.client.generateChatCompletionsStreamWithAutoUsageFallback(ctx, route, input, onEvent)
}

// ListModels 按 OpenRouter OpenAI-compatible 模型列表协议查询模型。
func (a *openRouterChatCompletionsAdapter) ListModels(ctx context.Context, route portllm.RouteConfig) ([]portllm.ModelItem, error) {
	route = normalizeOpenRouterChatCompletionsRoute(route)
	return a.client.listModelsOpenAICompatible(ctx, route)
}

// normalizeOpenRouterChatCompletionsRoute 固定 OpenRouter Chat Completions 的协议和端点。
func normalizeOpenRouterChatCompletionsRoute(route portllm.RouteConfig) portllm.RouteConfig {
	route.Protocol = portllm.AdapterOpenRouterChat
	route.Endpoint = portllm.EndpointChatCompletions
	return route
}

type openRouterChatReasoningDetails []map[string]any

func (details *openRouterChatReasoningDetails) append(fragments []any) {
	if *details == nil {
		*details = make(openRouterChatReasoningDetails, 0, len(fragments))
	}
	for _, raw := range fragments {
		fragment := asMap(raw)
		if len(fragment) == 0 {
			continue
		}
		var field string
		switch getString(fragment["type"]) {
		case "reasoning.text":
			field = "text"
		case "reasoning.summary":
			field = "summary"
		}
		if field != "" && len(*details) != 0 {
			previous := (*details)[len(*details)-1]
			if canMergeOpenRouterReasoningDetail(previous, fragment) {
				for key, value := range fragment {
					if value == nil {
						continue
					}
					if key == field {
						previous[key] = getString(previous[key]) + getString(value)
					} else {
						previous[key] = value
					}
				}
				continue
			}
		}
		// Encrypted details are discrete opaque blocks. A streamed signature
		// closes its text detail, so subsequent text starts another block.
		*details = append(*details, maps.Clone(fragment))
	}
}

func canMergeOpenRouterReasoningDetail(previous, fragment map[string]any) bool {
	if getString(previous["type"]) != getString(fragment["type"]) || getString(previous["signature"]) != "" {
		return false
	}
	for _, key := range []string{"id", "index", "format"} {
		a, b := getString(previous[key]), getString(fragment[key])
		if a != "" && b != "" && a != b {
			return false
		}
	}
	return true
}
