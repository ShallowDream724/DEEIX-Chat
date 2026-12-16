package conversation

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash"
	"net/url"
	"strings"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

// The server-only provider state holds the manifest, or the inline checkpoint
// for messages written before incremental storage.
const (
	checkpointPrefix      = repository.AssistantReplayV1Prefix
	maxCheckpointBytes    = 8 << 20
	maxReplayHistoryBytes = repository.MaxAssistantReplayReadBytes
)

type nativeCheckpoint struct {
	Binding  channel.RouteBinding
	Endpoint string
	Model    string
	Prefix   string
	Steps    []nativeStep
	Dynamic  *nativeDynamicContext `json:"-"`
	stored   nativeCheckpointStorage
}

type nativeStep struct {
	Native          json.RawMessage       `json:",omitempty"`
	ProviderState   string                `json:",omitempty"`
	Text            string                `json:",omitempty"`
	ReasoningTokens int64                 `json:",omitempty"`
	ContentTokens   int64                 `json:",omitempty"`
	Calls           []llm.ToolCall        `json:",omitempty"`
	Results         []llm.ToolResult      `json:",omitempty"`
	Hosted          []string              `json:",omitempty"`
	Dynamic         *nativeDynamicContext `json:",omitempty"`
}

func checkpointBinding(m model.Message) string {
	return fmt.Sprintf("chat.replay.1/%d/%d/%d/%s", m.UserID, m.ConversationID, m.ID, m.RunID)
}

func checkpointEndpoint(route *channel.ResolvedRoute) string {
	owner := ""
	if route.UpstreamID == 0 {
		owner = route.PlatformModelName
	}
	// Changing an upstream in place must invalidate its old payloads too.
	return contextObservationHash([]string{strings.TrimRight(strings.TrimSpace(route.BaseURL), "/"), route.HeadersJSON, owner})
}

func (cp *nativeCheckpoint) matches(route *channel.ResolvedRoute) bool {
	if cp == nil || route == nil || route.Protocol == llm.AdapterChat01ChatCompletions ||
		cp.Binding.Protocol != route.Protocol || cp.Binding.UpstreamID != route.UpstreamID ||
		cp.Endpoint != checkpointEndpoint(route) || cp.Model == "" || len(cp.Steps) == 0 ||
		(route.UpstreamID == 0 && !route.UntrustedEndpoint) {
		return false
	}
	if cp.Binding.CredentialFingerprint != route.CredentialFingerprint || route.CredentialFingerprint == "" || cp.Model != route.UpstreamModel {
		for _, step := range cp.Steps {
			if containsRemoteHandle(step.Native) {
				return false
			}
		}
	}
	if cp.Model == route.UpstreamModel {
		return cp.Binding.UpstreamModelID == route.UpstreamModelID
	}
	// Different model IDs on a relay do not establish a family. Only allow
	// the direct provider contracts that explicitly accept the previous blocks.
	u, err := url.Parse(route.BaseURL)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" && u.Port() != "443" {
		return false
	}
	switch route.Protocol {
	case llm.AdapterAnthropicMessages:
		return strings.EqualFold(u.Hostname(), "api.anthropic.com")
	case llm.AdapterGeminiInteractions:
		return strings.EqualFold(u.Hostname(), "generativelanguage.googleapis.com")
	case llm.AdapterOpenAIResponses:
		if !isOfficialOpenAIBaseURL(route.BaseURL) {
			return false
		}
		family, rank := knownReasoningModel(cp.Model)
		nextFamily, nextRank := knownReasoningModel(route.UpstreamModel)
		return family != "" && family == nextFamily && rank < nextRank
	}
	return false
}

// Opaque reasoning can be portable between keys while a container or file
// owned by the previous account cannot. Never treat a call ID as a handle.
func containsRemoteHandle(raw json.RawMessage) bool {
	if len(raw) == 0 {
		return false
	}
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return true
	}
	var contains func(any) bool
	contains = func(item any) bool {
		switch data := item.(type) {
		case map[string]any:
			for key, child := range data {
				switch key {
				case "container_id", "file_id", "fileId", "file_uri", "fileUri", "vector_store_id", "vector_store_ids", "previous_response_id", "previous_interaction_id", "sandbox_id":
					if child != nil && child != "" {
						return true
					}
				}
				if contains(child) {
					return true
				}
			}
		case []any:
			for _, child := range data {
				if contains(child) {
					return true
				}
			}
		}
		return false
	}
	return contains(value)
}

// This is deliberately a list of wire model IDs, not a parser of display names.
func knownReasoningModel(id string) (string, int) {
	switch id {
	case "gpt-5.6-luna":
		return "5.6", 1
	case "gpt-5.6-terra":
		return "5.6", 2
	case "gpt-5.6-sol":
		return "5.6", 3
	case "gpt-6-luna":
		return "6", 1
	case "gpt-6.1-terra":
		return "6", 2
	case "gpt-6-sol", "gpt-6.1-sol", "gpt-6.2-sol":
		return "6", 3
	case "gpt-6-astra", "gpt-6.2-astra", "gpt-6.3-astra":
		return "6", 4
	}
	return "", 0
}

func (cp *nativeCheckpoint) seal(cfg config.Config, m model.Message) string {
	if cp == nil || len(cp.Steps) == 0 || cp.Prefix == "" || m.ID == 0 || m.UserID == 0 || m.ConversationID == 0 || m.RunID == "" {
		return ""
	}
	keys, err := cfg.Keyring()
	if err != nil {
		return ""
	}
	b, err := json.Marshal(cp)
	if err != nil || len(b) > maxCheckpointBytes {
		return ""
	}
	encrypted, err := keys.EncryptStringBound(string(b), checkpointBinding(m))
	if err != nil {
		return ""
	}
	return checkpointPrefix + encrypted + `"}`
}

func readNativeCheckpoint(cfg config.Config, m model.Message) *nativeCheckpoint {
	if m.Role != "assistant" || m.EditedAt != nil || m.RunID == "" ||
		(m.Status != "success" && !canContinueAssistant(m)) || len(m.ProviderStateJSON) > 2*maxCheckpointBytes {
		return nil
	}
	raw, ok := strings.CutPrefix(m.ProviderStateJSON, checkpointPrefix)
	if !ok {
		return nil
	}
	raw, ok = strings.CutSuffix(raw, `"}`)
	if !ok {
		return nil
	}
	keys, err := cfg.Keyring()
	if err != nil {
		return nil
	}
	payload, err := keys.DecryptStringBound(raw, checkpointBinding(m))
	if err != nil {
		return nil
	}
	var cp nativeCheckpoint
	if json.Unmarshal([]byte(payload), &cp) != nil || len(cp.Steps) == 0 || cp.Prefix == "" {
		return nil
	}
	return &cp
}

// Prefixes are checked in one pass. Changing an earlier message, tool schema,
// tool server, document or system instruction invalidates its dependants.
// Credentials are intentionally excluded: local blocks and remote IDs have
// different compatibility rules.
type nativeDigest struct{ hash.Hash }

func newNativeDigest(input llm.GenerateInput, bindings map[string]uint) nativeDigest {
	h := nativeDigest{sha256.New()}
	writeFingerprintField(h, "tools", contextObservationHash(input.Tools))
	writeFingerprintField(h, "servers", contextObservationHash(bindings))
	writeFingerprintField(h, "native", contextObservationHash(input.NativeToolKeys))
	for _, key := range []string{"tools", "web_search_options", "google_search", "tool_choice", "safety_identifier"} {
		if v, ok := input.Options[key]; ok {
			writeFingerprintField(h, key, contextObservationHash(v))
		}
	}
	return h
}

func (d nativeDigest) add(m llm.Message) {
	// Ignore cache hints and transient file URLs, never the actual text or file bytes.
	if m.Role == "user" && len(m.Parts) != 0 {
		m = stableUserMessage(m)
	}
	writeFingerprintField(d, "message", buildPromptStateFingerprint(promptStateFingerprintInput{Messages: []llm.Message{m}}))
}

func (d nativeDigest) hex() string { return hex.EncodeToString(d.Sum(nil)) }

func checkpointForRequest(plan routeGenerationPlan) *nativeCheckpoint {
	if plan.route == nil || plan.route.Protocol == llm.AdapterChat01ChatCompletions || plan.generateInput.Ephemeral {
		return nil
	}
	return &nativeCheckpoint{Binding: plan.route.Binding(), Endpoint: checkpointEndpoint(plan.route), Model: plan.route.UpstreamModel, Prefix: plan.replayPrefix}
}

func (cp *nativeCheckpoint) appendTools(output *llm.GenerateOutput, assistant, results llm.Message) bool {
	if cp == nil || !hasAllToolCallResults(output.ToolCalls, results.ToolResults) ||
		!hasAllToolCallResults(assistant.ToolCalls, results.ToolResults) || len(assistant.NativeReplay) == 0 {
		return false
	}
	// GenerateContent grounding and URL metadata live outside the signed
	// Content.parts and cannot be recovered from them alone.
	if cp.Binding.Protocol == llm.AdapterGoogleGenerateContent && len(output.ServerToolCalls) > 0 {
		return false
	}
	cp.Steps = append(cp.Steps, nativeStep{
		Native: assistant.NativeReplay, ProviderState: assistant.ProviderStateJSON, Text: assistant.Content,
		ReasoningTokens: output.Usage.ReasoningTokens, ContentTokens: output.NativeContentTokens,
		Calls: assistant.ToolCalls, Results: results.ToolResults, Hosted: cp.hostedIDs(output),
	})
	return true
}

func (cp *nativeCheckpoint) hostedIDs(output *llm.GenerateOutput) []string {
	if cp.Binding.Protocol == llm.AdapterGoogleGenerateContent || len(output.NativeReplay) == 0 {
		return nil
	}
	var hosted []string
	for _, call := range output.ServerToolCalls {
		if call.ToolCallID != "" {
			hosted = append(hosted, call.ToolCallID)
		}
	}
	return hosted
}

func (cp *nativeCheckpoint) finish(cfg config.Config, m model.Message, output *llm.GenerateOutput, text string) (string, *repository.AssistantReplayAppend) {
	if cp != nil && len(output.ToolCalls) == 0 && (len(cp.Steps) > 0 || len(output.NativeReplay) > 0 || output.ProviderStateJSON != "") {
		cp.Steps = append(cp.Steps, nativeStep{Native: output.NativeReplay, ProviderState: output.ProviderStateJSON,
			Text: text, ReasoningTokens: output.Usage.ReasoningTokens, ContentTokens: output.NativeContentTokens, Hosted: cp.hostedIDs(output)})
		state, step, _ := cp.sealNext(cfg, m)
		return state, step
	}
	// A failed seal or a partial tool chain must never fall back to writing
	// unbound provider state that bypasses the same prefix checks on reload.
	return "", nil
}
