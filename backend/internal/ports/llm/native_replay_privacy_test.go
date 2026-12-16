package llm

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestReplaySecretsStayOutOfDiagnostics(t *testing.T) {
	const raw = `{"payload":[{"signature":"secret1"},{"type":"redacted_thinking","data":"secret2"},{"thoughtSignature":"secret3"},{"thought_signature":"secret4"},{"type":"reasoning.encrypted","data":"secret5"},{"encrypted_content":"secret6"}],"reasoning_details":[{"index":1,"data":"secret7"}]}`
	for _, body := range []string{raw, "data: " + raw + "\n\ndata: [DONE]\n", `{"signature":"secret`, "data: {\"thoughtSignature\":\"secret\n", "data: {\"reasoning_details\":[{\"index\":1,\"data\":\"secret8\n"} {
		got := SanitizeUpstreamDebugPayload([]byte(body))
		if strings.Contains(got.Body, "secret") || got.RedactedParts == 0 {
			t.Fatalf("private replay item was not redacted (%d bytes)", len(body))
		}
	}
	const multiline = "data: {\"type\":\"response.created\"}\n\ndata: {\"reasoning_details\":[\ndata: {\"index\":1,\"data\":\"secret9\"}\ndata: ]}\n"
	for _, body := range []string{multiline, strings.TrimSuffix(multiline, "data: ]}\n")} {
		got := SanitizeUpstreamDebugPayload([]byte(body))
		if strings.Contains(got.Body, "secret9") || !strings.Contains(got.Body, "response.created") || got.RedactedParts != 1 {
			t.Fatal("the multi-line reasoning payload was not redacted independently")
		}
	}
	for _, item := range []any{Message{NativeReplay: json.RawMessage(raw)}, GenerateOutput{NativeReplay: json.RawMessage(raw)}} {
		data, err := json.Marshal(item)
		if err != nil || strings.Contains(string(data), "secret") {
			t.Fatal("public JSON exposed adapter state")
		}
	}
}
