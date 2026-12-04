package llm

import (
	"slices"
	"testing"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestGeminiResponseSeparatesNativeToolPreamblesInPartOrder(t *testing.T) {
	output, err := parseGeminiResponse([]byte(`{
		"candidates": [{
			"content": {"parts": [
				{"text": "I will run the calculation."},
				{"executableCode": {"language": "PYTHON", "code": "print(2)"}},
				{"codeExecutionResult": {"outcome": "OUTCOME_OK", "output": "2"}},
				{"text": "I will verify the source."},
				{"toolInvocation": {"id": "lookup", "name": "google_search", "status": "completed", "arguments": {"query": "example"}}},
				{"text": "The answer is 2."},
				{"toolInvocation": {"id": "lookup", "name": "google_search", "status": "completed", "result": {"found": true}}}
			]},
			"urlContextMetadata": {"urlMetadata": [{"retrievedUrl": "https://example.com"}]}
		}],
		"usageMetadata": {"candidatesTokenCount": 15}
	}`))
	if err != nil {
		t.Fatal(err)
	}
	wantOrder := []portllm.ProcessItemReference{
		{AssistantText: "I will run the calculation."},
		{ToolCallID: "gemini_code_execution_0_0"},
		{AssistantText: "I will verify the source."},
		{ToolCallID: "lookup"},
	}
	if output.Text != "The answer is 2." || !slices.Equal(output.ProcessOrder, wantOrder) {
		t.Fatalf("text = %q, process order = %#v", output.Text, output.ProcessOrder)
	}
	if len(output.ServerToolCalls) != 3 || output.ServerToolCalls[1].Status != "completed" ||
		output.ServerSideToolUsage["code_execution"] != 1 || output.ServerSideToolUsage["url_context"] != 1 ||
		output.Usage.OutputTokens != 15 {
		t.Fatalf("tool calls = %#v, tool usage = %#v, usage = %#v", output.ServerToolCalls, output.ServerSideToolUsage, output.Usage)
	}
}

func TestGeminiStreamUsesPartPositionAndKeepsTextAcrossLateToolUpdates(t *testing.T) {
	result := &portllm.GenerateOutput{}
	var events []portllm.GenerateStreamEvent
	chunks := []string{
		`{"candidates":[{"content":{"parts":[{"text":"I will calculate. "},{"executableCode":{"language":"PYTHON","code":"print(2)"}},{"text":"The answer "}]}}]}`,
		`{"candidates":[{"content":{"parts":[{"codeExecutionResult":{"outcome":"OUTCOME_OK","output":"2"}}]},"groundingMetadata":{"webSearchQueries":["number two"]},"urlContextMetadata":{"urlMetadata":[{"retrievedUrl":"https://example.com"}]}}]}`,
		`{"candidates":[{"content":{"parts":[{"text":"is 2."}]}}]}`,
	}
	for _, chunk := range chunks {
		err := applyGeminiStreamChunk(mustDecodeObject(t, chunk), result, func(event portllm.GenerateStreamEvent) error {
			events = append(events, event)
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	wantOrder := []portllm.ProcessItemReference{
		{AssistantText: "I will calculate. "},
		{ToolCallID: "gemini_code_execution_0_0"},
	}
	if result.Text != "The answer is 2." || !slices.Equal(result.ProcessOrder, wantOrder) {
		t.Fatalf("text = %q, process order = %#v", result.Text, result.ProcessOrder)
	}
	if len(events) != 7 || events[0].Delta != "I will calculate. " || events[1].ServerToolCall == nil ||
		events[1].ToolPreamble != "I will calculate. " || events[2].Delta != "The answer " ||
		events[3].ServerToolCall == nil || events[3].ServerToolCall.Status != "completed" ||
		events[3].ServerToolCall.ToolCallID != events[1].ServerToolCall.ToolCallID ||
		events[3].ToolPreamble != "" || events[4].ToolPreamble != "" || events[5].ToolPreamble != "" ||
		events[6].Delta != "is 2." {
		t.Fatalf("unexpected events: %#v", events)
	}
}

func TestGeminiStreamMetadataAndResultOnlyKeepAnswerText(t *testing.T) {
	result := &portllm.GenerateOutput{Text: "Already delivered"}
	err := applyGeminiStreamChunk(mustDecodeObject(t, `{
		"candidates":[{
			"content":{"parts":[
				{"codeExecutionResult":{"outcome":"OUTCOME_OK","output":"result"}},
				{"toolInvocation":{"id":"search","name":"google_search","status":"completed","output":{}}}
			]},
			"groundingMetadata":{"webSearchQueries":["example"]},
			"urlContextMetadata":{"urlMetadata":[{"retrievedUrl":"https://example.com"}]}
		}]
	}`), result, func(event portllm.GenerateStreamEvent) error {
		if event.ToolPreamble != "" {
			t.Errorf("unexpected preamble on tool update: %q", event.ToolPreamble)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Text != "Already delivered" || len(result.ProcessOrder) != 0 || len(result.ServerToolCalls) != 4 {
		t.Fatalf("output = %#v", result)
	}
}

func TestGeminiInteractionNativeToolPreamblesKeepStableStreamIDs(t *testing.T) {
	completed := `{
		"event_type":"interaction.completed",
		"interaction":{"steps":[
			{"type":"model_output","content":[{"type":"text","text":"I will search."}]},
			{"type":"google_search_call","id":"search","arguments":{"query":"example"}},
			{"type":"model_output","content":[{"type":"text","text":"The answer."}]},
			{"type":"google_search_result","call_id":"search","result":[]}
		],"usage":{"total_output_tokens":12}}
	}`
	full, err := parseGeminiInteractionOutput([]byte(completed))
	if err != nil {
		t.Fatal(err)
	}
	wantFullOrder := []portllm.ProcessItemReference{{AssistantText: "I will search."}, {ToolCallID: "search"}}
	if full.Text != "The answer." || !slices.Equal(full.ProcessOrder, wantFullOrder) {
		t.Fatalf("text = %q, process order = %#v", full.Text, full.ProcessOrder)
	}

	result := &portllm.GenerateOutput{}
	streamState := newGeminiInteractionStreamState()
	var toolEvents []portllm.GenerateStreamEvent
	chunks := []string{
		`{"event_type":"step.delta","index":0,"delta":{"type":"text","text":"I will search. "}}`,
		`{"event_type":"step.start","index":1,"step":{"type":"google_search_call","arguments":{"query":"example"}}}`,
		`{"event_type":"step.delta","index":2,"delta":{"type":"text","text":"The answer."}}`,
		`{"event_type":"step.delta","index":1,"delta":{"type":"google_search_call","arguments":{"query":"example"}}}`,
		completed,
	}
	for _, chunk := range chunks {
		err := applyGeminiInteractionStreamEvent(mustDecodeObject(t, chunk), result, streamState, func(event portllm.GenerateStreamEvent) error {
			if event.ServerToolCall != nil {
				toolEvents = append(toolEvents, event)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	streamID := geminiInteractionStreamToolCallID("google_search", 1)
	wantStreamOrder := []portllm.ProcessItemReference{{AssistantText: "I will search. "}, {ToolCallID: streamID}}
	if result.Text != "The answer." || !slices.Equal(result.ProcessOrder, wantStreamOrder) ||
		result.Usage.OutputTokens != 12 || result.ServerSideToolUsage["google_search"] != 1 {
		t.Fatalf("output = %#v", result)
	}
	if len(toolEvents) != 2 || toolEvents[0].ToolPreamble != "I will search. " || toolEvents[1].ToolPreamble != "" ||
		len(result.ServerToolCalls) != 1 || result.ServerToolCalls[0].ToolCallID != streamID || result.ServerToolCalls[0].Status != "completed" {
		t.Fatalf("events = %#v, tool calls = %#v", toolEvents, result.ServerToolCalls)
	}
}

func TestGeminiInteractionStreamRecoversToolBoundaryFromCompletedSteps(t *testing.T) {
	result := &portllm.GenerateOutput{Text: "I will search.The answer."}
	var events []portllm.GenerateStreamEvent
	err := applyGeminiInteractionStreamEvent(mustDecodeObject(t, `{
		"event_type":"interaction.completed",
		"interaction":{"steps":[
			{"type":"model_output","content":[{"type":"text","text":"I will search."}]},
			{"type":"google_search_call","id":"search","arguments":{"query":"example"}},
			{"type":"google_search_result","call_id":"search","result":[]},
			{"type":"model_output","content":[{"type":"text","text":"The answer."}]}
		]}
	}`), result, newGeminiInteractionStreamState(), func(event portllm.GenerateStreamEvent) error {
		events = append(events, event)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	wantOrder := []portllm.ProcessItemReference{{AssistantText: "I will search."}, {ToolCallID: "search"}}
	if result.Text != "The answer." || !slices.Equal(result.ProcessOrder, wantOrder) {
		t.Fatalf("text = %q, process order = %#v", result.Text, result.ProcessOrder)
	}
	if len(events) != 0 {
		t.Fatalf("events = %#v", events)
	}
}
