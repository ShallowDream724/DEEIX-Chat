package conversation

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/tokenestimate"
)

func TestNormalizedAnswerPreservesThinkTagExamples(t *testing.T) {
	text := "Explain the literal tag <think>sample text</think> in this example."
	output := &llm.GenerateOutput{ContentNormalized: true, Text: text}
	recorder := &messageTraceRecorder{cfg: config.Config{ProcessTraceEnabled: true}, ephemeral: true, assistant: &model.Message{RunID: "run"}}
	if got := syncUpstreamOutputThinking(recorder, output); got != text {
		t.Fatalf("normalized answer reclassified: %q", got)
	}
	if got := outputReasoningContent(output); got != "" {
		t.Fatalf("tutorial counted as reasoning: %q", got)
	}
	if recorder.upstreamThink != nil {
		t.Fatal("tutorial produced a fake reasoning event")
	}
}

type normalizedAnswerGateway struct {
	temporaryLLMGatewayStub
	chunks []string
}

func (g *normalizedAnswerGateway) GenerateStream(_ context.Context, _ llm.RouteConfig, _ llm.GenerateInput, onEvent func(llm.GenerateStreamEvent) error) (*llm.GenerateOutput, error) {
	text := ""
	for _, chunk := range g.chunks {
		text += chunk
		if err := onEvent(llm.GenerateStreamEvent{Delta: chunk, ContentNormalized: true}); err != nil {
			return nil, err
		}
	}
	return &llm.GenerateOutput{Text: text, ContentNormalized: true}, nil
}

func TestNormalizedStreamBypassesGenericThinkingTagRouter(t *testing.T) {
	text := "Tutorial: <think>literal example</think> remains visible."
	gateway := &normalizedAnswerGateway{chunks: []string{"Tutorial: <thi", "nk>literal example</th", "ink> remains visible."}}
	received := ""
	recorder := &messageTraceRecorder{cfg: config.Config{ProcessTraceEnabled: true}, ephemeral: true, assistant: &model.Message{RunID: "run"}}
	runner := &messageGenerationRunner{service: &Service{llmClient: gateway}, traceRecorder: recorder, preferStream: true, onDelta: func(delta string) error { received += delta; return nil }, maxLLMCalls: 1, usage: &messageUsageAccumulator{}, routeConfig: llm.RouteConfig{Protocol: llm.AdapterChat01ChatCompletions}}
	output, err := runner.generate(t.Context(), llm.GenerateInput{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if received != text || output.Text != text || recorder.upstreamThink != nil {
		t.Fatalf("normalized stream reclassified: received=%q output=%q think=%#v", received, output.Text, recorder.upstreamThink)
	}
}

func TestReasoningSegmentsReconcileToTheirOwnStreamedItems(t *testing.T) {
	recorder := &messageTraceRecorder{cfg: config.Config{ProcessTraceEnabled: true}, ephemeral: true, assistant: &model.Message{RunID: "run"}}
	recorder.appendUpstreamReasoning(messageTraceThinkKindContent, "first", reasoningPayload(&llm.ReasoningDelta{ItemID: "block_first", Kind: "text"}))
	recorder.completeUpstreamThink()
	firstID := recorder.upstreamThink.eventID
	recorder.appendUpstreamReasoning(messageTraceThinkKindContent, "second", reasoningPayload(&llm.ReasoningDelta{ItemID: "block_second", Kind: "text"}))
	recorder.completeUpstreamThink()
	secondID := recorder.upstreamThink.eventID
	output := &llm.GenerateOutput{ContentNormalized: true, Text: "answer", Reasoning: &llm.ReasoningOutput{Text: "first finalsecond final", Segments: []llm.ReasoningOutput{{ItemID: "block_first", Text: "first final"}, {ItemID: "block_second", Text: "second final"}}}}
	finalizeStreamingOutputTrace(recorder, output, "run", nil, nil)
	events := traceEventsByType(recorder.events, "think")
	if len(events) != 2 || events[0].EventID != firstID || events[1].EventID != secondID || events[0].ContentMarkdown != "first final" || events[1].ContentMarkdown != "second final" {
		t.Fatalf("reasoning segments merged/duplicated: %#v", events)
	}
	if recorder.upstreamThink.eventID != secondID {
		t.Fatal("reconciliation changed the current reasoning item")
	}
}

func TestNonstreamReasoningSegmentsRemainSeparate(t *testing.T) {
	recorder := &messageTraceRecorder{cfg: config.Config{ProcessTraceEnabled: true}, ephemeral: true, assistant: &model.Message{RunID: "run"}}
	output := &llm.GenerateOutput{ContentNormalized: true, Text: "answer", Reasoning: &llm.ReasoningOutput{Text: "firstsecond", Segments: []llm.ReasoningOutput{{ItemID: "first", Text: "first"}, {ItemID: "second", Text: "second"}}}}
	if got := syncUpstreamOutputThinking(recorder, output); got != "answer" {
		t.Fatal(got)
	}
	events := traceEventsByType(recorder.events, "think")
	if len(events) != 2 || events[0].ContentMarkdown != "first" || events[1].ContentMarkdown != "second" {
		t.Fatalf("nonstream reasoning aggregated: %#v", events)
	}
}

func TestNonstreamProcessOrderMatchesStreamedReasoningAndTools(t *testing.T) {
	newRecorder := func() *messageTraceRecorder {
		return &messageTraceRecorder{cfg: config.Config{ProcessTraceEnabled: true}, ephemeral: true, assistant: &model.Message{RunID: "run"}}
	}
	segments := []llm.ReasoningOutput{{ItemID: "first", Text: "first thought"}, {ItemID: "second", Text: "second thought"}}
	calls := []llm.ToolCall{{ToolCallID: "chat01:first_tool", ToolType: "code_interpreter", ToolName: "code_interpreter", Status: "incomplete", ArgumentsJSON: `{"provider":"chat01","code":"print(1)"}`}, {ToolCallID: "chat01:second_tool", ToolType: "shell", ToolName: "shell", Status: "incomplete", ArgumentsJSON: `{"provider":"chat01","command":"echo 2"}`}}
	output := &llm.GenerateOutput{ContentNormalized: true, Text: "answer", Reasoning: &llm.ReasoningOutput{Text: "first thoughtsecond thought", Segments: segments}, ServerToolCalls: calls,
		ProcessOrder: []llm.ProcessItemReference{{ReasoningItemID: "first"}, {ToolCallID: "chat01:first_tool"}, {ReasoningItemID: "second"}, {ToolCallID: "chat01:second_tool"}}}
	nonstream := newRecorder()
	text, rows := syncUpstreamOutputTrace(nonstream, output, "run")
	nonstream.complete()
	if text != "answer" || len(rows) != 2 || rows[0].InputJSON != calls[0].ArgumentsJSON || rows[1].InputJSON != calls[1].ArgumentsJSON {
		t.Fatalf("lost answer or persistent rows: %q %#v", text, rows)
	}
	stream := newRecorder()
	observed := make(map[string]string)
	for index, segment := range segments {
		stream.appendUpstreamReasoning(messageTraceThinkKindContent, segment.Text, reasoningPayload(&llm.ReasoningDelta{ItemID: segment.ItemID, Kind: "text"}))
		syncStreamingServerToolTrace(stream, calls[index], "run", observed)
	}
	finalizeStreamingOutputTrace(stream, output, "run", observed, nil)
	stream.complete()
	processOrder := func(recorder *messageTraceRecorder) string {
		var order []string
		for _, event := range recorder.events {
			if event.EventType != "think" && event.EventType != "tool" {
				continue
			}
			var payload tracePayload
			if err := json.Unmarshal([]byte(event.PayloadJSON), &payload); err != nil {
				t.Fatal(err)
			}
			if event.EventType == "think" {
				order = append(order, "reasoning:"+payload.ReasoningItemID())
			} else {
				for _, call := range payload.ToolCalls {
					order = append(order, "tool:"+call.ToolCallID)
				}
			}
		}
		return strings.Join(order, ",")
	}
	expected := "reasoning:first,tool:chat01:first_tool,reasoning:second,tool:chat01:second_tool"
	if got := processOrder(nonstream); got != expected {
		t.Fatalf("nonstream order changed: %s", got)
	}
	if got := processOrder(stream); got != expected {
		t.Fatalf("stream and nonstream order differ: %s", got)
	}
	for _, event := range traceEventsByType(nonstream.events, "think") {
		if event.ContentMarkdown == output.Reasoning.Text {
			t.Fatal("aggregate reasoning replayed after ordered segments")
		}
	}
}

type nativePreambleGateway struct {
	temporaryLLMGatewayStub
	output llm.GenerateOutput
	events []llm.GenerateStreamEvent
}

func (g *nativePreambleGateway) Generate(context.Context, llm.RouteConfig, llm.GenerateInput) (*llm.GenerateOutput, error) {
	return &g.output, nil
}

func (g *nativePreambleGateway) GenerateStream(_ context.Context, _ llm.RouteConfig, _ llm.GenerateInput, onEvent func(llm.GenerateStreamEvent) error) (*llm.GenerateOutput, error) {
	for _, event := range g.events {
		if err := onEvent(event); err != nil {
			return nil, err
		}
	}
	return &g.output, nil
}

func TestNativeToolPreambleUsesModeratedTraceAndKeepsUsage(t *testing.T) {
	const preamble = "I will check the documents. "
	const answer = "The documents agree."
	tool := llm.ToolCall{ToolCallID: "search", ToolType: "web_search_call", ToolName: "web_search", Status: "completed"}
	for _, streamed := range []bool{true, false} {
		name := "nonstream"
		if streamed {
			name = "stream"
		}
		t.Run(name, func(t *testing.T) {
			assistant := model.Message{RunID: "run", Status: "success"}
			recorder := &messageTraceRecorder{cfg: config.Config{ProcessTraceEnabled: true}, ephemeral: true, assistant: &assistant}
			gateway := &nativePreambleGateway{
				output: llm.GenerateOutput{
					Text: answer, ServerToolCalls: []llm.ToolCall{tool},
					ProcessOrder:        []llm.ProcessItemReference{{AssistantText: preamble}, {ToolCallID: tool.ToolCallID}},
					ServerSideToolUsage: map[string]int64{"web_search": 1},
				},
				events: []llm.GenerateStreamEvent{{Delta: preamble}, {ToolPreamble: preamble, ServerToolCall: &tool}, {Delta: answer}},
			}
			var streamedText strings.Builder
			runner := &messageGenerationRunner{
				service: &Service{llmClient: gateway}, traceRecorder: recorder, preferStream: streamed, maxLLMCalls: 1,
				routeConfig: llm.RouteConfig{Protocol: llm.AdapterOpenAIResponses}, usage: &messageUsageAccumulator{},
				onDelta: func(delta string) error { streamedText.WriteString(delta); return nil },
			}
			output, err := runner.generate(t.Context(), llm.GenerateInput{}, nil)
			if err != nil {
				t.Fatal(err)
			}
			if output.Text != answer || (streamed && streamedText.String() != preamble+answer) {
				t.Fatalf("answer = %q, streamed = %q", output.Text, streamedText.String())
			}
			if got := runner.usage.billedUsage().OutputTokens; got != tokenestimate.Estimate(preamble+answer) || runner.nativeToolUsage["web_search"] != 1 {
				t.Fatalf("output tokens = %d, native usage = %#v", got, runner.nativeToolUsage)
			}
			recorder.complete()
			if len(traceEventsByType(recorder.events, messageTraceTypeAssistantText)) != 0 || recorder.toolPreambleText() != preamble {
				t.Fatal("expected one staged preamble for output moderation")
			}
			recorder.publishToolPreambles(&assistant)
			events := recorder.snapshot().Events
			if len(events) != 2 || events[0].EventType != messageTraceTypeAssistantText ||
				events[0].ContentMarkdown != preamble || events[1].EventType != messageTraceStageTool {
				t.Fatalf("unexpected published trace: %#v", events)
			}
		})
	}
}

func TestVisibleTextAndToolBoundariesStreamWithoutProcessTrace(t *testing.T) {
	const first = "I will check the documents. "
	const middle = "I will check the publication date. "
	const answer = "The documents agree."
	for _, temporary := range []bool{false, true} {
		name := "saved"
		if temporary {
			name = "temporary"
		}
		t.Run(name, func(t *testing.T) {
			search := llm.ToolCall{ToolCallID: "search", ToolType: "web_search_call", ToolName: "web_search", Status: "completed", ArgumentsJSON: `{"query":"private tool arguments"}`, OutputJSON: `{"value":"private tool results"}`}
			gateway := &nativePreambleGateway{
				output: llm.GenerateOutput{Text: "<think>private final reasoning</think>" + answer, ProcessOrder: []llm.ProcessItemReference{{AssistantText: first}, {AssistantText: middle}}},
				events: []llm.GenerateStreamEvent{
					{Delta: "<thi"}, {Delta: "nk>private first reasoning</think>" + first},
					{ToolPreamble: first, ServerToolCall: &search},
					{Reasoning: &llm.ReasoningDelta{Text: "structured reasoning"}}, {Delta: middle},
					{ToolPreamble: middle}, {Delta: answer},
				},
			}
			var received []string
			onDelta := func(delta string) error { received = append(received, delta); return nil }
			onEvent := func(eventType string, payload map[string]any) error {
				if eventType == "tool_turn_started" {
					if len(payload) != 0 {
						t.Fatalf("unexpected tool payload: %v", payload)
					}
					received = append(received, "[tool boundary]")
				}
				return nil
			}
			service := &Service{cfg: config.NewRuntime(config.Config{}), llmClient: gateway, routeResolver: &textTaskRouteResolverStub{}}
			protocol := llm.AdapterOpenAIResponses
			route := llm.RouteConfig{Protocol: protocol}
			input := llm.GenerateInput{Messages: []llm.Message{{Role: "user", Content: "check references"}}}
			var output *llm.GenerateOutput
			if temporary {
				result, err := service.runTemporaryGeneration(t.Context(), temporaryGenerationInput{
					Request: TemporaryChatInput{OnEvent: onEvent}, OnDelta: onDelta, Route: &channel.ResolvedRoute{Protocol: protocol}, RouteConfig: route, InitialInput: input, StartedAt: time.Now(),
				})
				if err != nil {
					t.Fatal(err)
				}
				output = result.Output
			} else {
				runner := &messageGenerationRunner{
					service: service, input: SendMessageInput{OnEvent: onEvent}, preferStream: true, maxLLMCalls: 1, routeConfig: route,
					usage: &messageUsageAccumulator{}, onDelta: onDelta,
				}
				var err error
				output, err = runner.generate(t.Context(), input, input.Messages)
				if err != nil {
					t.Fatal(err)
				}
			}
			if output.Text != answer || !reflect.DeepEqual(received, []string{first, "[tool boundary]", middle, "[tool boundary]", answer}) {
				t.Fatalf("visible stream = %q, final answer = %q", received, output.Text)
			}
		})
	}
}

func TestNativeToolPreambleFromFinalSnapshotDoesNotReappearInContent(t *testing.T) {
	const preamble = "I will check the documents."
	tool := llm.ToolCall{ToolCallID: "search", ToolType: "web_search_call", ToolName: "web_search", Status: "completed"}
	assistant := model.Message{RunID: "run", Status: "success"}
	recorder := &messageTraceRecorder{cfg: config.Config{ProcessTraceEnabled: true}, ephemeral: true, assistant: &assistant}
	gateway := &nativePreambleGateway{
		output: llm.GenerateOutput{
			ServerToolCalls: []llm.ToolCall{tool},
			ProcessOrder:    []llm.ProcessItemReference{{AssistantText: preamble}, {ToolCallID: tool.ToolCallID}},
		},
		events: []llm.GenerateStreamEvent{{Delta: preamble}},
	}
	runner := &messageGenerationRunner{
		service: &Service{llmClient: gateway}, traceRecorder: recorder, preferStream: true, maxLLMCalls: 1,
		routeConfig: llm.RouteConfig{Protocol: llm.AdapterOpenAIResponses}, usage: &messageUsageAccumulator{},
		onDelta: func(string) error { return nil },
	}
	output, err := runner.generate(t.Context(), llm.GenerateInput{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if output.Text != "" || recorder.toolPreambleText() != preamble {
		t.Fatalf("answer = %q, staged = %q", output.Text, recorder.toolPreambleText())
	}
	if got := runner.usage.billedUsage().OutputTokens; got != tokenestimate.Estimate(preamble) {
		t.Fatalf("estimated output tokens = %d", got)
	}
	recorder.complete()
	recorder.publishToolPreambles(&assistant)
	events := recorder.snapshot().Events
	if len(events) != 2 || events[0].ContentMarkdown != preamble || events[1].EventType != messageTraceStageTool {
		t.Fatalf("unexpected published trace: %#v", events)
	}
}

func TestNativeToolPreambleSnapshotReconcilesByToolID(t *testing.T) {
	assistant := model.Message{RunID: "run", Status: "success"}
	recorder := &messageTraceRecorder{cfg: config.Config{ProcessTraceEnabled: true}, ephemeral: true, assistant: &assistant}
	early := llm.ToolCall{ToolCallID: "early", ToolType: "web_search_call", ToolName: "web_search", Status: "completed"}
	later := llm.ToolCall{ToolCallID: "later", ToolType: "web_search_call", ToolName: "web_search", Status: "completed"}
	var preambles streamedToolPreambles
	preambles.stage(recorder, llm.GenerateStreamEvent{ToolPreamble: "Observed the later call.", ServerToolCall: &later})
	observed := make(map[string]string)
	syncStreamingServerToolTrace(recorder, later, assistant.RunID, observed)
	output := &llm.GenerateOutput{
		Text: "Answer.", ServerToolCalls: []llm.ToolCall{early, later},
		ProcessOrder: []llm.ProcessItemReference{
			{AssistantText: "Recovered the early call."}, {ToolCallID: early.ToolCallID},
			{AssistantText: "Observed the later call."}, {ToolCallID: later.ToolCallID},
		},
	}
	finalizeStreamingOutputTrace(recorder, output, assistant.RunID, observed, &preambles)
	recorder.complete()
	recorder.publishToolPreambles(&assistant)
	events := recorder.snapshot().Events
	if len(events) != 4 || events[0].ContentMarkdown != "Observed the later call." || events[2].ContentMarkdown != "Recovered the early call." {
		t.Fatalf("missing or duplicated preamble: %#v", events)
	}
	for index, id := range []string{"later", "early"} {
		var payload tracePayload
		event := events[2*index+1]
		if err := json.Unmarshal([]byte(event.PayloadJSON), &payload); err != nil || len(payload.ToolCalls) != 1 || payload.ToolCalls[0].ToolCallID != id {
			t.Fatalf("preamble was not followed by %q: %#v (%v)", id, event, err)
		}
	}
}
