package conversation

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestCameraQuestionDefaultOrExplicitAlternative(t *testing.T) {
	allowed := []CameraQuestionMode{{ID: "advanced", Model: "vision-reasoning"}}
	if selected, confirm := chooseCameraMode(allowed, "", "standard"); !confirm || selected != allowed[0] {
		t.Fatalf("only alternative must be selectable: %+v %v", selected, confirm)
	}
	if selected, confirm := chooseCameraMode(allowed, "advanced", "standard"); confirm || selected != allowed[0] {
		t.Fatalf("authorized recent mode: %+v %v", selected, confirm)
	}
}

type cameraTestCatalog struct {
	nativeReadinessRoutes
	models []channel.ModelView
}

func (c *cameraTestCatalog) ListActiveModels(context.Context, uint) ([]channel.ModelView, error) {
	return c.models, nil
}

func TestCameraQuestionModeAndAttachmentScope(t *testing.T) {
	service := &Service{cfg: config.NewRuntime(config.Config{CameraExplanationStandardModel: "new"})}
	old := &model.Conversation{Model: "old", CameraMode: "standard", CameraQuestionKey: "bound", MessageCount: 2}
	if err := service.PrepareCameraMessage(t.Context(), old, &SendMessageInput{PlatformModelName: "old"}); !errors.Is(err, ErrCameraModeUnavailable) {
		t.Fatal(err)
	}
	catalog := &cameraTestCatalog{models: []channel.ModelView{{PlatformModelName: "new", KindsJSON: `["chat"]`}}}
	service.routeResolver = catalog
	quote, ok := cameraModelQuote(catalog.models, "new", "standard", config.CameraModeOptions{})
	if !ok {
		t.Fatal("missing catalog quote")
	}
	for _, stale := range []string{"", "old-price"} {
		if err := service.PrepareCameraMessage(t.Context(), old, &SendMessageInput{CameraMode: "standard", PlatformModelName: "new", CameraQuote: stale}); !errors.Is(err, ErrCameraModeUnavailable) {
			t.Fatal("accepted missing/stale quote", err)
		}
	}
	if err := service.PrepareCameraMessage(t.Context(), old, &SendMessageInput{CameraMode: "standard", PlatformModelName: "new", CameraQuote: quote.Quote}); err != nil {
		t.Fatal(err)
	}
	catalog.models[0].Pricing = &billing.PublicModelPricing{OutputUSDPerMTokens: 7}
	if err := service.PrepareCameraMessage(t.Context(), old, &SendMessageInput{CameraMode: "standard", PlatformModelName: "new", CameraQuote: quote.Quote}); !errors.Is(err, ErrCameraModeUnavailable) {
		t.Fatal("accepted a price from before the catalog changed", err)
	}
	updated, ok := cameraModelQuote(catalog.models, "new", "standard", config.CameraModeOptions{})
	if !ok || updated.Quote == quote.Quote || updated.Pricing.OutputUSDPerMTokens != 7 {
		t.Fatalf("returned inconsistent new quote: %+v", updated)
	}
	ordinary := &model.Conversation{}
	if err := service.PrepareCameraMessage(t.Context(), ordinary, &SendMessageInput{CameraMode: "advanced"}); !errors.Is(err, ErrCameraModeUnavailable) {
		t.Fatal(err)
	}
	for _, key := range []string{cameraQuestionKey(2, "p", "q", "a"), cameraQuestionKey(1, "p", "q", "b")} {
		if key == cameraQuestionKey(1, "p", "q", "a") {
			t.Fatal("mixed account or crop")
		}
	}
	refs := []conversationImageRef{{0, "crop"}, {0, "overview"}, {2, "older"}, {4, "recent"}, {6, "same"}}
	want := []conversationImageRef{{0, "crop"}, {4, "recent"}}
	if got := selectCameraHistoryImages(refs, []AttachmentInput{{FileID: "same"}}, 3); !reflect.DeepEqual(got, want) {
		t.Fatal(got)
	}
}

func TestCameraQuestionWithholdsToolPreamblesAndPrivateReasoning(t *testing.T) {
	cases := []struct {
		out  llm.GenerateOutput
		want string
	}{
		{llm.GenerateOutput{Text: "Going to search", ToolCalls: []llm.ToolCall{{ToolName: "search"}}}, ""},
		{llm.GenerateOutput{Text: "draft", FinalAnswer: "The answer is 4."}, "The answer is 4."},
		{llm.GenerateOutput{Text: "<think>private</think>answer"}, "answer"},
		{llm.GenerateOutput{Text: "no", ResponseRefused: true}, ""},
		{llm.GenerateOutput{Text: "checking a reference", ProcessOrder: []llm.ProcessItemReference{{AssistantText: "checking a reference"}}, ResponseCompleted: true}, ""},
	}
	for _, c := range cases {
		if got := cameraFinalText(&c.out); got != c.want {
			t.Fatalf("got %q, want %q", got, c.want)
		}
	}
	recorder := &messageTraceRecorder{cameraPublicOnly: true}
	recorder.appendUpstreamReasoning("content_text", "private", nil)
	recorder.stageToolPreamble("searching")
	if recorder.upstreamThink != nil || len(recorder.toolPreambles) > 0 {
		t.Fatal("published private content")
	}
}

func TestCameraQuestionAnnotatesOnlyBoundPhotosWithoutChangingUserText(t *testing.T) {
	conversation := &model.Conversation{PublicID: "id", CameraQuestionKey: "bound"}
	message := model.Message{Role: "user", RunID: "run_id", Content: "请讲解这道题。", Attachments: `[{"file_id":"target"},{"file_id":"page"}]`}
	refs := cameraEvidence(conversation, []model.Message{message}, nil)
	original := []llm.ContentPart{{Kind: "text", Text: message.Content}, {Kind: "image", SourceFileIDs: []string{"target"}}, {Kind: "image", SourceFileIDs: []string{"extra"}}}
	messages := []llm.Message{{Role: "user", Parts: original}}
	annotateCameraEvidence(messages, refs)
	if len(messages[0].Parts) != 4 || messages[0].Parts[1].Text != refs["target"] || messages[0].Parts[2].Kind != "image" || messages[0].Parts[3].SourceFileIDs[0] != "extra" || message.Content != "请讲解这道题。" {
		t.Fatalf("misbound evidence: %+v", messages)
	}
}

type cameraStreamFixture struct {
	temporaryLLMGatewayStub
	events []llm.GenerateStreamEvent
	output llm.GenerateOutput
}

func (g *cameraStreamFixture) GenerateStream(_ context.Context, _ llm.RouteConfig, _ llm.GenerateInput, publish func(llm.GenerateStreamEvent) error) (*llm.GenerateOutput, error) {
	for _, event := range g.events {
		if err := publish(event); err != nil {
			return nil, err
		}
	}
	return &g.output, nil
}

func TestCameraQuestionStreamsOnlyFinalAnswerAndDetectsTruncation(t *testing.T) {
	for _, completed := range []bool{true, false} {
		gateway := &cameraStreamFixture{events: []llm.GenerateStreamEvent{{Delta: "checking a reference"}, {ToolPreamble: "checking a reference"}, {Delta: "four", FinalAnswer: true}}, output: llm.GenerateOutput{Text: "four!", FinalAnswer: "four!", ResponseCompleted: completed}}
		var chunks []string
		runner := &messageGenerationRunner{service: &Service{llmClient: gateway}, input: SendMessageInput{CameraMode: "standard"}, preferStream: true, onDelta: func(delta string) error { chunks = append(chunks, delta); return nil }, maxLLMCalls: 2, usage: &messageUsageAccumulator{}, routeConfig: llm.RouteConfig{Protocol: llm.AdapterOpenAIResponses}}
		out, err := runner.generate(t.Context(), llm.GenerateInput{}, nil)
		if completed {
			if err != nil || out.Text != "four!" || !reflect.DeepEqual(chunks, []string{"four", "!"}) {
				t.Fatalf("completed: chunks=%q out=%+v err=%v", chunks, out, err)
			}
		} else if !errors.Is(err, ErrMessageGenerationInterrupted) || !reflect.DeepEqual(chunks, []string{"four"}) {
			t.Fatalf("interrupted: chunks=%q err=%v", chunks, err)
		}
	}
}

func TestCameraQuestionRejectsUnknownVisionAndMissingSearch(t *testing.T) {
	service := &Service{}
	cfg := config.Config{CameraExplanationStandardModel: "example"}
	route := &channel.ResolvedRoute{PlatformModelName: "example", Protocol: llm.AdapterOpenAIResponses}
	input := SendMessageInput{CameraMode: "standard"}
	for _, modalities := range [][]string{nil, {"text"}, {"text", "image"}} {
		route.CatalogInputModalities = modalities
		if _, err := service.configureCameraRoute(t.Context(), cfg, route, input); !errors.Is(err, ErrCameraModeUnavailable) {
			t.Fatalf("unsupported mode: %v", err)
		}
	}
}
