package conversation

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	infrallm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/security"
)

func TestContinuationSendsPortableHistoryToUpstream(t *testing.T) {
	const (
		modelName       = "same-model-across-channels"
		completedOutput = "415"
		incompleteBody  = "unconfirmed total is 619"
		visibleReply    = "Earlier visible partial answer"
		followUp        = "Continue this calculation"
	)
	for _, tc := range []struct {
		name           string
		sourceProtocol string
		protocol       string
		endpoint       string
		messagesKey    string
		response       string
	}{
		{
			name:           "Responses to Chat01",
			sourceProtocol: llm.AdapterOpenAIResponses, protocol: llm.AdapterChat01ChatCompletions,
			endpoint: "/v1/chat/completions", messagesKey: "messages",
			response: `{"choices":[{"message":{"role":"assistant","content":"done"},"finish_reason":"stop"}]}`,
		},
		{
			name:           "Responses to another Responses channel",
			sourceProtocol: llm.AdapterOpenAIResponses, protocol: llm.AdapterOpenAIResponses,
			endpoint: "/v1/responses", messagesKey: "input",
			response: `{"id":"resp_local","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"done"}]}]}`,
		},
		{
			name:           "Chat01 to Responses",
			sourceProtocol: llm.AdapterChat01ChatCompletions, protocol: llm.AdapterOpenAIResponses,
			endpoint: "/v1/responses", messagesKey: "input",
			response: `{"id":"resp_local","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"done"}]}]}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requests := make(chan []byte, 1)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.URL.Path != tc.endpoint {
					t.Errorf("unexpected upstream request %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
					return
				}
				requestBody, err := io.ReadAll(r.Body)
				if err != nil {
					t.Errorf("read upstream request: %v", err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				select {
				case requests <- requestBody:
				default:
					t.Error("received more than one upstream request")
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, tc.response)
			}))
			defer server.Close()

			cfg := config.Config{}
			service := &Service{cfg: config.NewRuntime(cfg), repo: &metadataRecoveryRepo{}}
			route := &channel.ResolvedRoute{
				Protocol: tc.protocol, UpstreamID: 8, UpstreamModelID: 9, BindingCode: "new-channel",
				PlatformModelName: modelName, UpstreamModel: modelName, BaseURL: server.URL,
				ReasoningContentPassback: true,
			}
			if tc.protocol == llm.AdapterOpenAIResponses {
				// Exercise official Responses planning. Only the HTTP destination
				// is replaced below, after the application constructs the request.
				route.BaseURL = "https://api.openai.com"
			}
			stoppedID := uint(4)
			base := messageRoutePromptInput{
				Config: cfg, UserContent: followUp,
				HistoryRuns: map[string]model.Run{
					"previous-run": {
						ProviderProtocol: tc.sourceProtocol, UpstreamID: 1, UpstreamModelID: 2,
						RoutedBindingCode: "old-channel", UpstreamModelName: modelName,
					},
				},
				DomainMessages: []model.Message{
					{ID: 1, Role: "user", Content: "Set up the calculation"},
					{
						ID: 2, Role: "assistant", Status: "success", RunID: "previous-run", Content: "Initial visible answer",
						ReasoningContent:  "old-completed-private-reasoning",
						ProviderStateJSON: `{"protocol":"openai_responses","blocks":[{"type":"reasoning","id":"rs_old_completed_state"}]}`,
					},
					{ID: 3, Role: "user", Content: "Run the calculation"},
					{
						ID: stoppedID, Role: "assistant", Status: "interrupted", RunID: "stopped-run", Content: visibleReply,
						ReasoningContent:  "old-interrupted-private-reasoning",
						ProviderStateJSON: `{"protocol":"openai_responses","blocks":[{"type":"code_interpreter_call","id":"ci_old_interrupted_state"}]}`,
					},
					{ID: 5, Role: "user", Content: followUp, ParentMessageID: &stoppedID, BranchReason: "continue"},
				},
				Continuation: messageContinuation{
					targets: map[uint]string{stoppedID: "stopped-run"},
					calls: []model.ToolCall{
						{MessageID: stoppedID, RunID: "stopped-run", ToolCallID: "call_confirmed_old", ToolType: "code_interpreter", ToolName: "calculate", Status: "completed",
							InputJSON: `{"code":"old-code-argument\nprint(5 * 83)","container_id":"old-container"}`, OutputJSON: completedOutput},
						{MessageID: stoppedID, RunID: "stopped-run", ToolCallID: "call_incomplete_old", ToolType: "code_interpreter", ToolName: "calculate", Status: "incomplete",
							InputJSON: `{"code":"old-incomplete-argument"}`, OutputJSON: `{"result":"` + incompleteBody + `"}`},
						{MessageID: stoppedID, RunID: "stopped-run", MCPServerID: 21, ToolCallID: "call_orders_old", ToolType: "mcp", ToolName: "lookup_orders_old", Status: "success",
							InputJSON: `{"file":"orders.csv","filters":{"status":"overdue"},"query":"COUNT(DISTINCT order_id)","api_key":"old-credential"}`, OutputJSON: `42`},
					},
				},
			}
			if tc.sourceProtocol == llm.AdapterChat01ChatCompletions {
				// Chat01 parser fragments supply activity and arguments only. The
				// fragment can describe a file without claiming it returned data.
				base.Continuation.calls = append(base.Continuation.calls, model.ToolCall{
					ToolCallID: "chat01:python-old", ToolType: "code_interpreter", Status: "incomplete",
					InputJSON: `{"provider":"chat01","code":"with open('/mnt/data/prior.csv') as f:\n    secret = 'old-fragment'"}`,
				})
			}
			prompt, passback, err := service.planRoutePrompt(t.Context(), 1, base, route)
			if err != nil {
				t.Fatal(err)
			}
			for _, message := range prompt.Messages {
				if message.ReasoningContent != "" || message.ProviderStateJSON != "" {
					t.Fatal("prompt retained private information from the old route")
				}
			}
			plan := service.prepareRouteGeneration(t.Context(), routeGenerationPreparationInput{
				Generation: routeGenerationContext{
					cfg: cfg, input: SendMessageInput{UserID: 1},
					conversation:           &model.Conversation{Model: modelName, LastResponseID: "resp_old_upstream"},
					normalizedBranchReason: "continue",
				},
				Route: route, PromptPlan: prompt, ReasoningContentPassback: passback, Mode: routeGenerationInitial,
			})
			plan.routeConfig.BaseURL = server.URL
			client := infrallm.NewClient(security.OutboundPolicy{})
			defer client.CloseIdleConnections()
			if output, err := client.Generate(t.Context(), plan.routeConfig, plan.generateInput); err != nil || output == nil || output.Text != "done" {
				t.Fatalf("generation failed: output=%#v, error=%v", output, err)
			}

			var requestBody []byte
			select {
			case requestBody = <-requests:
			default:
				t.Fatal("no upstream request captured")
			}
			var payload map[string]json.RawMessage
			if err := json.Unmarshal(requestBody, &payload); err != nil {
				t.Fatalf("decode upstream request: %v", err)
			}
			if string(payload["model"]) != `"`+modelName+`"` {
				t.Fatalf("model changed during route switch: %s", payload["model"])
			}
			for _, key := range []string{"tools", "tool_choice", "previous_response_id"} {
				if _, exists := payload[key]; exists {
					t.Errorf("unexpected upstream field %q", key)
				}
			}
			for _, unwanted := range []string{
				"call_confirmed_old", "call_incomplete_old", "old-code-argument", "old-incomplete-argument",
				"old-completed-private-reasoning", "old-interrupted-private-reasoning", "rs_old_completed_state",
				"ci_old_interrupted_state", "resp_old_upstream", incompleteBody, "old-container", "old-credential",
				"call_orders_old", "lookup_orders_old", "chat01:python-old", "old-fragment", "/mnt/data", "print(",
			} {
				if strings.Contains(string(requestBody), unwanted) {
					t.Errorf("old data %q leaked upstream", unwanted)
				}
			}
			var messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
				Calls   json.RawMessage `json:"tool_calls"`
			}
			if err := json.Unmarshal(payload[tc.messagesKey], &messages); err != nil {
				t.Fatalf("decode upstream messages: %v", err)
			}
			var userText, assistantText strings.Builder
			for _, message := range messages {
				if len(message.Calls) != 0 {
					t.Fatal("old tool calls were forwarded as executable calls")
				}
				switch message.Role {
				case "user":
					userText.WriteString(continuationWireText(t, message.Content))
				case "assistant":
					assistantText.WriteString(continuationWireText(t, message.Content))
				case "system", "developer":
				default:
					t.Fatalf("non-message item forwarded upstream: role %q", message.Role)
				}
			}
			text := userText.String()
			if strings.Count(text, "<result>"+completedOutput+"</result>") != 1 || !strings.Contains(text, "5 * 83") || !strings.Contains(text, followUp) {
				t.Fatalf("expected one ordinary user text result and follow-up: %s", userText.String())
			}
			for _, fact := range []string{"orders.csv", "overdue", "COUNT(DISTINCT order_id)", "<result>42</result>"} {
				if !strings.Contains(text, fact) {
					t.Errorf("missing recorded order count basis %q in %s", fact, text)
				}
			}
			if tc.sourceProtocol == llm.AdapterChat01ChatCompletions && !strings.Contains(text, `<observation status="unknown"><activity>Code execution activity</activity><basis>File reference found in code: prior.csv</basis></observation>`) {
				t.Errorf("Chat01 fragment lost its provenance or turned into a result: %s", text)
			}
			if !strings.Contains(assistantText.String(), visibleReply) {
				t.Fatalf("interrupted assistant text was lost: %s", assistantText.String())
			}
		})
	}
}

func continuationWireText(t *testing.T, content json.RawMessage) string {
	t.Helper()
	var plainText string
	if json.Unmarshal(content, &plainText) == nil {
		return plainText
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(content, &parts); err != nil {
		t.Fatalf("decode upstream text content: %v", err)
	}
	var result strings.Builder
	for _, part := range parts {
		switch part.Type {
		case "text", "input_text", "output_text":
			result.WriteString(part.Text)
		default:
			t.Fatalf("expected ordinary text, got content type %q", part.Type)
		}
	}
	return result.String()
}
