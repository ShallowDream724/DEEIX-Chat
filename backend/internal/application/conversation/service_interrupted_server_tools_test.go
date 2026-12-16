package conversation

import (
	"context"
	"errors"
	"testing"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

type interruptedToolGateway struct {
	temporaryLLMGatewayStub
	stream func(func(llm.GenerateStreamEvent) error) (*llm.GenerateOutput, error)
}

func (g interruptedToolGateway) GenerateStream(_ context.Context, _ llm.RouteConfig, _ llm.GenerateInput, emit func(llm.GenerateStreamEvent) error) (*llm.GenerateOutput, error) {
	return g.stream(emit)
}

type interruptedToolRepository struct {
	toolArtifactCaptureRepository
	completion repository.AssistantMessageCompletionUpdate
}

func (*interruptedToolRepository) UpdateMessageUsage(context.Context, uint, repository.MessageUsageUpdate) error {
	return nil
}

func (*interruptedToolRepository) UpdateMessageState(context.Context, uint, string, string, string) error {
	return nil
}

func (r *interruptedToolRepository) UpdateAssistantMessageCompletion(_ context.Context, _ uint, completion repository.AssistantMessageCompletionUpdate) error {
	r.completion = completion
	return nil
}

func TestInterruptedNativeToolOnlyGenerationPersistsConfirmedEvidence(t *testing.T) {
	for _, tc := range []struct {
		name, status string
		err          error
	}{
		{name: "upstream error", status: "interrupted", err: llm.MarkRequestAccepted(errors.New("stream lost"))},
		{name: "user stop", status: "canceled", err: ErrMessageGenerationCanceled},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := &interruptedToolRepository{}
			script := llm.ToolCall{ToolCallID: "ci_1", ToolType: "code_interpreter_call", ToolName: "code_interpreter", Status: "running", ArgumentsJSON: `{"code":"print(6 * 7)"}`, OutputJSON: `{"preview":"partial"}`}
			gateway := interruptedToolGateway{stream: func(emit func(llm.GenerateStreamEvent) error) (*llm.GenerateOutput, error) {
				if err := emit(llm.GenerateStreamEvent{ServerToolCall: &script}); err != nil {
					return nil, err
				}
				completed := script
				completed.Status = "completed"
				completed.ArgumentsJSON = ""
				completed.OutputJSON = `[{"type":"logs","logs":"42"}]`
				if err := emit(llm.GenerateStreamEvent{ServerToolCall: &completed}); err != nil {
					return nil, err
				}
				pending := llm.ToolCall{ToolCallID: "ci_2", ToolType: "code_interpreter_call", ToolName: "code_interpreter", OutputJSON: `{"preview":"not final"}`}
				if err := emit(llm.GenerateStreamEvent{ServerToolCall: &pending}); err != nil {
					return nil, err
				}
				local := llm.ToolCall{ToolCallID: "local_1", ToolType: "function", ToolName: "local_tool", Status: "requested"}
				if err := emit(llm.GenerateStreamEvent{ServerToolCall: &local}); err != nil {
					return nil, err
				}
				if errors.Is(tc.err, ErrMessageGenerationCanceled) {
					return nil, tc.err
				}
				// Some adapters return the latest parsed snapshots as well as
				// callbacks. Even a stale snapshot must not duplicate a call.
				return &llm.GenerateOutput{ServerToolCalls: []llm.ToolCall{script, pending}}, tc.err
			}}
			service := &Service{llmClient: &gateway, repo: repo, generationStreams: &generationStreamRegistry{}}
			runner := &messageGenerationRunner{service: service, runID: "run_1", preferStream: true, onDelta: func(string) error { return nil }, maxLLMCalls: 3, usage: &messageUsageAccumulator{}, routeConfig: llm.RouteConfig{Protocol: llm.AdapterOpenAIResponses}}
			_, err := runner.generate(context.Background(), llm.GenerateInput{}, nil)
			if !errors.Is(err, tc.err) || runner.llmRequestCount != 1 || runner.completedLLMCallCount != 0 || !runner.attemptHadSideEffect || runner.nativeToolUsage != nil {
				t.Fatalf("interrupted tool stream changed call accounting or retried: err=%v runner=%+v", err, runner)
			}
			result := service.persistInterruptedMessageGeneration(context.Background(), persistInterruptedMessageGenerationInput{
				SendInput: SendMessageInput{ConversationID: 7, UserID: 11}, UserMessage: &model.Message{ID: 13}, AssistantMessage: &model.Message{ID: 14, RunID: runner.runID}, Error: err, ToolCallRows: runner.interruptedNativeToolRows,
			})
			if result == nil || repo.completion.Status != tc.status || repo.completion.Content != "" {
				t.Fatalf("tool-only run was not retained with status %q: %#v", tc.status, result)
			}
			if len(repo.toolCalls) != 2 || repo.toolCalls[0].Status != "success" || repo.toolCalls[0].InputJSON != script.ArgumentsJSON || repo.toolCalls[1].Status != "incomplete" || repo.toolCalls[1].OutputJSON != "" {
				t.Fatalf("unexpected stored tools: %+v", repo.toolCalls)
			}
			if len(repo.artifacts) != 1 || repo.artifacts[0].SourceID != "ci_1" || repo.artifacts[0].Content != `[{"type":"logs","logs":"42"}]` || repo.artifacts[0].MessageID != 14 {
				t.Fatalf("unexpected stored evidence: %+v", repo.artifacts)
			}
		})
	}
}
