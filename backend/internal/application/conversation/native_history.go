package conversation

import (
	"context"
	"strings"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

type replayHistory struct {
	items map[uint]replayTurn
	// A native continuation cannot also inject its portable tool results.
	withoutEvidence []llm.Message
	required        map[uint]string
}

type replayTurn struct {
	checkpoint  *nativeCheckpoint
	interrupted bool
}

// A later ordinary question can recall results through semantic retrieval
// even when the same call is already present in native history. Suppress
// only evidence backed by a successfully projected step. On a prefix miss,
// project returns false and the unchanged portable plan wins.
func (h *replayHistory) uniqueArtifacts(artifacts []model.ContextArtifact) []model.ContextArtifact {
	var filtered []model.ContextArtifact
	for i, artifact := range artifacts {
		cp := h.items[artifact.MessageID].checkpoint
		if artifact.SourceType != "tool_call" || cp == nil || !cp.hasResult(artifact.SourceID) {
			if filtered != nil {
				filtered = append(filtered, artifact)
			}
			continue
		}
		if filtered == nil {
			filtered = make([]model.ContextArtifact, i, len(artifacts))
			copy(filtered, artifacts[:i])
			required := make(map[uint]string, len(h.required)+1)
			for key, value := range h.required {
				required[key] = value
			}
			h.required = required
		}
		h.required[artifact.MessageID] = artifact.RunID
	}
	if filtered == nil {
		return artifacts
	}
	return filtered
}

func (s *Service) nativeHistory(ctx context.Context, input messageRoutePromptInput, route *channel.ResolvedRoute) *replayHistory {
	if route == nil || route.Protocol == llm.AdapterChat01ChatCompletions || input.CameraQuestion {
		return nil
	}
	var history *replayHistory
	var checkpoints map[uint]*nativeCheckpoint
	for i := len(input.DomainMessages) - 1; i >= 0; i-- {
		m := input.DomainMessages[i]
		if !isNativeCheckpointState(m.ProviderStateJSON) || m.UserID != input.UserID ||
			(m.Status != "success" && !isContinuedAssistant(input.DomainMessages, i)) {
			continue
		}
		if checkpoints == nil {
			// Respect the user's cross-turn preference even on adapters that
			// do not use the legacy plaintext reasoning_content field.
			if pref, err := s.getUserSettingCached(ctx, input.UserID, reasoningContentPassbackSettingKey); err != nil || pref == "false" {
				return nil
			}
			if input.loadReplay != nil {
				checkpoints = input.loadReplay()
			} else {
				checkpoints = s.loadNativeCheckpoints(ctx, input.Config, input.DomainMessages)
			}
			if len(checkpoints) == 0 {
				return nil
			}
		}
		cp := checkpoints[m.ID]
		if !cp.matches(route) || cp.Steps[0].Dynamic != nil && *cp.Steps[0].Dynamic != input.replayScope {
			continue
		}
		if history == nil {
			history = &replayHistory{items: make(map[uint]replayTurn), required: input.Continuation.targets}
		}
		history.items[m.ID] = replayTurn{checkpoint: cp, interrupted: canContinueAssistant(m)}
	}
	if history == nil {
		return nil
	}
	// An interruption may include more hosted activity than the last
	// completed step. Do not lose that evidence by resuming an earlier step.
	for id := range history.required {
		if history.items[id].checkpoint == nil {
			return nil
		}
	}
	for _, call := range input.Continuation.calls {
		turn := history.items[call.MessageID]
		if turn.checkpoint == nil || !turn.checkpoint.hasResult(call.ToolCallID) {
			return nil
		}
	}
	return history
}

func (cp *nativeCheckpoint) hasResult(id string) bool {
	if id == "" {
		return false
	}
	for _, step := range cp.Steps {
		for _, result := range step.Results {
			if result.ToolCallID == id {
				return true
			}
		}
		for _, hosted := range step.Hosted {
			if hosted == id {
				return true
			}
		}
	}
	return false
}

func (h *replayHistory) mark(messages []llm.Message, domain []model.Message) {
	if h == nil {
		return
	}
	index := 0
	for _, m := range domain {
		if !isPromptHistoryMessage(m) {
			continue
		}
		if _, ok := h.items[m.ID]; ok {
			messages[index].ReplaySourceID = m.ID
		}
		index++
	}
}

func portableReplayMessages(messages []llm.Message) []llm.Message {
	out := cloneLLMMessages(messages)
	for i := range out {
		out[i].ReplaySourceID = 0
	}
	return mergeConsecutiveSameRoleMessages(dropEmptyAssistantTurns(out))
}

func (turn replayTurn) expand(visible llm.Message) ([]llm.Message, bool) {
	var out []llm.Message
	for i, step := range turn.checkpoint.Steps {
		if len(step.Calls) != 0 {
			if !hasAllToolCallResults(step.Calls, step.Results) || len(step.Native) == 0 {
				return nil, false
			}
		} else if i != len(turn.checkpoint.Steps)-1 || len(step.Results) != 0 || turn.interrupted {
			return nil, false
		}
		out = append(out, llm.Message{Role: "assistant", Content: step.Text, NativeReplay: step.Native,
			NativeReasoningTokens: step.ReasoningTokens, NativeContentTokens: step.ContentTokens, ProviderStateJSON: step.ProviderState, ToolCalls: step.Calls})
		if len(step.Results) > 0 {
			out = append(out, llm.Message{Role: "tool", ToolResults: step.Results})
		}
	}
	last := turn.checkpoint.Steps[len(turn.checkpoint.Steps)-1]
	if !turn.interrupted {
		if len(last.Calls) != 0 || visible.Content != last.Text {
			return nil, false
		}
		return out, false
	}
	// A partial visible answer is useful, but cannot be turned into a
	// fabricated signed item. Keep the user's continue instruction after it.
	partial := strings.TrimSpace(visible.Content)
	for _, step := range turn.checkpoint.Steps {
		if text := strings.TrimSpace(step.Text); text != "" {
			partial = strings.TrimSpace(strings.TrimPrefix(partial, text))
		}
	}
	if partial != "" {
		out = append(out, llm.Message{Role: "assistant", Content: partial})
	}
	return out, partial == ""
}

// Process the branch from left to right. Earlier mutations invalidate affected
// prefixes without changing the stored history or any sibling's projection.
func (h *replayHistory) project(input llm.GenerateInput, servers map[string]uint) ([]llm.Message, string, bool) {
	digest := newNativeDigest(input, servers)
	out := make([]llm.Message, 0, len(input.Messages))
	appendMessage := func(m llm.Message) {
		out = append(out, m)
		digest.add(m)
	}
	replayed := false
	required := len(h.required)
	for i := 0; i < len(input.Messages); i++ {
		m := input.Messages[i]
		turn, ok := h.items[m.ReplaySourceID]
		if ok && turn.checkpoint.Prefix == digest.hex() {
			steps, skipContinue := turn.expand(m)
			if len(steps) > 0 {
				if _, needed := h.required[m.ReplaySourceID]; needed {
					required--
				}
				for _, item := range steps {
					appendMessage(item)
				}
				replayed = true
				if skipContinue && i+1 < len(input.Messages) && input.Messages[i+1].ResumeControl &&
					!hasUserFiles(input.Messages[i+1]) {
					i++
				}
				continue
			}
		}
		if m.ReplaySourceID != 0 {
			m.ReplaySourceID = 0
			if strings.TrimSpace(m.Content) == "" && len(m.Parts) == 0 {
				continue
			}
		}
		appendMessage(m)
	}
	return out, digest.hex(), replayed && required == 0
}

func hasUserFiles(m llm.Message) bool {
	for _, p := range m.Parts {
		if p.Kind != llm.ContentPartText || len(p.SourceFileIDs) > 0 {
			return true
		}
	}
	return false
}
