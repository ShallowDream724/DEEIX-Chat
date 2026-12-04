package llm

import (
	"slices"
	"strings"
	"testing"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestAnthropicResponseOrdersNativeToolPreambles(t *testing.T) {
	response := []byte(`{
		"id":"msg_1",
		"content":[
			{"type":"thinking","thinking":"First thought.","signature":"first-signature"},
			{"type":"text","text":"I'll check the source."},
			{"type":"server_tool_use","id":"srv_1","name":"web_search","input":{"query":"source"}},
			{"type":"thinking","thinking":"Second thought.","signature":"second-signature"},
			{"type":"text","text":"I'll verify a detail."},
			{"type":"web_search_tool_result","tool_use_id":"srv_1","content":[]},
			{"type":"server_tool_use","id":"srv_2","name":"web_search","input":{"query":"detail"}},
			{"type":"web_search_tool_result","tool_use_id":"srv_2","content":[]},
			{"type":"server_tool_use","id":"srv_3","name":"web_search","input":{"query":"follow-up"}},
			{"type":"web_search_tool_result","tool_use_id":"srv_3","content":[]},
			{"type":"thinking","thinking":"Last thought.","signature":"last-signature"},
			{"type":"text","text":"Here is the answer.","citations":[{"type":"web_search_result_location","url":"https://example.com/source"}]}
		],
		"usage":{"input_tokens":10,"output_tokens":20,"server_tool_use":{"web_search_requests":3}}
	}`)
	result, err := parseAnthropicResponse(response, anthropicToolClassifier{})
	if err != nil {
		t.Fatalf("parse Anthropic response: %v", err)
	}
	if result.Text != "Here is the answer." {
		t.Fatalf("answer = %q", result.Text)
	}
	wantOrder := []portllm.ProcessItemReference{
		{ReasoningItemID: "0"}, {AssistantText: "I'll check the source."}, {ToolCallID: "srv_1"},
		{ReasoningItemID: "3"}, {AssistantText: "I'll verify a detail."}, {ToolCallID: "srv_2"},
		{ToolCallID: "srv_3"}, {ReasoningItemID: "10"},
	}
	if !slices.Equal(result.ProcessOrder, wantOrder) {
		t.Fatalf("process order = %#v, want %#v", result.ProcessOrder, wantOrder)
	}
	reasoning := result.Reasoning
	if reasoning == nil || reasoning.Text != "First thought.Second thought.Last thought." || reasoning.Signature != "last-signature" ||
		len(reasoning.Segments) != 3 || reasoning.Segments[1].Text != "Second thought." || reasoning.Segments[1].Signature != "second-signature" {
		t.Fatalf("unexpected reasoning output: %#v", reasoning)
	}
	if len(result.ServerToolCalls) != 3 || result.ServerToolCalls[0].OutputJSON == "" || len(result.ToolCalls) != 0 {
		t.Fatalf("server and local tool calls = %#v, %#v", result.ServerToolCalls, result.ToolCalls)
	}
	if result.Usage.OutputTokens != 20 || result.ServerSideToolUsage["web_search"] != 3 || !slices.Equal(result.Citations, []string{"https://example.com/source"}) {
		t.Fatalf("usage and citations = %#v, %#v, %#v", result.Usage, result.ServerSideToolUsage, result.Citations)
	}
}

func TestAnthropicStreamFoldsNativeToolPreambleOnlyAtStart(t *testing.T) {
	// The prior result arrives after text that belongs to the next invocation.
	stream := strings.Join([]string{
		`data: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}`,
		`data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"I'll check "}}`,
		`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"the source."}}`,
		`data: {"type":"content_block_start","index":1,"content_block":{"type":"server_tool_use","id":"srv_1","name":"web_search","input":{}}}`,
		`data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"query\":\"source\"}"}}`,
		`data: {"type":"content_block_stop","index":1}`,
		`data: {"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"I'll verify a detail."}}`,
		`data: {"type":"content_block_start","index":3,"content_block":{"type":"web_search_tool_result","tool_use_id":"srv_1","content":[]}}`,
		`data: {"type":"content_block_start","index":4,"content_block":{"type":"server_tool_use","id":"srv_2","name":"web_search","input":{"query":"detail"}}}`,
		`data: {"type":"content_block_start","index":5,"content_block":{"type":"web_search_tool_result","tool_use_id":"srv_2","content":[]}}`,
		`data: {"type":"content_block_start","index":6,"content_block":{"type":"server_tool_use","id":"srv_3","name":"web_search","input":{"query":"follow-up"}}}`,
		`data: {"type":"content_block_delta","index":7,"delta":{"type":"text_delta","text":"Here is the answer."}}`,
		`data: {"type":"content_block_start","index":8,"content_block":{"type":"web_search_tool_result","tool_use_id":"srv_3","content":[]}}`,
		`data: {"type":"message_stop"}`,
	}, "\n\n")

	type toolEvent struct {
		id       string
		status   string
		preamble string
	}
	var toolEvents []toolEvent
	var deltas []string
	result := &portllm.GenerateOutput{}
	err := consumeAnthropicStream(strings.NewReader(stream), result, func(event portllm.GenerateStreamEvent) error {
		if call := event.ServerToolCall; call != nil {
			toolEvents = append(toolEvents, toolEvent{id: call.ToolCallID, status: call.Status, preamble: event.ToolPreamble})
		}
		if event.Delta != "" {
			deltas = append(deltas, event.Delta)
		}
		return nil
	}, anthropicToolClassifier{})
	if err != nil {
		t.Fatalf("consume Anthropic stream: %v", err)
	}
	wantEvents := []toolEvent{
		{id: "srv_1", status: "in_progress", preamble: "I'll check the source."},
		{id: "srv_1", status: "in_progress"},
		{id: "srv_1", status: "completed"},
		{id: "srv_2", status: "in_progress", preamble: "I'll verify a detail."},
		{id: "srv_2", status: "completed"},
		{id: "srv_3", status: "in_progress"},
		{id: "srv_3", status: "completed"},
	}
	if !slices.Equal(toolEvents, wantEvents) {
		t.Fatalf("tool events = %#v, want %#v", toolEvents, wantEvents)
	}
	if !slices.Equal(deltas, []string{"I'll check ", "the source.", "I'll verify a detail.", "Here is the answer."}) {
		t.Fatalf("text deltas = %#v", deltas)
	}
	wantOrder := []portllm.ProcessItemReference{
		{AssistantText: "I'll check the source."}, {ToolCallID: "srv_1"},
		{AssistantText: "I'll verify a detail."}, {ToolCallID: "srv_2"}, {ToolCallID: "srv_3"},
	}
	if !slices.Equal(result.ProcessOrder, wantOrder) {
		t.Fatalf("process order = %#v, want %#v", result.ProcessOrder, wantOrder)
	}
	if result.Text != "Here is the answer." {
		t.Fatalf("answer = %q", result.Text)
	}
}
