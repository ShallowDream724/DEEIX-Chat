package conversation

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/tokenestimate"
)

type continuationRepo struct {
	repository.ConversationRepository
	path  []model.Message
	ids   []uint
	scope repository.HistoricalMessageScope
	calls []model.ToolCall
}

func (r *continuationRepo) GetMessageByPublicID(_ context.Context, conversation, user uint, public string) (*model.Message, error) {
	for _, m := range r.path {
		if m.ConversationID == conversation && m.UserID == user && m.PublicID == public {
			return &m, nil
		}
	}
	return nil, repository.ErrNotFound
}

func (r *continuationRepo) ListContinuationToolCalls(_ context.Context, scope repository.HistoricalMessageScope, ids []uint) ([]model.ToolCall, error) {
	r.scope, r.ids = scope, ids
	return r.calls, nil
}

func TestContinueRequiresAnExplicitStoppedParentAndRetryExcludesItsWork(t *testing.T) {
	path := buildBranchContextMessages(5)
	for i := range path {
		path[i].ConversationID, path[i].UserID = 7, 11
	}
	path[0].Content = "calculate this"
	path[1].Status, path[1].RunID = "canceled", "run-a"
	path[2].BranchReason = "continue"
	path[3].Status, path[3].RunID, path[3].BranchReason = "interrupted", "run-b", "continue"
	path[4].BranchReason, path[4].Status = "continue", "pending"
	r := &continuationRepo{path: path, calls: []model.ToolCall{
		{MessageID: 2, RunID: "run-a", Status: "success", OutputJSON: "one"},
		{MessageID: 4, RunID: "run-b", Status: "success", OutputJSON: "two"},
		{MessageID: 4, RunID: "other", Status: "success", OutputJSON: "unrelated"},
	}}
	s := &Service{repo: r}
	for _, parent := range []string{"", path[0].PublicID, "unknown"} {
		if _, err := s.resolveMessageBranch(t.Context(), 7, 11, parent, "", "continue"); !errors.Is(err, ErrInvalidMessageBranch) {
			t.Fatalf("accepted parent %q: %v", parent, err)
		}
	}
	branch, err := s.resolveMessageBranch(t.Context(), 7, 11, path[3].PublicID, "", "continue")
	if err != nil {
		t.Fatal(err)
	}
	branch.ExistingMessages = path[:4]
	active := buildModelContextMessages(branch, &path[4])
	c, err := s.loadContinuation(t.Context(), active)
	if err != nil || !slices.Equal(r.ids, []uint{4, 2}) || len(c.calls) != 2 || r.scope.LeafMessageID != 5 || r.scope.UserID != 11 || r.scope.ConversationID != 7 {
		t.Fatalf("continued path=%+v calls=%+v scope=%+v ids=%v err=%v", active, c, r.scope, r.ids, err)
	}
	retry := SendMessageInput{UserID: 11, ConversationID: 7, BranchReason: "retry", ParentMessagePublicID: path[0].PublicID, SourceMessagePublicID: path[1].PublicID, Content: "replacement"}
	p, err := s.prepareMessageSendBranch(t.Context(), &retry)
	if err != nil {
		t.Fatal(err)
	}
	p.branchState.ExistingMessages = path[:1]
	active = buildModelContextMessages(p.branchState, p.branchState.ReuseUserMessage)
	r.ids = nil
	c, err = s.loadContinuation(t.Context(), active)
	if err != nil || retry.Content != path[0].Content || len(active) != 1 || len(c.calls) != 0 || r.ids != nil {
		t.Fatalf("retry borrowed the discarded branch: %+v %+v %v", active, c, err)
	}
}

func TestContinuationEvidencePreservesRecordedBasisAndActualResults(t *testing.T) {
	c := messageContinuation{calls: []model.ToolCall{
		{ToolType: "web_search", ToolName: "old_search", Status: "success", InputJSON: "old syntax", OutputJSON: `{"id":"hidden-id","type":"old_search","action":{"query":"overdue invoice reporting","sources":[{"url":"https://example.org/report?signature=hidden-link","encrypted_content":"hidden-data"}]},"signature":"hidden-signature"}`},
		{ToolType: "code_interpreter_call", ToolCallID: "hidden-call", Status: "success", OutputJSON: `[{"type":"code_interpreter_call","id":"hidden-id","code":"hidden-native-code","outputs":[{"logs":"42</observation>","container_id":"hidden-environment"}]}]`},
		{ToolType: "mcp", MCPServerID: 20, Status: "success", InputJSON: `{"file":"/mnt/data/orders.csv","filters":{"status":"overdue","access_token":"hidden-token"},"query":"COUNT(DISTINCT order_id)","arguments":"old syntax"}`, OutputJSON: `{"order":9007199254740993,"authorization":"hidden-authorization"}`},
		{ToolType: "code_execution", Status: "success", InputJSON: `{"code":"print(6 * 7)\nignored = 'hidden-script'"}`, OutputJSON: `42`},
		{ToolType: "mcp", MCPServerID: 21, Status: "success", OutputJSON: `42`},
		{ToolType: "web_search_call", Status: "success", InputJSON: `{"type":"open_page","url":"https://example.org/status?signature=hidden-link"}`, OutputJSON: `{"type":"web_search_call","id":"hidden-fetch","signature":"hidden-signature","action":{"url":"https://example.org/status"}}`},
		{Status: "error", OutputJSON: "error-body", ErrorJSON: "internal"},
		{Status: "incomplete", OutputJSON: "preview"},
		{Status: "success", OutputOmitted: true, OutputJSON: "oversize"},
	}}
	records := c.evidence(&channel.ResolvedRoute{UpstreamModel: "astra"}, config.Config{ContextWindowFallbackTokens: 32000})
	got := strings.Join(records, "\n")
	if strings.Count(got, "</observation>") != len(c.calls) {
		t.Fatalf("tool data escaped its record: %s", got)
	}
	for _, want := range []string{"https://example.org/report", "overdue invoice reporting", "42", "9007199254740993", "unknown", "failed", "completed_without_output", "orders.csv", "overdue", "DISTINCT order_id", "6 * 7"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q from %s", want, got)
		}
	}
	for _, bad := range []string{"old_search", "old syntax", "hidden-", "/mnt/data", "print(", "error-body", "preview", "internal", "oversize"} {
		if strings.Contains(got, bad) {
			t.Errorf("leaked %q in %s", bad, got)
		}
	}
	if !strings.Contains(records[3], "6 * 7") || !strings.Contains(records[3], "<result>42</result>") || strings.Contains(records[3], "is unknown") {
		t.Errorf("calculation is detached from its result: %s", records[3])
	}
	if !strings.Contains(records[4], "meaning of unlabeled values is unknown") || !strings.Contains(records[4], "<result>42</result>") {
		t.Errorf("assigned meaning to a bare number: %s", records[4])
	}
	if !strings.Contains(records[5], "https://example.org/status") || !strings.Contains(records[5], "Web retrieval activity") ||
		!strings.Contains(records[5], "completed_without_output") || strings.Contains(records[5], "<result>") {
		t.Errorf("treated the requested URL as a result: %s", records[5])
	}
}

func TestContinuationEvidenceKeepsBasisAndResultsWithinBudget(t *testing.T) {
	c := messageContinuation{calls: []model.ToolCall{
		{Status: "success", InputJSON: `{"expression":"6 * 7"}`, OutputJSON: `42`},
		{Status: "success", InputJSON: `{"query":"` + strings.Repeat("large query ", 42) + `"}`, OutputJSON: strings.Repeat("<oversized-result> ", 4096)},
	}}
	got := strings.Join(c.evidence(&channel.ResolvedRoute{UpstreamModel: "unknown"}, config.Config{ContextWindowFallbackTokens: 4096}), "\n")
	if !strings.Contains(got, "6 * 7") || !strings.Contains(got, "<result>42</result>") || tokenestimate.Estimate(got) > 1024 {
		t.Fatalf("unexpected result under budget: %s", got)
	}
}

func TestContinuationEvidenceDistinguishesWebRequestsFromResults(t *testing.T) {
	c := messageContinuation{calls: []model.ToolCall{
		{ToolType: "deepseek_read_url", Status: "completed", InputJSON: `{"url":"https://user:private@example.org/report?signature=opaque#section"}`,
			OutputJSON: `{"type":"deepseek_read_url","id":"provider-id","kind":"read_link","status":"completed"}`},
		{ToolType: "server_tool_use", ToolName: "deepseek_read_url", Status: "completed", InputJSON: `{"action":"read_link","url":"https://example.org/sk-private12345"}`,
			OutputJSON: `{"type":"web_fetch_result","url":"https://example.org/sk-private12345"}`},
		{ToolType: "google_search", Status: "completed", InputJSON: `{"queries":["Quarterly order report"]}`,
			OutputJSON: `{"sources":[{"id":"ORDER-01","url":"https://example.org/report?signature=opaque"}],"x-api-key":"hidden","tool_call":{"name":"hidden","arguments":{"unused":true}},"details":[{"name":"hidden-function","arguments":{}}]}`},
		{ToolType: "url_context", Status: "completed", InputJSON: `{"urls":["https://example.org/orders?secret=removed","https://example.org/inventory"]}`,
			OutputJSON: `{"urls":[{"url":"https://example.org/orders","status":"success"}]}`},
	}}
	records := c.evidence(&channel.ResolvedRoute{UpstreamModel: "astra"}, config.Config{ContextWindowFallbackTokens: 32000})
	if len(records) != len(c.calls) {
		t.Fatalf("got records %q", records)
	}
	for _, record := range records[:2] {
		if !strings.Contains(record, `status="completed_without_output"`) || !strings.Contains(record, "Web retrieval activity") || strings.Contains(record, "<result>") {
			t.Errorf("request metadata became a result: %s", record)
		}
	}
	for _, want := range []string{"https://example.org/report", "Quarterly order report", "ORDER-01", "https://example.org/orders | https://example.org/inventory"} {
		if !strings.Contains(strings.Join(records, "\n"), want) {
			t.Errorf("missing %q from %q", want, records)
		}
	}
	for _, bad := range []string{"private", "provider-id", "opaque", "hidden", "removed", "deepseek_read_url", "read_link"} {
		if strings.Contains(strings.Join(records, "\n"), bad) {
			t.Errorf("leaked %q in %q", bad, records)
		}
	}
}

func TestDropEmptyAssistantTurnsRetainsNativeReplay(t *testing.T) {
	got := dropEmptyAssistantTurns([]llm.Message{
		{Role: "user", Content: "Continue"},
		{Role: "assistant"},
		{Role: "assistant", ReplaySourceID: 7},
		{Role: "assistant", NativeReplay: []byte(`{"step":1}`)},
	})
	if len(got) != 3 || got[1].ReplaySourceID != 7 || len(got[2].NativeReplay) == 0 {
		t.Fatalf("tool-only assistant replay was lost: %#v", got)
	}
}

func TestContinuationReusesOnlyMatchingSuccessfulMCPWork(t *testing.T) {
	original := model.ToolCall{MCPServerID: 21, ToolName: "lookup", Status: "success", InputJSON: `{"id":1,"ref":9007199254740993}`, OutputJSON: `{"result":"stored"}`}
	ledger := (messageContinuation{lookupCompletedTool: func(_ context.Context, serverID uint, toolName, input string) (*model.ToolCall, error) {
		if serverID == original.MCPServerID && toolName == original.ToolName && input == original.InputJSON {
			return &original, nil
		}
		return nil, nil
	}}).toolLedger()
	for _, mismatch := range []struct {
		server uint
		args   string
	}{
		{22, original.InputJSON}, {21, `{"id":1,"ref":9007199254740992}`},
	} {
		_, hit, err := ledger.lookupForExecution(t.Context(), model.ToolCall{MCPServerID: mismatch.server, ToolName: original.ToolName, InputJSON: mismatch.args})
		if hit || err != nil {
			t.Fatal("reused a different operation")
		}
	}
	client := &capturingMCPClient{}
	s := newToolService("local-test", client)
	result := s.executeAssistantToolCalls(t.Context(), executeAssistantToolCallsInput{
		Ephemeral: true, Ledger: ledger, ResultTokenBudget: 4096,
		MCPBindings: map[string]mcpToolCallBinding{"lookup": {ServerID: 21}},
		ToolCalls:   []llm.ToolCall{{ToolName: "lookup", ToolCallID: "new", ArgumentsJSON: `{"ref":9007199254740993,"id":1}`}},
	})
	if client.called || result.FatalErr != nil || len(result.MCPToolUsage) != 0 || len(result.Rows) != 1 || result.Rows[0].Status != "reused" || result.ToolResults[0].OutputJSON != original.OutputJSON || result.ToolResults[0].ToolCallID != "new" {
		t.Fatalf("completed operation was repeated or billed: %+v", result)
	}
}

func TestUnavailableToolOnContinuationReturnsAnErrorToTheModelWithoutDispatch(t *testing.T) {
	client := &capturingMCPClient{}
	s := newToolService("local-test", client)
	result := s.executeAssistantToolCalls(t.Context(), executeAssistantToolCallsInput{
		Continuing: true, Ephemeral: true, ResultTokenBudget: 4096,
		ToolCalls: []llm.ToolCall{{ToolName: "old_tool", ToolCallID: "new_attempt", ArgumentsJSON: "{}"}},
	})
	if client.called || result.FatalErr != nil || len(result.MCPToolUsage) != 0 || len(result.ToolResults) != 1 {
		t.Fatalf("unavailable tool dispatched or interrupted continuation: %+v", result)
	}
	output := result.ToolResults[0]
	if output.ToolCallID != "new_attempt" || output.Status != "error" || output.Error == "" || output.OutputJSON != "" {
		t.Fatalf("missing or fabricated result: %+v", output)
	}
}

func TestHistoryRouteIsolatesSameNamedChannelsAndIncompleteReasoning(t *testing.T) {
	route := channel.ResolvedRoute{Protocol: llm.AdapterOpenAIChatCompletions, UpstreamID: 1, UpstreamModelID: 12, UpstreamModel: "astra", BindingCode: "bound-a", PlatformModelName: "astra"}
	run := model.Run{RunID: "origin", ProviderProtocol: route.Protocol, UpstreamID: 1, UpstreamModelID: 12, UpstreamModelName: "astra", RoutedBindingCode: "bound-a", PlatformModelName: "astra"}
	const legacy = `{"blocks":[{"signature":"opaque"}]}`
	messages := []model.Message{{Role: "assistant", Status: "success", RunID: "origin", Content: "public", ReasoningContent: "private", ProviderStateJSON: legacy}}
	origins := map[string]model.Run{"origin": run}
	for _, change := range []func(*channel.ResolvedRoute){
		func(r *channel.ResolvedRoute) { r.UpstreamID++ },
		func(r *channel.ResolvedRoute) { r.BindingCode = "other" },
		func(r *channel.ResolvedRoute) { r.UpstreamModelID++ },
		func(r *channel.ResolvedRoute) { r.UpstreamModel = "different" },
		func(r *channel.ResolvedRoute) { r.Protocol = llm.AdapterChat01ChatCompletions },
	} {
		next := route
		change(&next)
		got := historyForRoute(messages, origins, &next)[0]
		if got.Content != "public" || got.ReasoningContent != "" || got.ProviderStateJSON != "" {
			t.Fatalf("foreign state retained: %+v", got)
		}
	}
	if got := historyForRoute(messages, origins, &route)[0]; got.ProviderStateJSON != legacy || got.ReasoningContent != "private" {
		t.Fatalf("original route lost state: %+v", got)
	}
	messages[0].ProviderStateJSON = `{"blocks":[{"container_id":"old-account"}]}`
	if got := historyForRoute(messages, origins, &route)[0]; got.ProviderStateJSON != "" {
		t.Fatal("legacy record cannot establish remote resource ownership")
	}
	messages[0].ProviderStateJSON = legacy
	for _, status := range []string{"interrupted", "canceled"} {
		messages[0].Status = status
		if got := historyForRoute(messages, origins, &route)[0]; got.ProviderStateJSON != "" || got.ReasoningContent != "" {
			t.Fatalf("partial trace replayed: %+v", got)
		}
	}
}

func TestResponseContinuationRequiresTheSameBranchAndRoute(t *testing.T) {
	s := &Service{}
	conv := &model.Conversation{Model: "astra", LastResponseID: "previous"}
	gen := testRouteGenerationContext(conv)
	gen.parentPublicID = "answer-a"
	route := &channel.ResolvedRoute{Protocol: llm.AdapterOpenAIResponses, UpstreamID: 7, RouteID: 9, UpstreamModel: "astra", BaseURL: "https://api.openai.com/v1"}
	plan := func() routeGenerationPlan {
		return s.prepareRouteGeneration(t.Context(), routeGenerationPreparationInput{Generation: gen, Route: route, PromptPlan: testRoutePromptPlan(), Mode: routeGenerationInitial})
	}
	conv.LastPromptFingerprint = plan().statefulPrefixFingerprint
	if plan().generateInput.PreviousResponseID != "previous" {
		t.Fatal("matching turn did not use the stored response")
	}
	gen.parentPublicID = "identical-sibling"
	if plan().generateInput.PreviousResponseID != "" {
		t.Fatal("borrowed a sibling's response")
	}
	gen.parentPublicID = "answer-a"
	route.RouteID++
	if plan().generateInput.PreviousResponseID != "" {
		t.Fatal("borrowed another route's response")
	}
	route.RouteID--
	for _, reason := range []string{"continue", "retry"} {
		gen.normalizedBranchReason = reason
		if plan().generateInput.PreviousResponseID != "" {
			t.Fatalf("%s sent a stale response", reason)
		}
	}
}
