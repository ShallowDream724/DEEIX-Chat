package conversation

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"strings"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/tokenestimate"
	"go.uber.org/zap"
)

const contextObservationVersion = 2

// contextInputObservation is an observation of an entire upstream request, never
// a token count attributed to an individual attachment. Only hashes and counts
// are persisted; media bytes, credentials and prompt text are not retained here.
type contextInputObservation struct {
	Version            int    `json:"version"`
	StableSignature    string `json:"stable_signature"`
	EstimatedTokens    int64  `json:"estimated_tokens"`
	InputTokens        int64  `json:"input_tokens"`
	ProviderStateCount int    `json:"provider_state_count,omitempty"`
	ProviderStateHash  string `json:"provider_state_hash,omitempty"`
	providerPrefixes   [][sha256.Size]byte
}

func contextObservationHash(value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	hash := sha256.Sum256(raw)
	return hex.EncodeToString(hash[:])
}

func contextObservationRouteIdentity(route *channel.ResolvedRoute, configSignature string) string {
	if route == nil {
		return ""
	}
	return contextObservationHash(struct {
		RouteID, UpstreamID                                                 uint
		Protocol, BaseURL, Model, Capabilities, Config, Credential, Headers string
	}{route.RouteID, route.UpstreamID, route.Protocol, route.BaseURL, route.UpstreamModel, route.ModelCapabilitiesJSON, configSignature, route.CredentialFingerprint, route.HeadersJSON})
}

// describeContextInput allows text additions/removals to be estimated against
// the measured request. Its stable signature requires the same system context,
// actual route/model, options, tools, and identical media occurrences/bytes.
// Provider state can grow when a completed native step is added. Existing
// steps must still be present, unchanged and in order.
func describeContextInput(identity string, input llm.GenerateInput, fullMessages []llm.Message) contextInputObservation {
	input = fullContextObservationInput(input, fullMessages)
	type mediaPart struct {
		Kind, MIME, Name, Hash string
		SourceFileIDs          []string
		Pages                  int
		Duration               int64
		Size                   int64
		Workspace              bool `json:",omitempty"`
		ParsedDocument         bool `json:",omitempty"`
	}
	media := make([]mediaPart, 0)
	var system []string
	var providerPrefixes [][sha256.Size]byte
	providerDigest := sha256.New()
	if strings.TrimSpace(input.Instructions) != "" {
		system = append(system, strings.TrimSpace(input.Instructions))
	}
	for _, message := range input.Messages {
		if len(message.NativeReplay) > 0 || message.ProviderStateJSON != "" {
			lengths := [16]byte{}
			binary.BigEndian.PutUint64(lengths[:8], uint64(len(message.NativeReplay)))
			binary.BigEndian.PutUint64(lengths[8:], uint64(len(message.ProviderStateJSON)))
			providerDigest.Write(lengths[:])
			providerDigest.Write(message.NativeReplay)
			providerDigest.Write([]byte(message.ProviderStateJSON))
			var prefix [sha256.Size]byte
			providerDigest.Sum(prefix[:0])
			providerPrefixes = append(providerPrefixes, prefix)
		}
		if message.Role == "system" || message.Role == "developer" {
			if text := strings.TrimSpace(systemInstructionText(message)); text != "" {
				system = append(system, text)
			}
		}
		for _, part := range message.Parts {
			switch part.Kind {
			case llm.ContentPartFile:
				if len(part.SourceFileIDs) > 0 {
					hash := sha256.Sum256([]byte(part.Text))
					media = append(media, mediaPart{Kind: part.Kind, Hash: hex.EncodeToString(hash[:]), SourceFileIDs: part.SourceFileIDs})
				}
			case llm.ContentPartImage, llm.ContentPartDocument, llm.ContentPartAudio, llm.ContentPartVideo, llm.ContentPartAttachment:
				hash := sha256.Sum256(part.Data)
				contentHash := hex.EncodeToString(hash[:])
				if part.Reference != nil {
					contentHash = part.Reference.SHA256
				}
				media = append(media, mediaPart{part.Kind, part.MimeType, part.FileName, contentHash, part.SourceFileIDs, part.PageCount, part.DurationSeconds, part.ByteSize(), part.WorkspaceFile, part.ParsedDocument})
			}
		}
	}
	observation := contextInputObservation{
		Version: contextObservationVersion,
		StableSignature: contextObservationHash(struct {
			Identity, Instructions string
			Media                  []mediaPart
			Options                map[string]any
			Tools                  []llm.ToolDefinition
			DisableTools           bool
			NativeTools            map[string]string `json:",omitempty"`
		}{identity, strings.Join(system, "\n\n"), media, input.Options, input.Tools, input.DisableTools, input.NativeToolKeys}),
		EstimatedTokens:    estimateGenerateInputTokens(input),
		ProviderStateCount: len(providerPrefixes),
		providerPrefixes:   providerPrefixes,
	}
	if len(providerPrefixes) > 0 {
		observation.ProviderStateHash = hex.EncodeToString(providerPrefixes[len(providerPrefixes)-1][:])
	}
	return observation
}

func fullContextObservationInput(input llm.GenerateInput, fullMessages []llm.Message) llm.GenerateInput {
	if input.PreviousResponseID != "" {
		input.Messages = fullMessages
		input.PreviousResponseID = ""
		if strings.TrimSpace(input.Instructions) != "" {
			_, input.Messages = extractOpenAIResponsesInstructions(input.Messages)
		}
	}
	return input
}

func (o contextInputObservation) estimate(current contextInputObservation) (int64, bool) {
	// Version 1 included native state in StableSignature. It can still match
	// a version 2 signature when the measured request had no native state.
	if (o.Version != 1 && o.Version != contextObservationVersion) ||
		o.InputTokens <= 0 || o.StableSignature == "" || o.StableSignature != current.StableSignature {
		return current.EstimatedTokens, false
	}
	if o.ProviderStateCount < 0 || o.ProviderStateCount > len(current.providerPrefixes) {
		return current.EstimatedTokens, false
	}
	if o.ProviderStateCount > 0 && hex.EncodeToString(current.providerPrefixes[o.ProviderStateCount-1][:]) != o.ProviderStateHash {
		return current.EstimatedTokens, false
	}
	if tokens := o.InputTokens + current.EstimatedTokens - o.EstimatedTokens; tokens > 0 {
		return tokens, true
	}
	return current.EstimatedTokens, false
}

// contextInputMeter shares the same calibration across persisted and temporary
// histories. The current run's trusted measurements take precedence.
type contextInputMeter struct {
	identity string
	prior    []contextInputObservation // newest ancestor first
	observed []contextInputObservation // upstream call order
}

func (m *contextInputMeter) estimate(input llm.GenerateInput) int64 {
	return m.estimateDescribed(describeContextInput(m.identity, input, nil))
}

func (m *contextInputMeter) estimateDescribed(current contextInputObservation) int64 {
	for index := len(m.observed) - 1; index >= 0; index-- {
		if tokens, ok := m.observed[index].estimate(current); ok {
			return tokens
		}
	}
	for _, observed := range m.prior {
		if tokens, ok := observed.estimate(current); ok {
			return tokens
		}
	}
	return current.EstimatedTokens
}

func (m *contextInputMeter) record(current contextInputObservation, usage llm.Usage) {
	if usage.HasObservedInput() {
		current.InputTokens = usage.InputTokens + usage.CacheReadTokens + usage.CacheWriteTokens
		current.providerPrefixes = nil
		m.observed = append(m.observed, current)
	}
}

// contextInputBaselines reads only measurements owned by assistants on this
// ancestor path. A snapshot boundary intentionally does not limit this lookup:
// its changed system summary already invalidates incompatible observations.
func (s *Service) contextInputBaselines(ctx context.Context, scope repository.HistoricalMessageScope) []contextInputObservation {
	var observations []contextInputObservation
	if s != nil && s.repo != nil && scope.Valid() {
		items, err := s.repo.ListRecentContextArtifacts(ctx, repository.ContextArtifactListFilter{
			Scope: scope, Kinds: []model.ContextArtifactKind{model.ContextArtifactInputObservation}, Limit: 20,
		})
		if err == nil {
			for _, item := range items {
				var observation contextInputObservation
				if json.Unmarshal([]byte(item.MetadataJSON), &observation) == nil {
					observations = append(observations, observation)
				}
			}
		}
	}
	return observations
}

// contextTokenEstimate reports the latest request's context, independently of
// the sum of billed calls. Only output text actually retained by the application
// is added; hidden reasoning/output already included by providers is not added
// a second time as a separate billing counter.
func (r *messageGenerationRunner) contextTokenEstimate(text, reasoning string, fallback int64) int64 {
	inputTokens := r.usage.latestContextInputTokens(fallback)
	return inputTokens + tokenestimate.Estimate(text) + tokenestimate.Estimate(reasoning)
}

func (r *messageGenerationRunner) persistContextObservation(ctx context.Context, assistant *model.Message) {
	if r == nil || r.service == nil || r.service.repo == nil || assistant == nil || assistant.ID == 0 || len(r.contextMeter.observed) == 0 {
		return
	}
	items := make([]model.ContextArtifact, 0, len(r.contextMeter.observed))
	for _, observation := range r.contextMeter.observed {
		raw, err := json.Marshal(observation)
		if err != nil {
			continue
		}
		items = append(items, model.ContextArtifact{
			ConversationID: r.input.ConversationID, UserID: r.input.UserID, MessageID: assistant.ID, RunID: r.runID,
			Kind: model.ContextArtifactInputObservation, SourceType: "upstream_request", SourceID: observation.StableSignature,
			SourceTitle: "Upstream input observation", MetadataJSON: string(raw), TokenEstimate: observation.InputTokens,
		})
	}
	r.service.applyContextArtifactRetention(items)
	if err := r.service.repo.CreateContextArtifacts(ctx, items); err != nil && r.service.logger != nil {
		r.service.logger.Warn("context_input_observation_persist_failed", zap.Uint("message_id", assistant.ID), zap.Error(err))
	}
}
