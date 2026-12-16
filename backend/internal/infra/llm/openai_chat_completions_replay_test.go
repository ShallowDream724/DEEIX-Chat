package llm

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/security"
)

func TestOpenRouterChatStreamsAndReplaysReasoningDetails(t *testing.T) {
	const signedTool = `"extra_content":{"google":{"thought_signature":"tool-proof"}}`
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) == 1 {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, `data: {"choices":[{"delta":{"reasoning":"visible thinking","reasoning_details":[{"type":"reasoning.text","id":null,"index":0,"text":" first","signature":null}]}}]}

data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","index":0,"text":" second "}]}}]}

data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","id":"text","index":0,"signature":"text-proof"},{"type":"reasoning.encrypted","index":1,"id":"redacted","data":"short-cipher","format_version":9007199254740993}],"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"weather","arguments":"{\"city\":"},`+signedTool+`}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"Boston\"} "}}]},"finish_reason":"tool_calls"}]}

data: [DONE]

`)
			return
		}
		var request struct{ Messages []map[string]json.RawMessage }
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if len(request.Messages) != 3 {
			t.Errorf("got %d messages, want user, assistant and tool", len(request.Messages))
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		assistant := request.Messages[1]
		const want = `[{"id":"text","index":0,"signature":"text-proof","text":" first second ","type":"reasoning.text"},{"data":"short-cipher","format_version":9007199254740993,"id":"redacted","index":1,"type":"reasoning.encrypted"}]`
		if string(assistant["reasoning_details"]) != want || len(assistant["reasoning"]) > 0 {
			t.Errorf("unexpected replayed reasoning: %s", assistant["reasoning_details"])
		}
		if calls := string(assistant["tool_calls"]); !strings.Contains(calls, signedTool) || !strings.Contains(calls, `"arguments":"{\"city\":\"Boston\"} "`) || strings.Contains(calls, `"index"`) {
			t.Errorf("tool replay diverged from the response: %s", calls)
		}
		if toolID := string(request.Messages[2]["tool_call_id"]); toolID != `"call_1"` {
			t.Errorf("tool result matches %s", toolID)
		}
		fmt.Fprint(w, `{"choices":[{"message":{"content":"Done","reasoning_details":[{"type":"reasoning.encrypted","data":"next-cipher"}]},"finish_reason":"stop"}]}`)
	}))
	defer server.Close()
	client := NewClient(security.NewStrictOutboundPolicy(true))
	route := portllm.RouteConfig{Protocol: portllm.AdapterOpenRouterChat, BaseURL: server.URL, UpstreamModel: "anthropic/claude"}
	input := portllm.GenerateInput{Messages: []portllm.Message{{Role: "user", Content: "Forecast for Boston?"}}}
	var reasoning string
	first, err := client.GenerateStream(context.Background(), route, input, func(event portllm.GenerateStreamEvent) error {
		if event.Reasoning != nil {
			reasoning += event.Reasoning.Text
		}
		return nil
	})
	if err != nil || len(first.NativeReplay) == 0 || reasoning != "visible thinking" {
		t.Fatalf("expected complete native replay and display reasoning, got reason %q and error %v", reasoning, err)
	}
	input.Messages = append(input.Messages, portllm.Message{
		Role: "assistant", NativeReplay: first.NativeReplay, ToolCalls: first.ToolCalls,
	}, portllm.Message{
		Role: "tool", ToolResults: []portllm.ToolResult{{ToolCallID: "call_1", ToolName: "weather", OutputJSON: `{"forecast":"clear"}`}},
	})
	answer, err := client.Generate(context.Background(), route, input)
	if err != nil || answer.Text != "Done" {
		t.Fatalf("follow-up completion failed: %v", err)
	}
	public, err := json.Marshal(answer)
	if err != nil || strings.Contains(string(public), "next-cipher") || strings.Contains(answer.Debug.Request.Body, "tool-proof") || strings.Contains(answer.Debug.Request.Body, "text-proof") || strings.Contains(answer.Debug.Request.Body, "short-cipher") {
		t.Fatal("provider-private replay appeared in public output or the request debug snapshot")
	}
	if !strings.Contains(string(answer.NativeReplay), "next-cipher") {
		t.Fatal("non-streaming reasoning block was not captured")
	}
	compat := mustBuildRequestBody(t, portllm.AdapterOpenAIChatCompletions, "deepseek-v4-pro", portllm.EndpointChatCompletions, input, false)
	compatWire, _ := json.Marshal(compat)
	if strings.Contains(string(compatWire), "text-proof") || strings.Contains(string(compatWire), "tool-proof") || strings.Contains(string(compatWire), "short-cipher") {
		t.Fatal("OpenRouter replay leaked into another protocol")
	}
}

func TestDeepSeekChatWebReplayKeepsStepReasoningAndSignaturePrivate(t *testing.T) {
	const adapter = portllm.AdapterOpenAIChatCompletions
	const endpoint = portllm.EndpointChatCompletions
	const stream = `data: {"choices":[{"delta":{"reasoning_content":"open the link"}}]}

data: {"choices":[{"server_tool_event":{"type":"step_reasoning_done","step":0}}]}

data: {"choices":[{"delta":{"reasoning_content":" final thought "}}]}

data: {"choices":[{"delta":{"content":"The page is public."}}]}

data: {"choices":[{"finish_reason":"stop","delta":{"server_tool_calls":[{"index":0,"reasoning_content":"open the link","calls":[{"type":"deepseek_read_url","id":"link","status":"completed","signature":"signed-page"}]}]}}]}

data: [DONE]

`
	result := &portllm.GenerateOutput{}
	if err := consumeOpenAIGenerateStream(endpoint, adapter, strings.NewReader(stream), result, nil, false); err != nil {
		t.Fatal(err)
	}
	if len(result.ServerToolCalls) != 1 || strings.Contains(result.ServerToolCalls[0].OutputJSON, "signed-page") {
		t.Fatal("Web Tools signature reached the display result")
	}
	request := mustBuildRequestBody(t, adapter, "deepseek-flash", endpoint, portllm.GenerateInput{
		Messages: []portllm.Message{{Role: "assistant", Content: result.Text, NativeReplay: result.NativeReplay, ProviderStateJSON: result.ProviderStateJSON}},
	}, false)
	msg := request["messages"].([]map[string]any)[0]
	if msg["reasoning_content"] != " final thought " {
		t.Fatal("DeepSeek assistant reasoning contains earlier Web Tools steps")
	}
	blocks := msg["server_tool_calls"].([]map[string]any)
	call := asMap(asSlice(blocks[0]["calls"])[0])
	if blocks[0]["reasoning_content"] != "open the link" || call["signature"] != "signed-page" {
		t.Fatal("DeepSeek replay lost the original Web Tools step")
	}
}

func TestDeepSeekChatReplaysExactReasoningOnToolAndOrdinaryTurns(t *testing.T) {
	const adapter = portllm.AdapterOpenAIChatCompletions
	const endpoint = portllm.EndpointChatCompletions
	plain, err := parseOpenAIGenerateOutput(endpoint, adapter, []byte(`{"choices":[{"finish_reason":"stop","message":{"content":"Earlier answer","reasoning_content":"  earlier\n\n"}}]}`), false)
	if err != nil {
		t.Fatal(err)
	}
	const stream = `data: {"choices":[{"delta":{"reasoning_content":"  first "}}]}

data: {"choices":[{"delta":{"reasoning_content":"\n second \n","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"weather","arguments":"{}"}}]}}]}

data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

`
	tool := &portllm.GenerateOutput{}
	if err := consumeOpenAIGenerateStream(endpoint, adapter, strings.NewReader(stream), tool, nil, false); err != nil {
		t.Fatal(err)
	}
	input := portllm.GenerateInput{Messages: []portllm.Message{
		{Role: "assistant", Content: plain.Text, ReasoningContent: "display summary", NativeReplay: plain.NativeReplay},
		{Role: "user", Content: "Check another city"},
		{Role: "assistant", ToolCalls: tool.ToolCalls, ReasoningContent: "display summary", NativeReplay: tool.NativeReplay},
		{Role: "tool", ToolResults: []portllm.ToolResult{{ToolCallID: "call_1", ToolName: "weather", OutputJSON: `{"forecast":"clear"}`}}},
	}}
	request := mustBuildRequestBody(t, adapter, "deepseek-v4-pro", endpoint, input, false)
	messages := request["messages"].([]map[string]any)
	if messages[0]["reasoning_content"] != "  earlier\n\n" || messages[2]["reasoning_content"] != "  first \n second \n" {
		t.Fatal("request changed the exact reasoning from a completed step")
	}
	input.Messages[2].ToolCalls = []portllm.ToolCall{{ToolCallID: "call_1", ToolType: "function", ToolName: "weather", ArgumentsJSON: `{"city":"different"}`}}
	request = mustBuildRequestBody(t, adapter, "deepseek-v4-pro", endpoint, input, false)
	if request["messages"].([]map[string]any)[2]["reasoning_content"] != nil {
		t.Fatal("native reasoning was attached to a different tool call")
	}
	input.Messages[2].ToolCalls = tool.ToolCalls
	input.Messages[3].ToolResults[0].OutputJSON = ""
	request = mustBuildRequestBody(t, adapter, "deepseek-v4-pro", endpoint, input, false)
	if messages := request["messages"].([]map[string]any); len(messages) != 2 {
		t.Fatalf("unfinished tool step was sent back: %#v", messages)
	}
}

func TestChatReplayIgnoresIncompleteAndPlainSteps(t *testing.T) {
	for _, tt := range []struct {
		name string
		sse  string
	}{
		{"connection closed without terminal", "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"partial\"}}]}\n\n"},
		{"length finish", "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"partial\"},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n"},
		{"ordinary answer", "data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			result := &portllm.GenerateOutput{}
			if err := consumeOpenAIGenerateStream(portllm.EndpointChatCompletions, portllm.AdapterOpenAIChatCompletions, strings.NewReader(tt.sse), result, nil, false); err != nil {
				t.Fatal(err)
			}
			if len(result.NativeReplay) != 0 {
				t.Fatal("unexpected native replay")
			}
		})
	}
}
