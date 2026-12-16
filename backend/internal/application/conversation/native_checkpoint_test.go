package conversation

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestNativeCheckpointAccountAndAdapterBoundaries(t *testing.T) {
	for _, tc := range []struct {
		protocol, base, source, target string
		want                           bool
	}{
		{llm.AdapterOpenAIResponses, "https://api.openai.com/v1", "gpt-6.1-terra", "gpt-6.2-astra", true},
		{llm.AdapterOpenAIResponses, "https://api.openai.com/v1", "gpt-6.2-astra", "gpt-6.1-terra", false},
		{llm.AdapterOpenAIResponses, "https://api.openai.com.proxy.test/v1", "gpt-6.1-terra", "gpt-6.2-astra", false},
		{llm.AdapterOpenAIResponses, "https://relay.test", "astra-1", "astra-2", false},
		{llm.AdapterOpenAIResponses, "https://relay.test", "astra", "astra", true},
		{llm.AdapterOpenAIResponses, "https://api.openai.com", "gpt-5.6-terra", "gpt-6.2-astra", false},
		{llm.AdapterGoogleGenerateContent, "https://generativelanguage.googleapis.com", "gemini-4-hydrogen", "gemini-4-neon", false},
		{llm.AdapterGeminiInteractions, "https://generativelanguage.googleapis.com", "gemini-4-hydrogen", "gemini-4-neon", true},
		{llm.AdapterAnthropicMessages, "https://api.anthropic.com", "claude-opus-5-5", "claude-sonnet-5-5", true},
		{llm.AdapterAnthropicMessages, "https://proxy.test", "claude-opus-5-5", "claude-sonnet-5-5", false},
		{llm.AdapterXAIResponses, "https://api.x.ai/v1", "grok-4.5", "grok-4.7", false},
		{llm.AdapterDeepSeekResponses, "https://api.deepseek.com", "deepseek-flash", "deepseek-v4-pro", false},
		{llm.AdapterChat01ChatCompletions, "https://chat.example.org", "same", "same", false},
	} {
		t.Run(tc.protocol+"/"+tc.source+"-"+tc.target, func(t *testing.T) {
			src := &channel.ResolvedRoute{Protocol: tc.protocol, UpstreamID: 1, UpstreamModelID: 3, UpstreamModel: tc.source,
				CredentialFingerprint: "first", BaseURL: tc.base, PlatformModelName: "alias1"}
			cp := checkpointForRequest(routeGenerationPlan{route: src, replayPrefix: "hash"})
			if cp != nil {
				cp.Steps = []nativeStep{{Text: "answer"}}
			}
			dst := *src
			dst.CredentialFingerprint = "second"
			dst.PlatformModelName = "alias2"
			dst.UpstreamModel = tc.target
			if tc.source != tc.target {
				dst.UpstreamModelID++
			}
			if got := cp.matches(&dst); got != tc.want {
				t.Fatalf("matches = %v", got)
			}
			if contextObservationRouteIdentity(src, "") == contextObservationRouteIdentity(&dst, "") {
				t.Fatal("remote state ID can cross credentials")
			}
			for _, mutate := range []func(*channel.ResolvedRoute){
				func(r *channel.ResolvedRoute) { r.UpstreamID++ },
				func(r *channel.ResolvedRoute) { r.BaseURL = "https://other.test" },
				func(r *channel.ResolvedRoute) { r.Protocol = "different" },
				func(r *channel.ResolvedRoute) { r.HeadersJSON = `{"OpenAI-Organization":"another"}` },
			} {
				other := *src
				mutate(&other)
				if cp.matches(&other) {
					t.Fatal("private state crossed source boundary")
				}
			}
		})
	}
}

func TestNativeCheckpointDoesNotMoveRemoteHandlesAcrossCredentials(t *testing.T) {
	src := &channel.ResolvedRoute{Protocol: llm.AdapterOpenAIResponses, UpstreamID: 1, UpstreamModelID: 2, UpstreamModel: "same", BaseURL: "https://relay.test/v1", CredentialFingerprint: "first"}
	cp := checkpointForRequest(routeGenerationPlan{route: src, replayPrefix: "prefix"})
	cp.Steps = []nativeStep{{Native: json.RawMessage(`{"entries":[{"type":"code_interpreter_call","container_id":"owned-by-first"}]}`)}}
	if !cp.matches(src) {
		t.Fatal("original account lost its own container")
	}
	src.CredentialFingerprint = "another"
	if cp.matches(src) {
		t.Fatal("a container ID crossed credentials")
	}
	cp.Steps[0].Native = json.RawMessage(`{"entries":[{"type":"function_call","call_id":"local_call"}]}`)
	if !cp.matches(src) {
		t.Fatal("ordinary call ID was treated as a remote resource")
	}
}

func TestNativeCheckpointCannotBeMovedOrEdited(t *testing.T) {
	cfg := config.Config{DataEncryptionKey: "local-test-key"}
	message := model.Message{UserID: 4, ConversationID: 1, ID: 7, RunID: "run-765", Role: "assistant", Status: "success", Content: "answer"}
	raw := json.RawMessage(`{"sensitive":"private-reasoning"}`)
	cp := &nativeCheckpoint{Prefix: "hash", Steps: []nativeStep{{Text: "answer", Native: raw}}}
	message.ProviderStateJSON = cp.seal(cfg, message)
	if message.ProviderStateJSON == "" || strings.Contains(message.ProviderStateJSON, "private-reasoning") {
		t.Fatal("unprotected checkpoint")
	}
	if got := readNativeCheckpoint(cfg, message); got == nil || string(got.Steps[0].Native) != string(raw) {
		t.Fatal("round trip lost native content")
	}
	rotated := config.Config{DataEncryptionKey: "new-test-key", DataEncryptionKeysPrevious: []string{cfg.DataEncryptionKey}}
	if readNativeCheckpoint(rotated, message) == nil {
		t.Fatal("rotation failed")
	}
	for _, mutate := range []func(*model.Message){
		func(m *model.Message) { m.UserID++ },
		func(m *model.Message) { m.ID++ },
		func(m *model.Message) { m.ConversationID++ },
		func(m *model.Message) { m.RunID = "run-other" },
		func(m *model.Message) { m.Status = "blocked" },
		func(m *model.Message) { now := time.Now(); m.EditedAt = &now },
		func(m *model.Message) { m.ProviderStateJSON = m.ProviderStateJSON[:len(m.ProviderStateJSON)-3] },
	} {
		other := message
		mutate(&other)
		if readNativeCheckpoint(cfg, other) != nil {
			t.Fatal("invalid checkpoint accepted")
		}
	}
}

func TestNativeReplayRequiresExactPromptAndToolOwner(t *testing.T) {
	question := llm.Message{Role: "user", Content: "calculate"}
	in := llm.GenerateInput{Tools: []llm.ToolDefinition{{Name: "calculate", InputSchema: json.RawMessage(`{"type":"object"}`)}}}
	servers := map[string]uint{"calculate": 1}
	d := newNativeDigest(in, servers)
	// Dynamic retrieval belongs to its original request. Reconstructing
	// its stable question on the next turn must still match.
	d.add(injectUserContext(t.Context(), []llm.Message{question}, userContextInput{RAGNotice: "retrieved for this request"}, config.Config{}, nil)[0])
	call := llm.ToolCall{ToolCallID: "actual", ToolName: "calculate", ArgumentsJSON: "{}"}
	cp := &nativeCheckpoint{Prefix: d.hex(), Steps: []nativeStep{{
		Native: json.RawMessage(`{"ordered":true}`), Calls: []llm.ToolCall{call}, Results: []llm.ToolResult{{ToolCallID: "actual", OutputJSON: "42"}},
	}}}
	h := &replayHistory{items: map[uint]replayTurn{3: {checkpoint: cp, interrupted: true}}, required: map[uint]string{3: "run1"}}
	in.Messages = []llm.Message{question, {Role: "assistant", ReplaySourceID: 3}, {Role: "user", Content: "continue", ResumeControl: true}}
	want, _, ok := h.project(in, servers)
	if !ok || len(want) != 3 || len(want[1].NativeReplay) == 0 || len(want[2].ToolResults) != 1 {
		t.Fatal("lost completed step")
	}
	in.Messages[2] = llm.Message{Role: "user", Content: "continue with specific instructions"}
	if got, _, ok := h.project(in, servers); !ok || len(got) != 4 || got[3].Content != in.Messages[2].Content {
		t.Fatal("dropped a real user instruction")
	}
	in.Messages[2] = llm.Message{Role: "user", Content: "continue", ResumeControl: true}
	if _, _, ok = h.project(in, map[string]uint{"calculate": 2}); ok {
		t.Fatal("tool name alone must not authorize replay")
	}
	changed := in
	changed.Tools = nil
	if _, _, ok = h.project(changed, servers); ok {
		t.Fatal("removed tool was replayed")
	}
	in.Messages[0].Content = "another question"
	if _, _, ok = h.project(in, servers); ok {
		t.Fatal("modified earlier turn was replayed")
	}
	in.Messages[0] = question
	in.Messages[1].Content = "visible partial"
	left, _, ok := h.project(in, servers)
	if !ok || len(left) != 5 || left[3].Content != "visible partial" || left[4].Content != "continue" {
		t.Fatal("lost partial answer")
	}
	cp.Steps[0].Results[0].ToolCallID = "other"
	if _, _, ok = h.project(in, servers); ok {
		t.Fatal("unpaired result replayed")
	}
}

func TestNativeFallbackRecognizesOnlySpecificPreflightFailures(t *testing.T) {
	for _, msg := range []string{"invalid_encrypted_content", "Invalid `signature` in `thinking` block", "Corrupted thought signature", "reasoning_details is not supported"} {
		err := &llm.UpstreamError{StatusCode: 400, Message: msg}
		if !rejectedNativeReplay(err) || rejectedNativeReplay(llm.MarkRequestAccepted(err)) {
			t.Fatalf("unexpected classification for %s", msg)
		}
		err.StatusCode = 500
		if rejectedNativeReplay(err) {
			t.Fatal("retrying transient failure as a reasoning error")
		}
	}
	if rejectedNativeReplay(&llm.UpstreamError{StatusCode: 400, Message: "Invalid API request signature"}) {
		t.Fatal("credential error treated as rejected replay")
	}
}
