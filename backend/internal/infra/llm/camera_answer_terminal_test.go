package llm

import (
	"strings"
	"testing"

	llm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestCameraAnswerRequiresChatCompletionsStopAndDone(t *testing.T) {
	const beginning = "data: {\"choices\":[{\"delta\":{\"content\":\"OK\\nanswer\"}}]}\n\n"
	const end = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n"
	const done = "data: [DONE]\n\n"
	for _, test := range []struct {
		stream    string
		completed bool
	}{
		{beginning + done, false},
		{beginning + end, false},
		{beginning + end + done, true},
	} {
		output := &llm.GenerateOutput{}
		if err := consumeOpenAIGenerateStream(llm.EndpointChatCompletions, llm.AdapterOpenAIChatCompletions, strings.NewReader(test.stream), output, nil, false); err != nil {
			t.Fatal(err)
		}
		if output.ResponseCompleted != test.completed || output.FinalAnswer != "OK\nanswer" {
			t.Fatalf("wrong terminal output: %+v", output)
		}
	}
}

func TestCameraAnswerBuffersGeminiUntilStopAndExcludesThought(t *testing.T) {
	const reasoning = `data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"private"}]}}]}` + "\n\n"
	const answer = `data: {"candidates":[{"content":{"parts":[{"text":"OK\nanswer"}]}}]}` + "\n\n"
	const stop = `data: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":3}}` + "\n\n"
	output := &llm.GenerateOutput{}
	if err := consumeGeminiStream(strings.NewReader(reasoning+answer), output, nil); err != nil {
		t.Fatal(err)
	}
	if output.ResponseCompleted || output.FinalAnswer != "" {
		t.Fatalf("published before the explicit finish: %+v", output)
	}
	if err := consumeGeminiStream(strings.NewReader(stop), output, nil); err != nil {
		t.Fatal(err)
	}
	if !output.ResponseCompleted || output.FinalAnswer != "OK\nanswer" || output.Usage.InputTokens != 10 {
		t.Fatalf("wrong terminal output: %+v", output)
	}
}
