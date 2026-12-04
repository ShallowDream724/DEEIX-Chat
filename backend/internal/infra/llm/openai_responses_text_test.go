package llm

import (
	"reflect"
	"strings"
	"testing"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestResponsesNativeToolsSeparateOrderedText(t *testing.T) {
	const body = `{
		"output_text":"Checking weather.Checking traffic.The road is clear.",
		"output":[
			{"type":"message","id":"m0","content":[{"type":"output_text","text":"Checking weather."}]},
			{"type":"web_search_call","id":"search1","status":"completed"},
			{"type":"message","id":"m1","phase":"commentary","content":[{"type":"output_text","text":"Checking traffic."}]},
			{"type":"web_search_call","id":"search2","status":"completed"},
			{"type":"message","id":"m2","phase":"final_answer","content":[{"type":"output_text","text":"The road is clear."}]}
		],
		"usage":{"input_tokens":10,"output_tokens":20,"server_side_tool_usage":{"web_search":2}}
	}`
	out, err := parseOpenAIGenerateOutput(portllm.EndpointResponses, portllm.AdapterOpenAIResponses, []byte(body), false)
	if err != nil {
		t.Fatal(err)
	}
	want := []portllm.ProcessItemReference{{AssistantText: "Checking weather."}, {ToolCallID: "search1"}, {AssistantText: "Checking traffic."}, {ToolCallID: "search2"}}
	if out.Text != "The road is clear." || !reflect.DeepEqual(out.ProcessOrder, want) {
		t.Fatalf("text = %q, order = %#v", out.Text, out.ProcessOrder)
	}
	if out.Usage.OutputTokens != 20 || out.ServerSideToolUsage["web_search"] != 2 {
		t.Fatalf("provider usage = %+v, tools = %+v", out.Usage, out.ServerSideToolUsage)
	}
}

func TestResponsesNativeToolStreamDoesNotRestoreFoldedText(t *testing.T) {
	const stream = `data: {"type":"response.output_text.delta","item_id":"m0","output_index":0,"content_index":0,"delta":"Checking."}

data: {"type":"response.output_item.added","output_index":1,"item":{"type":"web_search_call","id":"search1","status":"in_progress"}}

data: {"type":"response.output_text.done","item_id":"m0","output_index":0,"content_index":0,"text":"Checking."}

data: {"type":"response.output_item.added","output_index":2,"item":{"type":"message","id":"m1","phase":"final_answer"}}

data: {"type":"response.output_text.delta","item_id":"m1","output_index":2,"content_index":0,"delta":"Checking."}

data: {"type":"response.output_text.done","item_id":"m1","output_index":2,"content_index":0,"text":"Checking. It is clear."}

data: {"type":"response.web_search_call.completed","output_index":1,"item_id":"search1"}

data: {"type":"response.completed","response":{"output_text":"Checking.Checking. It is clear.","usage":{"output_tokens":12,"server_side_tool_usage":{"web_search":1}}}}

`
	result := &portllm.GenerateOutput{}
	var received []string
	err := consumeOpenAIGenerateStream(portllm.EndpointResponses, portllm.AdapterOpenAIResponses, strings.NewReader(stream), result, func(event portllm.GenerateStreamEvent) error {
		if event.ToolPreamble != "" {
			received = append(received, "preamble:"+event.ToolPreamble)
		}
		if event.ServerToolCall != nil {
			received = append(received, "tool:"+event.ServerToolCall.ToolCallID)
		}
		if event.Delta != "" {
			received = append(received, "delta:"+event.Delta)
		}
		return nil
	}, false)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"delta:Checking.", "preamble:Checking.", "tool:search1", "delta:Checking.", "delta: It is clear.", "tool:search1"}
	if result.Text != "Checking. It is clear." || !reflect.DeepEqual(received, want) {
		t.Fatalf("text = %q, stream = %q", result.Text, received)
	}
	if result.Usage.OutputTokens != 12 || result.ServerSideToolUsage["web_search"] != 1 {
		t.Fatalf("provider usage = %+v, tools = %+v", result.Usage, result.ServerSideToolUsage)
	}
}

func TestResponsesNativeToolStreamWithoutPreamble(t *testing.T) {
	const stream = `data: {"type":"response.web_search_call.in_progress","item_id":"search1","output_index":0}

data: {"type":"response.output_text.delta","item_id":"m1","output_index":1,"delta":"Answer"}

data: {"type":"response.completed","response":{"output":[{"type":"web_search_call","id":"search1","status":"completed"},{"type":"message","id":"m1","content":[{"type":"output_text","text":"Answer"}]}]}}

`
	result := &portllm.GenerateOutput{}
	if err := consumeOpenAIGenerateStream(portllm.EndpointResponses, portllm.AdapterOpenAIResponses, strings.NewReader(stream), result, func(event portllm.GenerateStreamEvent) error {
		if event.ToolPreamble != "" {
			t.Fatalf("unexpected preamble: %q", event.ToolPreamble)
		}
		return nil
	}, false); err != nil {
		t.Fatal(err)
	}
	if result.Text != "Answer" || result.HasToolPreambles() {
		t.Fatalf("text = %q, order = %#v", result.Text, result.ProcessOrder)
	}
}

func TestResponsesStreamUsesCommentaryPhaseAtMessageBoundary(t *testing.T) {
	const stream = `data: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"m0","phase":"commentary"}}

data: {"type":"response.output_text.delta","item_id":"m0","output_index":0,"delta":"Working."}

data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":"m0","content":[{"type":"output_text","text":"Working."}]}}

data: {"type":"response.output_item.done","output_index":1,"item":{"type":"message","id":"m1","phase":"final_answer","content":[{"type":"output_text","text":"Answer."}]}}

data: {"type":"response.completed","response":{"output_text":"Working.Answer.","output":[{"type":"message","id":"m0","phase":"commentary","content":[{"type":"output_text","text":"Working."}]},{"type":"message","id":"m1","phase":"final_answer","content":[{"type":"output_text","text":"Answer."}]}]}}

`
	result := &portllm.GenerateOutput{}
	var moved []string
	if err := consumeOpenAIGenerateStream(portllm.EndpointResponses, portllm.AdapterOpenAIResponses, strings.NewReader(stream), result, func(event portllm.GenerateStreamEvent) error {
		if event.ToolPreamble != "" {
			moved = append(moved, event.ToolPreamble)
		}
		return nil
	}, false); err != nil {
		t.Fatal(err)
	}
	if result.Text != "Answer." || !reflect.DeepEqual(moved, []string{"Working."}) {
		t.Fatalf("text = %q, commentary moved = %q", result.Text, moved)
	}
}

func TestResponsesCompletionCannotUseFlatTextWhenLastItemIsTool(t *testing.T) {
	const stream = `data: {"type":"response.output_text.delta","item_id":"m0","output_index":0,"delta":"Checking."}

data: {"type":"response.completed","response":{"output_text":"Checking.","output":[{"type":"message","id":"m0","content":[{"type":"output_text","text":"Checking."}]},{"type":"web_search_call","id":"search1","status":"completed"}]}}

`
	result := &portllm.GenerateOutput{}
	if err := consumeOpenAIGenerateStream(portllm.EndpointResponses, portllm.AdapterOpenAIResponses, strings.NewReader(stream), result, nil, false); err != nil {
		t.Fatal(err)
	}
	want := []portllm.ProcessItemReference{{AssistantText: "Checking."}, {ToolCallID: "search1"}}
	if result.Text != "" || !reflect.DeepEqual(result.ProcessOrder, want) {
		t.Fatalf("text = %q, order = %#v", result.Text, result.ProcessOrder)
	}
}
