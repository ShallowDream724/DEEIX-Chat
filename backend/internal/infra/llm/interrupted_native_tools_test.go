package llm

import (
	"errors"
	"io"
	"strings"
	"testing"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestResponsesFailedEnvelopeKeepsCompletedCodeOutput(t *testing.T) {
	const stream = `data: {"type":"response.output_item.added","item":{"id":"ci_1","type":"code_interpreter_call","code":"print(42)","outputs":[{"type":"logs","logs":"preview"}]}}

data: {"type":"response.code_interpreter_call.completed","item_id":"ci_1"}

data: {"type":"response.failed","response":{"id":"resp_1","status":"failed","error":{"message":"generation interrupted"},"output":[{"id":"ci_1","type":"code_interpreter_call","status":"completed","outputs":[{"type":"logs","logs":"42"}]}]}}

`
	result := &portllm.GenerateOutput{}
	var events []portllm.ToolCall
	err := consumeOpenAIGenerateStream(portllm.EndpointResponses, portllm.AdapterOpenAIResponses, strings.NewReader(stream), result, func(event portllm.GenerateStreamEvent) error {
		if event.ServerToolCall != nil {
			events = append(events, *event.ServerToolCall)
		}
		return nil
	}, false)
	if err == nil || len(events) != 2 || events[0].Status != "in_progress" || events[1].Status != "completed" || events[1].OutputJSON != "" {
		t.Fatalf("preliminary output was promoted or stream error lost: %#v / %v", events, err)
	}
	if len(result.ServerToolCalls) != 1 || result.ServerToolCalls[0].OutputJSON != `[{"logs":"42","type":"logs"}]` || !strings.Contains(result.ServerToolCalls[0].ArgumentsJSON, "print(42)") {
		t.Fatalf("terminal response lost code or confirmed logs: %#v", result.ServerToolCalls)
	}
}

func TestInterruptedChat01PreservesCodeAsUnconfirmedInvocation(t *testing.T) {
	out := &portllm.GenerateOutput{}
	const raw = "<think>\n## Python:\nprint(6 * 7)\n"
	err := consumeChat01Stream(strings.NewReader(chat01SSE(raw, 5, false)), out, nil)
	if !errors.Is(err, io.ErrUnexpectedEOF) || len(out.ServerToolCalls) != 1 {
		t.Fatalf("unexpected interrupted result: %+v / %v", out, err)
	}
	call := out.ServerToolCalls[0]
	if call.Status != "incomplete" || !strings.Contains(call.ArgumentsJSON, "print(6 * 7)") || call.OutputJSON != "" {
		t.Fatalf("reported code was not kept as an unconfirmed invocation: %#v", call)
	}
}
