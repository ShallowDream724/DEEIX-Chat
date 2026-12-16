package conversation

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	domainmcp "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/mcp"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	infrallm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	persistenceconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/postgres/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/security"
	"go.uber.org/zap"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const (
	replayOriginalQuestion = "Close order 414 and report the result."
	replayContinueClick    = "继续完成该任务"
	replayToolOutput       = `{"confirmation":"closed-order-414"}`
	replayReasoning        = `{"type":"reasoning","id":"rs_order","summary":[],"encrypted_content":"opaque-order-reasoning"}`
	replayToolCall         = `{"type":"function_call","id":"fc_order","call_id":"call_order","status":"completed","name":"close_order","arguments":"{ \"order_id\" : 414 }"}`
	replayPartialText      = "The order was closed."
	replayFinalText        = "Order 414 is now closed."
)

func TestSendMessageContinuesPersistedNativeResponses(t *testing.T) {
	firstResponse := replayCompletedResponse("resp_tool", replayReasoning+","+replayToolCall)
	interruption := replayHTTPResponse{status: http.StatusBadGateway, body: `{"error":{"message":"upstream disconnected"}}`}
	rejection := replayHTTPResponse{status: http.StatusBadRequest, body: `{"error":{"code":"invalid_encrypted_content","message":"encrypted content could not be decrypted"}}`}
	expiredKey := replayHTTPResponse{status: http.StatusUnauthorized, body: `{"error":{"code":"invalid_api_key","message":"API key expired"}}`}
	repeatedCall := replayCompletedResponse("resp_repeat", strings.NewReplacer("fc_order", "fc_repeat", "call_order", "call_repeat").Replace(replayToolCall))
	finalResponse := replayCompletedResponse("resp_done", `{"type":"message","id":"msg_done","role":"assistant","status":"completed","content":[{"type":"output_text","text":"`+replayFinalText+`"}]}`)
	acceptedFailure := replayHTTPResponse{stream: true, body: `data: {"type":"response.output_text.delta","item_id":"msg_partial","output_index":0,"content_index":0,"delta":"` + replayPartialText + `"}

data: {"type":"response.failed","response":{"id":"resp_failed","status":"failed","error":{"code":"invalid_encrypted_content","message":"encrypted content could not be decrypted"}}}

`}
	hostedFailure := replayHTTPResponse{stream: true, body: `data: {"type":"response.output_item.done","output_index":0,"item":{"type":"web_search_call","id":"ws_27","status":"completed","action":{"type":"search","query":"order"}}}

data: {"type":"response.failed","response":{"id":"resp_failed","status":"failed","error":{"message":"disconnected"}}}

`}
	for _, tc := range []struct {
		name           string
		resume         []replayHTTPResponse
		credentialSwap bool
		changeChannel  bool
		disableTool    bool
		followUp       bool
		portable       bool
		stream         bool
		wantError      bool
		largeReceipt   bool
		hostedOnly     bool
	}{
		{name: "same source", resume: []replayHTTPResponse{finalResponse, finalResponse, finalResponse}, followUp: true},
		{name: "same model on a different channel", resume: []replayHTTPResponse{finalResponse}, changeChannel: true},
		{name: "same channel after disabling the executed tool", resume: []replayHTTPResponse{finalResponse}, disableTool: true},
		{name: "reject replay and reuse the completed tool result", resume: []replayHTTPResponse{rejection, repeatedCall, finalResponse}, portable: true},
		{name: "large receipt still prevents a second execution", resume: []replayHTTPResponse{rejection, repeatedCall, finalResponse}, largeReceipt: true},
		{name: "ordinary question after two tool-only interruptions", resume: []replayHTTPResponse{hostedFailure, finalResponse}, stream: true, wantError: true, hostedOnly: true},
		{name: "reject replay twice", resume: []replayHTTPResponse{rejection, rejection}, portable: true, wantError: true},
		{name: "rotate credentials before recovering", resume: []replayHTTPResponse{expiredKey, rejection, finalResponse}, credentialSwap: true, portable: true},
		{name: "stream fails after visible output", resume: []replayHTTPResponse{acceptedFailure}, stream: true, wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			responses := append([]replayHTTPResponse{firstResponse, interruption}, tc.resume...)
			repo, conversation := newNativeReplayConversation(t)
			server, requests := newNativeReplayUpstream(t, responses)
			resolver := &nativeReplayRouteResolver{route: channel.ResolvedRoute{
				RouteID: 1, UpstreamID: 2, UpstreamModelID: 3, BindingCode: "order-route",
				Protocol: llm.AdapterOpenAIResponses, BaseURL: server.URL,
				PlatformModelName: conversation.Model, UpstreamModel: "gpt-test",
				APIKey: "test-key-first", CredentialFingerprint: "test-credential-first",
			}}
			client := infrallm.NewClient(security.NewStrictOutboundPolicy(true))
			t.Cleanup(client.CloseIdleConnections)
			tool := &capturingMCPClient{output: replayToolOutput}
			if tc.largeReceipt {
				tool.output = `{"confirmation":"closed-order-414","receipt":"` + strings.Repeat("r", 132<<10) + `"}`
			}
			cfg := config.NewRuntime(config.Config{
				DataEncryptionKey: "test-key-for-persisted-tool-replay-only", MCPEnable: true, MCPMaxLLMCallsPerRun: 8,
			})
			newService := func() *Service {
				s := &Service{
					cfg: cfg, repo: repo, routeResolver: resolver, llmClient: client,
					mcpRepo: nativeReplayToolCatalog{}, mcpClient: tool, logger: zap.NewNop(),
					generationStreams: newGenerationStreamRegistry(nil, defaultGenerationStreamOptions()),
				}
				t.Cleanup(s.Close)
				return s
			}
			input := SendMessageInput{UserID: conversation.UserID, ConversationID: conversation.ID,
				Content: replayOriginalQuestion, SelectedToolIDs: []uint{9}, ClientRunID: "run_initial_order",
			}
			stopped, err := newService().SendMessage(t.Context(), input)
			if err == nil || stopped == nil || stopped.AssistantMessage.Status != "interrupted" {
				t.Fatalf("expected retained interruption after execution: result=%+v err=%v", stopped, err)
			}
			if len(tool.attempts) != 1 || tool.input.ToolName != "close_order" || tool.input.ArgumentsJSON != `{"order_id":414}` {
				t.Fatalf("initial tool calls = %d, last input = %+v", len(tool.attempts), tool.input)
			}
			stored, err := repo.GetMessageByPublicID(t.Context(), conversation.ID, conversation.UserID, stopped.AssistantMessage.PublicID)
			if err != nil || stored.ProviderStateJSON == "" || strings.Contains(stored.ProviderStateJSON, "opaque-order-reasoning") {
				t.Fatalf("the interrupted turn did not save an encrypted checkpoint: %v", err)
			}

			input.Content, input.BranchReason, input.ClientRunID, input.ContentType = replayContinueClick, "continue", "run_continue_order", "continuation"
			input.ParentMessagePublicID = stopped.AssistantMessage.PublicID
			if tc.changeChannel {
				resolver.route.UpstreamID++
			}
			if tc.disableTool {
				input.SelectedToolIDs = nil
			}
			var visible strings.Builder
			service := newService()
			var result *SendMessageResult
			if tc.stream {
				ctx, release, ok := service.AcquireMessageGenerationLifecycle(t.Context())
				if !ok {
					t.Fatal("could not start stream lifecycle")
				}
				defer release()
				result, err = service.StreamMessage(ctx, input, func(delta string) error {
					visible.WriteString(delta)
					return nil
				})
			} else {
				result, err = service.SendMessage(t.Context(), input)
			}
			if (err != nil) != tc.wantError || result == nil {
				t.Fatalf("continue: result=%+v err=%v", result, err)
			}
			if !tc.wantError && (result.AssistantMessage.Status != "success" || result.AssistantMessage.Content != replayFinalText) {
				t.Fatalf("continued answer: %+v", result.AssistantMessage)
			}
			expectedText := replayPartialText
			if tc.hostedOnly {
				expectedText = ""
			}
			if tc.stream && (visible.String() != expectedText || result.AssistantMessage.Content != expectedText || result.AssistantMessage.Status != "interrupted") {
				t.Fatalf("streamed text %q was not retained after failure: %+v", visible.String(), result.AssistantMessage)
			}
			if result.UserMessage.ParentMessageID == nil || *result.UserMessage.ParentMessageID != stopped.AssistantMessage.ID {
				t.Fatalf("continue did not branch from the interrupted answer: %+v", result.UserMessage)
			}
			if len(tool.attempts) != 1 || len(result.MCPToolUsage) != 0 {
				t.Fatalf("continue repeated or charged for completed tool work: executions=%d usage=%+v", len(tool.attempts), result.MCPToolUsage)
			}
			if tc.hostedOnly {
				input.ContentType, input.Content, input.BranchReason, input.ClientRunID = "text", "Do not close any more orders", "default", "run_new_question"
				input.ParentMessagePublicID = result.AssistantMessage.PublicID
				if _, err := newService().SendMessage(t.Context(), input); err != nil {
					t.Fatal(err)
				}
			}
			if tc.followUp {
				input.ContentType = "text"
				input.Content, input.BranchReason, input.ClientRunID = "What was the order number?", "default", "run_followup"
				input.ParentMessagePublicID = result.AssistantMessage.PublicID
				if _, err := newService().SendMessage(t.Context(), input); err != nil {
					t.Fatal(err)
				}
				input.Content, input.BranchReason, input.ClientRunID = replayOriginalQuestion, "retry", "run_retry_from_user"
				input.SourceMessagePublicID = stopped.UserMessage.PublicID
				input.ParentMessagePublicID = ""
				if _, err := newService().SendMessage(t.Context(), input); err != nil {
					t.Fatal(err)
				}
			}
			if len(requests) != len(responses) {
				t.Fatalf("got %d upstream requests, want %d", len(requests), len(responses))
			}
			if tc.hostedOnly || tc.largeReceipt {
				for len(requests) > 1 {
					<-requests
				}
				final, _ := json.Marshal((<-requests).Input)
				if tc.hostedOnly && strings.Count(string(final), input.Content) != 1 {
					t.Fatal("ordinary user instruction lost or duplicated")
				}
				if tc.largeReceipt && (!strings.Contains(string(final), "call_repeat") || !strings.Contains(string(final), "already completed")) {
					t.Fatal("missing paired completion for omitted tool output")
				}
				return
			}
			<-requests // First request produced the tool call.
			assertReplayNativePair(t, <-requests, "test-key-first")
			if tc.changeChannel || tc.disableTool {
				assertReplayPortableHistory(t, <-requests, "test-key-first")
				return
			}
			assertReplayNativePair(t, <-requests, "test-key-first")
			if tc.followUp {
				normal, _ := json.Marshal((<-requests).Input)
				retry, _ := json.Marshal((<-requests).Input)
				for _, evidence := range []string{"opaque-order-reasoning", "closed-order-414", replayFinalText} {
					if strings.Count(string(normal), evidence) != 1 || strings.Contains(string(retry), evidence) {
						t.Fatalf("expected %q exactly once on follow-up and never on retry: follow-up=%s, retry=%s", evidence, normal, retry)
					}
				}
				if strings.Contains(string(normal), replayContinueClick) || !strings.Contains(string(retry), replayOriginalQuestion) {
					t.Fatal("continued the synthetic instruction instead of the original turn")
				}
			}
			credential := "test-key-first"
			if tc.credentialSwap {
				credential = "test-key-second"
				assertReplayNativePair(t, <-requests, credential)
			}
			if tc.portable {
				assertReplayPortableHistory(t, <-requests, credential)
			}
			if len(requests) > 0 {
				repeat := <-requests
				assertReplayToolOutput(t, repeat.Input[len(repeat.Input)-1], "call_repeat")
			}
		})
	}
}

type replayHTTPResponse struct {
	status int
	body   string
	stream bool
}

func replayCompletedResponse(id, items string) replayHTTPResponse {
	return replayHTTPResponse{body: fmt.Sprintf(`{"id":%q,"status":"completed","output":[%s],"usage":{"input_tokens":45,"output_tokens":19}}`, id, items)}
}

type replayHTTPRequest struct {
	Input              []json.RawMessage
	PreviousResponseID string `json:"previous_response_id"`
	Authorization      string `json:"-"`
}

func newNativeReplayUpstream(t *testing.T, responses []replayHTTPResponse) (*httptest.Server, <-chan replayHTTPRequest) {
	t.Helper()
	requests := make(chan replayHTTPRequest, len(responses)+4)
	var requestCount atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/responses" {
			t.Errorf("unexpected upstream request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		request := replayHTTPRequest{Authorization: r.Header.Get("Authorization")}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Errorf("decode upstream request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		index := int(requestCount.Add(1)) - 1
		if index >= len(responses) {
			t.Errorf("unexpected upstream call %d", index+1)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		requests <- request
		response := responses[index]
		contentType := "application/json"
		if response.stream {
			contentType = "text/event-stream"
		}
		w.Header().Set("Content-Type", contentType)
		if response.status != 0 {
			w.WriteHeader(response.status)
		}
		_, _ = io.WriteString(w, response.body)
	}))
	t.Cleanup(server.Close)
	return server, requests
}

func assertReplayNativePair(t *testing.T, request replayHTTPRequest, credential string) {
	t.Helper()
	if request.Authorization != "Bearer "+credential || request.PreviousResponseID != "" {
		t.Fatalf("wrong credential or previous response reference: %+v", request)
	}
	if len(request.Input) < 4 {
		t.Fatalf("missing complete replay: %s", request.Input)
	}
	last := len(request.Input) - 3
	for i, original := range []string{replayReasoning, replayToolCall} {
		var want, got map[string]any
		if err := json.Unmarshal([]byte(original), &want); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(request.Input[last+i], &got); err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("replayed item %d = %s, want %s", i, request.Input[last+i], original)
		}
	}
	assertReplayToolOutput(t, request.Input[last+2], "call_order")

	var prefix strings.Builder
	for _, item := range request.Input[:last] {
		prefix.Write(item)
	}
	text := prefix.String()
	if strings.Count(text, replayOriginalQuestion) != 1 {
		t.Fatalf("replay lost or duplicated the original user request: %s", text)
	}
	for _, duplicate := range []string{replayContinueClick, "closed-order-414", "call_order", "opaque-order-reasoning"} {
		if strings.Contains(text, duplicate) {
			t.Errorf("replay added a duplicate continuation item %q: %s", duplicate, text)
		}
	}
}

func assertReplayToolOutput(t *testing.T, raw json.RawMessage, callID string) {
	t.Helper()
	var item struct {
		Type   string
		CallID string `json:"call_id"`
		Output string
	}
	if err := json.Unmarshal(raw, &item); err != nil || item.Type != "function_call_output" || item.CallID != callID || item.Output != replayToolOutput {
		t.Fatalf("expected original result paired with %s, got %s: %v", callID, raw, err)
	}
}

func assertReplayPortableHistory(t *testing.T, request replayHTTPRequest, credential string) {
	t.Helper()
	if request.Authorization != "Bearer "+credential || request.PreviousResponseID != "" {
		t.Fatalf("wrong credential or previous response reference: %+v", request)
	}
	var text strings.Builder
	for _, raw := range request.Input {
		var item struct {
			Role    string
			Content json.RawMessage
		}
		if err := json.Unmarshal(raw, &item); err != nil || item.Role == "" {
			t.Fatalf("portable retry sent a native item: %s (%v)", raw, err)
		}
		text.WriteString(continuationWireText(t, item.Content))
	}
	for _, value := range []string{replayOriginalQuestion, replayContinueClick, "closed-order-414"} {
		if strings.Count(text.String(), value) != 1 {
			t.Errorf("expected portable retry to contain %q once: %s", value, text.String())
		}
	}
	for _, private := range []string{"opaque-order-reasoning", "call_order", "close_order", "fc_order"} {
		if strings.Contains(text.String(), private) {
			t.Errorf("portable handoff leaked %q into text", private)
		}
	}
}

func newNativeReplayConversation(t *testing.T) (*persistenceconversation.Repo, models.Conversation) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "continuation.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	// Match the SQLite deployment's single-writer pool. Usage is persisted
	// concurrently with the next request even on the local HTTP fixture.
	sqlDB.SetMaxOpenConns(1)
	if err := db.AutoMigrate(&models.Conversation{}, &models.ConversationShare{}, &models.Message{}, &models.AssistantReplayStep{}, &models.Attachment{}, &models.FileObject{},
		&models.UserSetting{}, &models.ConversationRun{}, &models.ChatRunEvent{}, &models.ChatContextRecord{}); err != nil {
		t.Fatal(err)
	}
	conv := models.Conversation{UserID: 7, PublicID: "order-conversation", SessionKey: "order-conversation",
		Title: "Orders", LabelsManuallyManaged: true, Model: "order-model", Status: "active",
	}
	if err := db.Create(&conv).Error; err != nil {
		t.Fatal(err)
	}
	return persistenceconversation.NewRepo(db), conv
}

type nativeReplayRouteResolver struct{ route channel.ResolvedRoute }

func (r *nativeReplayRouteResolver) ResolveRoute(_ context.Context, input channel.ResolveRouteInput) (*channel.ResolvedRoute, error) {
	route := r.route
	for _, excluded := range input.ExcludedCredentials {
		if excluded == route.Binding().Credential() {
			route.APIKey, route.CredentialFingerprint = "test-key-second", "test-credential-second"
		}
	}
	return &route, nil
}

func (*nativeReplayRouteResolver) MarkRouteFailure(context.Context, *channel.ResolvedRoute, error) {}
func (*nativeReplayRouteResolver) MarkRouteSuccess(context.Context, *channel.ResolvedRoute)        {}

type nativeReplayToolCatalog struct{}

func (nativeReplayToolCatalog) ListToolsByIDs(context.Context, []uint) ([]domainmcp.Tool, error) {
	return []domainmcp.Tool{{ID: 9, ServerID: 11, Name: "close_order", Status: "active",
		InputSchemaJSON: `{"type":"object","properties":{"order_id":{"type":"integer"}},"required":["order_id"]}`,
	}}, nil
}

func (nativeReplayToolCatalog) ListServers(context.Context) ([]domainmcp.Server, error) {
	return nil, nil
}

func (nativeReplayToolCatalog) GetServer(context.Context, uint) (*domainmcp.Server, error) {
	return &domainmcp.Server{ID: 11, Name: "Orders", Status: "active", BaseURL: "https://tools.example.com/mcp"}, nil
}
