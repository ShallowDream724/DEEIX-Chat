package llm

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/security"
)

func TestResponsesNativeReplayThroughHTTP(t *testing.T) {
	const commentary = `{"type":"message","id":"msg_1","role":"assistant","status":"completed","phase":"commentary","content":[{"type":"output_text","text":"Checking","annotations":[]}]}`
	const call = `{"type":"function_call","id":"fc_1","call_id":"call_1","status":"completed","name":"lookup","arguments":"{\"x\":1}"}`
	const answer = `{"type":"message","id":"msg_2","role":"assistant","status":"completed","phase":"final_answer","content":[{"type":"output_text","text":"Found","annotations":[]}]}`
	const encryptedThinking = `{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"private-ciphertext"}`
	const deepSeekThinking = `{"type":"reasoning","id":"rs_1","content":[{"type":"reasoning_text","text":"Plan the lookup"}]}`
	for _, tc := range []struct {
		name, adapter, model, thinking string
		serverItems                    []string
		includeCiphertext              bool
	}{
		{"OpenAI", portllm.AdapterOpenAIResponses, "gpt-test", encryptedThinking, nil, true},
		{"OpenRouter", portllm.AdapterOpenRouterResponses, "openai/gpt-test", encryptedThinking, nil, true},
		{"xAI", portllm.AdapterXAIResponses, "grok-test", encryptedThinking, []string{
			`{"type":"x_search_call","id":"xsc_1","status":"completed","action":{"query":"weather"}}`,
			`{"type":"x_search_call_output","call_id":"xsc_1","output":{"encrypted_content":"private-native-tool-result"}}`,
			`{"type":"custom_tool_call","id":"ctc_1","call_id":"xs_user","name":"x_user_search","status":"completed","input":"{\"query\":\"weather\"}"}`,
			`{"type":"custom_tool_call","id":"ctc_2","call_id":"xs_thread","name":"x_thread_fetch","status":"completed","input":"{\"post_id\":\"123\"}"}`,
		}, true},
		{"DeepSeek", portllm.AdapterDeepSeekResponses, "deepseek-flash", deepSeekThinking, []string{
			`{"type":"web_search_call","id":"read_1","status":"completed","kind":"read_link","action":{"type":"open_page","url":"https://example.com"},"page":{"url":"https://example.com","version":9007199254740993},"signature":"private-signed-web-result"}`,
		}, false},
	} {
		for _, stream := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/stream=%t", tc.name, stream), func(t *testing.T) {
				first := append([]string{tc.thinking, commentary}, tc.serverItems...)
				first = append(first, call)
				second := []string{strings.Replace(tc.thinking, "rs_1", "rs_2", 1), answer}
				want := [][]map[string]any{decodeResponsesReplayTestItems(t, first), decodeResponsesReplayTestItems(t, second)}
				const diagnostics = `,"input_transformations":[{"type":"reasoning","action":"removed","reason":"prefix_mismatch","signature":"private-diagnostic"}]`
				var requests int
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					var body struct {
						Input   []map[string]any
						Include []string
					}
					decoder := json.NewDecoder(r.Body)
					decoder.UseNumber()
					if err := decoder.Decode(&body); err != nil {
						t.Error(err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					requests++
					if tc.includeCiphertext != strings.Contains(strings.Join(body.Include, ","), "reasoning.encrypted_content") {
						t.Errorf("unexpected include fields: %v", body.Include)
					}
					switch requests {
					case 1:
						if len(body.Input) != 1 {
							t.Errorf("initial input count = %d", len(body.Input))
						}
						writeResponsesReplayTestResponse(w, stream, first, "")
					case 2, 3:
						count := 2 + len(first)
						if requests == 3 {
							count += len(second) + 1
						}
						if len(body.Input) != count {
							t.Errorf("request %d: got %d input items, want %d", requests, len(body.Input), count)
						} else {
							if !reflect.DeepEqual(body.Input[1:1+len(first)], want[0]) {
								t.Errorf("first response items changed: %#v", body.Input)
							}
							output := body.Input[1+len(first)]
							if output["type"] != "function_call_output" || output["call_id"] != "call_1" {
								t.Errorf("missing paired result: %#v", output)
							}
							if requests == 3 && !reflect.DeepEqual(body.Input[2+len(first):count-1], want[1]) {
								t.Errorf("second response items changed: %#v", body.Input)
							}
						}
						writeResponsesReplayTestResponse(w, stream, second, diagnostics)
					}
				}))
				defer server.Close()
				client := NewClient(security.NewStrictOutboundPolicy(true))
				route := portllm.RouteConfig{Protocol: tc.adapter, Endpoint: portllm.EndpointResponses, BaseURL: server.URL, UpstreamModel: tc.model}
				generate := func(messages []portllm.Message) *portllm.GenerateOutput {
					t.Helper()
					input := portllm.GenerateInput{Ephemeral: true, Messages: messages}
					var output *portllm.GenerateOutput
					var err error
					if stream {
						output, err = client.GenerateStream(context.Background(), route, input, nil)
					} else {
						output, err = client.Generate(context.Background(), route, input)
					}
					if err != nil || output == nil || len(output.NativeReplay) == 0 {
						t.Fatalf("missing completed output state: %v, %#v", err, output)
					}
					public, err := json.Marshal(output)
					if err != nil || strings.Contains(string(public), "private-") || strings.Contains(output.RawJSON, "private-") {
						t.Fatalf("private state leaked: %s (%v)", public, err)
					}
					return output
				}
				messages := []portllm.Message{{Role: "user", Content: "Look it up."}}
				output := generate(messages)
				messages = append(messages, portllm.Message{
					Role: "assistant", ToolCalls: output.ToolCalls, ProviderStateJSON: output.ProviderStateJSON,
					NativeReplay: output.NativeReplay,
				}, portllm.Message{Role: "tool", ToolResults: []portllm.ToolResult{{ToolCallID: "call_1", ToolName: "lookup", OutputJSON: "found"}}})
				output = generate(messages)
				wantRemoved := tc.adapter == portllm.AdapterOpenAIResponses || tc.adapter == portllm.AdapterOpenRouterResponses
				if output.ReasoningRemoved != wantRemoved {
					t.Errorf("reasoning removal reported as %t, want %t", output.ReasoningRemoved, wantRemoved)
				}
				messages = append(messages, portllm.Message{Role: "assistant", Content: output.Text, NativeReplay: output.NativeReplay}, portllm.Message{Role: "user", Content: "Why?"})
				generate(messages)
			})
		}
	}
}

func decodeResponsesReplayTestItems(t *testing.T, items []string) []map[string]any {
	t.Helper()
	var decoded []map[string]any
	if err := decodeNativeProviderJSON([]byte("["+strings.Join(items, ",")+"]"), &decoded); err != nil {
		t.Fatal(err)
	}
	return decoded
}

func writeResponsesReplayTestResponse(w http.ResponseWriter, stream bool, rows []string, diagnostics string) {
	if !stream {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"id":"resp_test","status":"completed","output":[%s]%s}`, strings.Join(rows, ","), diagnostics)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	for i := len(rows) - 1; i >= 0; i-- {
		_, _ = fmt.Fprintf(w, "data: {\"type\":\"response.output_item.done\",\"output_index\":%d,\"item\":%s}\n\n", i, rows[i])
	}
	if diagnostics != "" {
		terminalRows := strings.ReplaceAll(strings.Join(rows, ","), `,"encrypted_content":"private-ciphertext"`, "")
		_, _ = fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_test\",\"status\":\"completed\",\"output\":[%s]%s}}\n\n", terminalRows, diagnostics)
		return
	}
	_, _ = fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_test\",\"status\":\"completed\"%s}}\n\n", diagnostics)
}

func TestResponsesNativeReplayRequiresCompletionAndValidHistory(t *testing.T) {
	const done = `data: {"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"private-done"}}`
	const added = `data: {"type":"response.output_item.added","output_index":2,"item":{"type":"message","id":"msg_2","role":"assistant","status":"in_progress"}}`
	const completed = `data: {"type":"response.completed","response":{"id":"resp_tools","status":"completed"}}`
	const incomplete = `data: {"type":"response.incomplete","response":{"id":"resp_tools","status":"incomplete"}}`
	const incompleteSnapshot = `data: {"type":"response.incomplete","response":{"id":"resp_tools","output":[{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"private-done"}]}}`
	const inconsistentSnapshot = `data: {"type":"response.completed","response":{"id":"resp_tools","output":[{"type":"reasoning","id":"rs_2","summary":[],"encrypted_content":"private-wrong-item"}]}}`
	const partialItem = `data: {"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","id":"rs_1","status":"in_progress","encrypted_content":"private-in-progress"}}`
	const completedItem = `data: {"type":"response.completed","response":{"output":[{"type":"reasoning","id":"rs_1","status":"completed","summary":[]}]}}`
	for _, events := range [][]string{{done}, {done, incomplete}, {done, incompleteSnapshot}, {done, inconsistentSnapshot}, {done, added, completed}, {partialItem, completedItem}} {
		if output := readResponsesReplayTestStream(t, events...); len(output.NativeReplay) != 0 {
			t.Fatalf("partial output became replayable: %s", output.NativeReplay)
		}
	}
	if output := readResponsesReplayTestStream(t, done, completed); !strings.Contains(string(output.NativeReplay), "private-done") {
		t.Fatal("completion discarded a reasoning-only done event")
	}
	const message = `data: {"type":"response.output_item.done","output_index":1,"item":{"type":"message","id":"msg_1","role":"assistant","content":[{"type":"output_text","text":"Found"}]}}`
	assistant := portllm.Message{Role: "assistant", Content: "Found", NativeReplay: readResponsesReplayTestStream(t, done, message, completed).NativeReplay}
	input := portllm.GenerateInput{Messages: []portllm.Message{assistant, {Role: "user", Content: "Why?"}}}
	if rows := responseToolFollowUpRows(t, portllm.AdapterXAIResponses, input); len(rows) != 2 || rows[0]["role"] != "assistant" {
		t.Fatalf("native output crossed adapter boundary: %#v", rows)
	}
	input.PreviousResponseID = "resp_test"
	if rows := responseToolFollowUpRows(t, portllm.AdapterOpenAIResponses, input); len(rows) != 2 || rows[0]["role"] != "assistant" {
		t.Fatalf("native output was sent with previous_response_id: %#v", rows)
	}
}

func TestResponsesCompatibleToolReplaySkipsUnsupportedHostedItem(t *testing.T) {
	const response = `{"id":"resp_tools","status":"completed","output":[
		{"type":"reasoning","id":"rs_hosted","summary":[],"encrypted_content":"private-hosted-reasoning"},
		{"type":"future_hosted_item","id":"hosted_1","status":"completed"},
		{"type":"reasoning","id":"rs_local","summary":[],"encrypted_content":"private-local-reasoning"},
		{"type":"message","id":"msg_1","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"Checking","annotations":[]}]},
		{"type":"function_call","id":"fc_1","call_id":"call_1","status":"completed","name":"lookup","arguments":"{}"}
	]}`
	const adapter = portllm.AdapterOpenAIResponses
	output, err := parseOpenAIGenerateOutput(portllm.EndpointResponses, adapter, []byte(response), false)
	if err != nil || len(output.NativeReplay) == 0 {
		t.Fatalf("compatible tool replay unavailable: %v", err)
	}
	input := portllm.GenerateInput{Ephemeral: true, Messages: []portllm.Message{
		{Role: "user", Content: "Look it up."},
		{Role: "assistant", Content: "Checking", ToolCalls: output.ToolCalls, NativeReplay: output.NativeReplay},
		{Role: "tool", ToolResults: []portllm.ToolResult{{ToolCallID: "call_1", ToolName: "lookup", OutputJSON: "found"}}},
	}}
	wire := responseToolFollowUpRows(t, adapter, input)
	if len(wire) != 5 || wire[1]["id"] != "rs_local" || wire[2]["id"] != "msg_1" || wire[3]["id"] != "fc_1" || wire[4]["call_id"] != "call_1" {
		t.Fatalf("unexpected compatible replay: %#v", wire)
	}
	input.Messages[2].ToolResults[0].ToolCallID = "unrelated"
	if rows := responseToolFollowUpRows(t, adapter, input); len(rows) != 2 || rows[1]["role"] != "assistant" {
		t.Fatalf("unpaired step entered request: %#v", rows)
	}
	bad := strings.Replace(response, `"status":"completed","name":"lookup"`, `"status":"in_progress","name":"lookup"`, 1)
	output, err = parseOpenAIGenerateOutput(portllm.EndpointResponses, adapter, []byte(bad), false)
	if err != nil || len(output.NativeReplay) != 0 {
		t.Fatalf("unfinished item became replayable: %v", err)
	}
}

func TestResponsesNativeReplayMergesPrivateDoneArrayWhenContentMatches(t *testing.T) {
	const done = `data: {"type":"response.output_item.done","output_index":0,"item":{"type":"web_search_call","id":"ws_1","status":"completed","output":[{"url":"https://example.com/one","signature":"private-matched"},{"url":"https://example.com/two","signature":"private-replaced"},{"id":"result_1","url":"https://example.com/four","signature":"private-reordered"}]}}`
	const completed = `data: {"type":"response.completed","response":{"id":"resp_1","output":[{"type":"web_search_call","id":"ws_1","status":"completed","output":[{"url":"https://example.com/one"},{"id":"result_1","url":"https://example.com/four"},{"url":"https://example.com/three"}]}]}}`
	output := readResponsesReplayTestStream(t, done, completed)
	if replay := string(output.NativeReplay); !strings.Contains(replay, "private-matched") || !strings.Contains(replay, "private-reordered") || strings.Contains(replay, "private-replaced") {
		t.Fatal("stream replay did not preserve only the matching signed tool output")
	}
	if len(output.ServerToolCalls) != 1 || strings.Contains(output.ServerToolCalls[0].OutputJSON, "private-") {
		t.Fatal("private tool output entered the public result")
	}
}

func readResponsesReplayTestStream(t *testing.T, events ...string) *portllm.GenerateOutput {
	t.Helper()
	output := &portllm.GenerateOutput{}
	stream := strings.NewReader(strings.Join(events, "\n\n") + "\n\n")
	if err := consumeOpenAIGenerateStream(portllm.EndpointResponses, portllm.AdapterOpenAIResponses, stream, output, nil, false); err != nil {
		t.Fatal(err)
	}
	return output
}

func responseToolFollowUpRows(t *testing.T, adapter string, input portllm.GenerateInput) []map[string]any {
	t.Helper()
	payload, err := buildOpenAIRequestBody(adapter, "model", portllm.EndpointResponses, input, true)
	if err != nil {
		t.Fatal(err)
	}
	return payload["input"].([]map[string]any)
}
