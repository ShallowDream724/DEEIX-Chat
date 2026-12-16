package llm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestNativeSignedContentRoundTrip(t *testing.T) {
	const anthropicBlocks = `[
		{"type":"thinking","thinking":" plan ","signature":"claude-signature"},
		{"type":"redacted_thinking","data":"claude-redacted"},
		{"type":"text","text":"Let me check. "},
		{"type":"tool_use","id":"toolu_A","name":"lookup","input":{"id":9007199254740993}},
		{"type":"tool_use","id":"toolu_B","name":"lookup","input":{"id":2}}
	]`
	const geminiParts = `[
		{"text":" plan ","thought":true,"thoughtSignature":"gemini-plan-signature"},
		{"text":"Let me check. "},
		{"functionCall":{"name":"lookup","args":{"id":9007199254740993}},"thoughtSignature":"gemini-call-signature"},
		{"functionCall":{"name":"lookup","id":"gemini_B","args":{"id":2}}}
	]`
	const interactionSteps = `[
		{"type":"thought","signature":"interaction-signature","summary":[{"type":"text","text":" plan "}]},
		{"type":"google_search_call","id":"search_1","signature":"search-signature","arguments":{"query":"weather"}},
		{"type":"google_search_result","call_id":"search_1","signature":"result-signature","result":[]},
		{"type":"model_output","content":[{"type":"text","text":"Let me check. "}]},
		{"type":"function_call","id":"gci_A","name":"lookup","arguments":{"id":9007199254740993}},
		{"type":"function_call","id":"gci_B","name":"lookup","arguments":{"id":2}}
	]`
	tests := []struct {
		adapter, model                 string
		initial, stream, answer, steps string
	}{
		{
			adapter: portllm.AdapterAnthropicMessages, model: "claude-sonnet-4-6",
			steps:   anthropicBlocks,
			initial: `{"id":"msg_first","stop_reason":"tool_use","content":` + anthropicBlocks + `}`,
			stream: nativeSignedContentSSE(
				`{"type":"message_start","message":{"id":"msg_first","content":[]}}`,
				`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":" plan "}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"claude-signature"}}`,
				`{"type":"content_block_stop","index":0}`,
				`{"type":"content_block_start","index":1,"content_block":{"type":"redacted_thinking","data":"claude-redacted"}}`,
				`{"type":"content_block_stop","index":1}`,
				`{"type":"content_block_start","index":2,"content_block":{"type":"text","text":""}}`,
				`{"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"Let me check. "}}`,
				`{"type":"content_block_stop","index":2}`,
				`{"type":"content_block_start","index":3,"content_block":{"type":"tool_use","id":"toolu_A","name":"lookup","input":{}}}`,
				`{"type":"content_block_start","index":4,"content_block":{"type":"tool_use","id":"toolu_B","name":"lookup","input":{}}}`,
				`{"type":"content_block_delta","index":3,"delta":{"type":"input_json_delta","partial_json":"{\"id\":900719925"}}`,
				`{"type":"content_block_delta","index":4,"delta":{"type":"input_json_delta","partial_json":"{\"id\":2}"}}`,
				`{"type":"content_block_stop","index":4}`,
				`{"type":"content_block_delta","index":3,"delta":{"type":"input_json_delta","partial_json":"4740993}"}}`,
				`{"type":"content_block_stop","index":3}`,
				`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"input_transformations":[{"type":"thinking_dropped","reason":"prefix_binding_mismatch"}]}`,
				`{"type":"message_stop"}`,
			),
			answer: `{"id":"msg_2","stop_reason":"end_turn","content":[{"type":"text","text":"Done."}],"input_transformations":[{"type":"thinking_dropped","reason":"organization_binding_mismatch"}]}`,
		},
		{
			adapter: portllm.AdapterGoogleGenerateContent, model: "gemini-3.5-flash",
			steps:   geminiParts,
			initial: `{"responseId":"gemini_first","candidates":[{"finishReason":"STOP","content":{"role":"model","parts":` + geminiParts + `}}]}`,
			stream: nativeSignedContentSSE(
				`{"responseId":"gemini_first","candidates":[{"content":{"role":"model","parts":[{"text":" plan ","thought":true,"thoughtSignature":"gemini-plan-signature"}]}}]}`,
				`{"candidates":[{"content":{"parts":[{"text":"Let me check. "}]}}]}`,
				`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"lookup","args":{"id":9007199254740993}},"thoughtSignature":"gemini-call-signature"}]}}]}`,
				`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"functionCall":{"name":"lookup","id":"gemini_B","args":{"id":2}}}]}}],"usageMetadata":{"promptTokenCount":12}}`,
			),
			answer: `{"responseId":"gemini_2","candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"Done."},{"text":"","thoughtSignature":"gemini-answer-signature"}]}}]}`,
		},
		{
			adapter: portllm.AdapterGeminiInteractions, model: "gemini-4-hydrogen",
			steps:   interactionSteps,
			initial: `{"id":"gci_first","status":"requires_action","steps":` + interactionSteps + `}`,
			stream: nativeSignedContentSSE(
				`{"event_type":"interaction.created","interaction":{"id":"gci_first","status":"in_progress"}}`,
				`{"event_type":"step.start","index":0,"step":{"type":"thought","signature":""}}`,
				`{"event_type":"step.delta","index":0,"delta":{"type":"thought_summary","content":{"type":"text","text":" plan "}}}`,
				`{"event_type":"step.delta","index":0,"delta":{"type":"thought_signature","signature":"interaction-signature"}}`,
				`{"event_type":"step.stop","index":0}`,
				`{"event_type":"step.start","index":1,"step":{"type":"google_search_call","id":"search_1","arguments":{}}}`,
				`{"event_type":"step.delta","index":1,"delta":{"type":"google_search_call","signature":"search-signature","arguments":{"query":"weather"}}}`,
				`{"event_type":"step.stop","index":1}`,
				`{"event_type":"step.start","index":2,"step":{"type":"google_search_result","call_id":"search_1"}}`,
				`{"event_type":"step.delta","index":2,"delta":{"type":"google_search_result","signature":"result-signature","result":[]}}`,
				`{"event_type":"step.stop","index":2}`,
				`{"event_type":"step.start","index":3,"step":{"type":"model_output"}}`,
				`{"event_type":"step.delta","index":3,"delta":{"type":"text","text":"Let me "}}`,
				`{"event_type":"step.delta","index":3,"delta":{"type":"text","text":"check. "}}`,
				`{"event_type":"step.stop","index":3}`,
				`{"event_type":"step.start","index":4,"step":{"type":"function_call","id":"gci_A","name":"lookup","arguments":{}}}`,
				`{"event_type":"step.start","index":5,"step":{"type":"function_call","id":"gci_B","name":"lookup","arguments":{"id":2}}}`,
				`{"event_type":"step.delta","index":4,"delta":{"type":"arguments_delta","arguments":"{\"id\":900719925"}}`,
				`{"event_type":"step.stop","index":5}`,
				`{"event_type":"step.delta","index":4,"delta":{"type":"arguments_delta","arguments":"4740993}"}}`,
				`{"event_type":"step.stop","index":4}`,
				`{"event_type":"interaction.completed","interaction":{"id":"gci_first","status":"requires_action"}}`,
			),
			answer: `{"id":"gci_2","status":"completed","steps":[{"type":"model_output","content":[{"type":"text","text":"Done."}]}]}`,
		},
	}
	for _, tc := range tests {
		for _, stream := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/stream=%t", tc.adapter, stream), func(t *testing.T) {
				firstBody := tc.initial
				if stream {
					firstBody = tc.stream
				}
				mock := mockSignedContentProvider(t, firstBody, tc.answer, tc.answer, tc.answer, tc.answer)
				route := portllm.RouteConfig{Protocol: tc.adapter, BaseURL: mock.url, UpstreamModel: tc.model, APIKey: "test-key"}
				input := portllm.GenerateInput{
					Messages: []portllm.Message{{Role: "user", Content: "Look up both records."}},
					Tools:    []portllm.ToolDefinition{{Name: "lookup", InputSchema: json.RawMessage(`{"type":"object"}`)}},
				}
				ctx, client := context.Background(), newTestClient()
				var first *portllm.GenerateOutput
				var err error
				if stream {
					first, err = client.GenerateStream(ctx, route, input, nil)
				} else {
					first, err = client.Generate(ctx, route, input)
				}
				if err != nil || first == nil || len(first.NativeReplay) == 0 || len(first.ToolCalls) != 2 {
					t.Fatalf("first request failed to capture two complete calls: %v, %#v", err, first)
				}
				if first.ToolCalls[0].ToolCallID == "" || first.ToolCalls[0].ToolCallID == first.ToolCalls[1].ToolCallID ||
					first.ToolCalls[0].ArgumentsJSON != `{"id":9007199254740993}` {
					t.Fatalf("first request lost call identity or arguments: %#v", first.ToolCalls)
				}
				if first.ReasoningRemoved != (stream && tc.adapter == portllm.AdapterAnthropicMessages) {
					t.Fatalf("unexpected streamed reasoning removal flag: %v", first.ReasoningRemoved)
				}
				input.Messages = append(input.Messages,
					portllm.Message{Role: "assistant", Content: first.Text, ToolCalls: first.ToolCalls, NativeReplay: first.NativeReplay},
					portllm.Message{Role: "tool", ToolResults: []portllm.ToolResult{
						{ToolName: "lookup", ToolCallID: first.ToolCalls[1].ToolCallID, Error: "right failed"},
						{ToolName: "lookup", ToolCallID: first.ToolCalls[0].ToolCallID, OutputJSON: `{"side":"left","id":9007199254740993}`},
					}},
				)
				second, err := client.Generate(ctx, route, input)
				if err != nil || second.Text != "Done." || !second.ResponseCompleted || len(second.NativeReplay) == 0 {
					t.Fatalf("follow-up did not return an ordinary answer: %v, %#v", err, second)
				}
				if second.ReasoningRemoved != (tc.adapter == portllm.AdapterAnthropicMessages) {
					t.Fatalf("unexpected reasoning removal flag: %v", second.ReasoningRemoved)
				}
				<-mock.requests // Initial user request.
				assertNativeSignedContentRequest(t, tc.adapter, <-mock.requests, tc.steps)

				// A replayed ordinary answer keeps its content and takes no tool results.
				input.Messages = append(input.Messages,
					portllm.Message{Role: "assistant", Content: second.Text, NativeReplay: second.NativeReplay},
					portllm.Message{Role: "user", Content: "Thanks."},
				)
				if _, err := client.Generate(ctx, route, input); err != nil {
					t.Fatal(err)
				}
				ordinaryWire := <-mock.requests
				if !strings.Contains(ordinaryWire, `"text":"Done."`) || !strings.Contains(ordinaryWire, `"Thanks."`) ||
					(tc.adapter == portllm.AdapterGoogleGenerateContent && !strings.Contains(ordinaryWire, "gemini-answer-signature")) {
					t.Fatalf("ordinary answer or next user turn missing: %s", ordinaryWire)
				}

				// Incompatible replay data leaves only the safe visible content.
				input.Messages = input.Messages[:3]
				input.Messages[1].NativeReplay = json.RawMessage(strings.Replace(string(first.NativeReplay), tc.adapter, "other-adapter", 1))
				if _, err := client.Generate(ctx, route, input); err != nil {
					t.Fatal(err)
				}
				incompatibleWire := <-mock.requests
				for _, private := range []string{"-signature", "claude-redacted", "9007199254740993", "left", "right failed"} {
					if strings.Contains(incompatibleWire, private) {
						t.Fatalf("incompatible %q content reached upstream: %s", private, incompatibleWire)
					}
				}
				if !strings.Contains(incompatibleWire, "Let me check.") {
					t.Fatalf("visible assistant text was lost: %s", incompatibleWire)
				}
				input.Messages[1].NativeReplay = first.NativeReplay
				input.Messages[2].ToolResults = input.Messages[2].ToolResults[:1]
				if _, err := client.Generate(ctx, route, input); err != nil {
					t.Fatal(err)
				}
				if incompleteWire := <-mock.requests; strings.Contains(incompleteWire, "-signature") || strings.Contains(incompleteWire, "right failed") {
					t.Fatalf("replayed a call group with only one result: %s", incompleteWire)
				}
			})
		}
	}
}

func TestGeminiGenerateContentDoesNotCaptureUnsignedFunctionCall(t *testing.T) {
	const body = `{"candidates":[{"finishReason":"STOP","content":{"parts":[{"functionCall":{"name":"lookup","args":{"id":1}}}]}}]}`
	mock := mockSignedContentProvider(t, body, nativeSignedContentSSE(body))
	route := portllm.RouteConfig{Protocol: portllm.AdapterGoogleGenerateContent, BaseURL: mock.url, UpstreamModel: "gemini-3.5-flash", APIKey: "test-key"}
	input := portllm.GenerateInput{Messages: []portllm.Message{{Role: "user", Content: "Look up a record."}}}
	ctx, client := context.Background(), newTestClient()
	checks := []func() (*portllm.GenerateOutput, error){
		func() (*portllm.GenerateOutput, error) { return client.Generate(ctx, route, input) },
		func() (*portllm.GenerateOutput, error) { return client.GenerateStream(ctx, route, input, nil) },
	}
	for _, check := range checks {
		output, err := check()
		if err != nil || len(output.ToolCalls) != 1 || len(output.NativeReplay) != 0 {
			t.Fatalf("expected a call with no replay when its required signature is missing: %v, %#v", err, output)
		}
	}
}

func assertNativeSignedContentRequest(t *testing.T, adapter, rawRequest, rawSteps string) {
	t.Helper()
	var payload map[string]any
	var want []any
	if err := decodeNativeProviderJSON([]byte(rawRequest), &payload); err != nil {
		t.Fatal(err)
	}
	if err := decodeNativeProviderJSON([]byte(rawSteps), &want); err != nil {
		t.Fatal(err)
	}
	var modelStep, results []any
	switch adapter {
	case portllm.AdapterAnthropicMessages:
		messages := asSlice(payload["messages"])
		if len(messages) == 3 {
			modelStep = asSlice(asMap(messages[1])["content"])
			results = asSlice(asMap(messages[2])["content"])
		}
	case portllm.AdapterGoogleGenerateContent:
		messages := asSlice(payload["contents"])
		if len(messages) == 3 {
			modelStep = asSlice(asMap(messages[1])["parts"])
			results = asSlice(asMap(messages[2])["parts"])
		}
	case portllm.AdapterGeminiInteractions:
		if payload["store"] != false || payload["previous_interaction_id"] != nil {
			t.Fatalf("expected local stateless interaction: %s", rawRequest)
		}
		steps := asSlice(payload["input"])
		if len(steps) == len(want)+3 {
			modelStep = steps[1 : 1+len(want)]
			results = steps[1+len(want):]
		}
	}
	if !reflect.DeepEqual(modelStep, want) {
		t.Fatalf("assistant step changed on wire\ngot  %v\nwant %v", modelStep, want)
	}
	if len(results) != 2 {
		t.Fatalf("missing results in %s", rawRequest)
	}
	first, _ := json.Marshal(results[0])
	second, _ := json.Marshal(results[1])
	if !strings.Contains(string(first), "left") || !strings.Contains(string(first), "9007199254740993") || !strings.Contains(string(second), "right failed") {
		t.Fatalf("wrong tool result order or contents: %s, %s", first, second)
	}
	switch adapter {
	case portllm.AdapterAnthropicMessages:
		if asMap(results[0])["tool_use_id"] != "toolu_A" || asMap(results[1])["tool_use_id"] != "toolu_B" || asMap(results[1])["is_error"] != true {
			t.Fatalf("incorrect Claude tool identity or error: %s, %s", first, second)
		}
	case portllm.AdapterGoogleGenerateContent:
		firstCall, secondCall := asMap(asMap(results[0])["functionResponse"]), asMap(asMap(results[1])["functionResponse"])
		if _, hasInternalID := firstCall["id"]; hasInternalID || secondCall["id"] != "gemini_B" || strings.Contains(rawRequest, geminiLocalCallIDPrefix) {
			t.Fatalf("incorrect GenerateContent tool identities: %s, %s", first, second)
		}
	case portllm.AdapterGeminiInteractions:
		if asMap(results[0])["call_id"] != "gci_A" || asMap(results[1])["call_id"] != "gci_B" || asMap(results[1])["is_error"] != true {
			t.Fatalf("incorrect Interactions tool identity or error: %s, %s", first, second)
		}
	}
}

func TestNativeSignedContentDoesNotCaptureFailedResponses(t *testing.T) {
	const responseError = `{"error":{"code":400,"message":"invalid thinking signature"}}`
	for _, adapter := range []string{portllm.AdapterAnthropicMessages, portllm.AdapterGoogleGenerateContent, portllm.AdapterGeminiInteractions} {
		for _, stream := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/stream=%t", adapter, stream), func(t *testing.T) {
				body := responseError
				if stream {
					switch adapter {
					case portllm.AdapterAnthropicMessages:
						body = nativeSignedContentSSE(
							`{"type":"message_start","message":{"id":"msg_error"}}`,
							`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":"pending"}}`,
							`{"type":"content_block_stop","index":0}`,
							`{"type":"error","error":{"message":"invalid thinking signature"}}`,
						)
					case portllm.AdapterGoogleGenerateContent:
						body = nativeSignedContentSSE(`{"candidates":[{"content":{"parts":[{"text":"pending","thoughtSignature":"s"}]}}]}`, responseError)
					case portllm.AdapterGeminiInteractions:
						body = nativeSignedContentSSE(
							`{"event_type":"step.start","index":0,"step":{"type":"thought","signature":"pending"}}`,
							`{"event_type":"step.stop","index":0}`,
							`{"event_type":"error","error":{"message":"invalid thinking signature"}}`,
						)
					}
				}
				mock := mockSignedContentProvider(t, body)
				route := portllm.RouteConfig{Protocol: adapter, BaseURL: mock.url, UpstreamModel: "test-model", APIKey: "test-key"}
				input := portllm.GenerateInput{Messages: []portllm.Message{{Role: "user", Content: "Hello"}}}
				ctx, client := context.Background(), newTestClient()
				var output *portllm.GenerateOutput
				var err error
				if stream {
					output, err = client.GenerateStream(ctx, route, input, nil)
				} else {
					output, err = client.Generate(ctx, route, input)
				}
				var upstreamErr *portllm.UpstreamError
				if !errors.As(err, &upstreamErr) || upstreamErr.Message != "invalid thinking signature" || output != nil && len(output.NativeReplay) != 0 {
					t.Fatalf("expected a surfaced upstream error and no replay: error %v, output %#v", err, output)
				}
			})
		}
	}
}

func nativeSignedContentSSE(events ...string) string {
	return "data: " + strings.Join(events, "\n\ndata: ") + "\n\n"
}

type signedContentMock struct {
	url      string
	requests <-chan string
}

func mockSignedContentProvider(t *testing.T, bodies ...string) signedContentMock {
	t.Helper()
	requests := make(chan string, len(bodies))
	var next atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		index := int(next.Add(1) - 1)
		if index >= len(bodies) {
			http.Error(w, "unexpected extra request", http.StatusBadRequest)
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "could not read request", http.StatusBadRequest)
			return
		}
		requests <- string(body)
		mime := "application/json"
		if strings.HasPrefix(bodies[index], "data: ") {
			mime = "text/event-stream"
		}
		w.Header().Set("Content-Type", mime)
		_, _ = io.WriteString(w, bodies[index])
	}))
	t.Cleanup(server.Close)
	return signedContentMock{url: server.URL, requests: requests}
}
