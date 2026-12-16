package conversation

import (
	"context"
	"errors"
	"strings"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"go.uber.org/zap"
)

// A schema or authorization failure is not an invitation to retry. Restrict
// recovery to a provider explicitly rejecting the replayed material before
// accepting the request. A broken SSE stream can have effects we never saw.
func rejectedNativeReplay(err error) bool {
	var upstream *llm.UpstreamError
	if llm.RequestWasAccepted(err) || !errors.As(err, &upstream) ||
		(upstream.StatusCode != 400 && upstream.StatusCode != 422) {
		return false
	}
	detail := strings.ToLower(upstream.Message + " " + upstream.Body)
	for _, marker := range []string{"invalid_encrypted_content", "could not decrypt the provided encrypted_content",
		"encrypted content could not be verified", "encrypted content could not be decrypted",
		"encrypted reasoning or compaction content from multiple providers", "corrupted thought signature",
		"invalid thought signature", "invalid thought_signature", "invalid signature in thinking",
		"invalid `signature` in `thinking`", "block is bound to a different conversation",
		"thinking` blocks in the latest assistant message cannot be modified"} {
		if strings.Contains(detail, marker) {
			return true
		}
	}
	// Strict compatible gateways can reject just the structured reasoning field.
	for _, field := range []string{"reasoning_details", "reasoning.encrypted_content", "thoughtsignature", "thought_signature", "encrypted_content", "redacted_thinking"} {
		if !strings.Contains(detail, field) {
			continue
		}
		for _, msg := range []string{"not permitted", "unknown parameter", "unrecognized", "not supported", "invalid signature", "failed verification", "invalid value", "cannot be modified"} {
			if strings.Contains(detail, msg) {
				return true
			}
		}
	}
	return false
}

func (r *messageGenerationRunner) canRecoverReplay(err error) bool {
	return !r.replayRetried && r.llmRequestCount < r.maxLLMCalls &&
		r.lastAttemptObservation.canRetry(err, rejectedNativeReplay)
}

func (r *messageGenerationRunner) reportReplayRecovery(ctx context.Context) {
	r.replayRetried = true
	if r.service.logger != nil {
		// Provider diagnostics can echo the encrypted value. Log no response body.
		r.service.logger.Info("chat_retry_without_native_state", zap.Uint("conversation_id", r.input.ConversationID),
			zap.String("protocol", r.routeConfig.Protocol))
	}
}

func (r *messageGenerationRunner) retryPortable(ctx context.Context, plan *routeGenerationPlan) (*llm.GenerateOutput, error) {
	fallback := r.service.prepareRouteGeneration(ctx, *plan.portable)
	fallback.generateInput.ResponsesBackground = plan.generateInput.ResponsesBackground
	if err := fallback.budgetDecision.err(); err != nil {
		return nil, err
	}
	if err := r.service.ensureUsageBudgetCoversEstimate(ctx, r.input.UsageAuthorization, plan.route, fallback.filteredOptions,
		usageBudgetEstimate{InputTokens: fallback.estimatedPromptTokens, OutputTokens: messageRequestMaxOutputTokens(fallback.filteredOptions)}); err != nil {
		return nil, err
	}
	r.reportReplayRecovery(ctx)
	*plan = fallback
	r.contextMeter = fallback.contextMeter
	r.contextBudget = fallback.contextBudget
	if r.traceRecorder != nil {
		r.traceRecorder.recordPromptTrace(buildMessagePromptTrace(messagePromptTraceInput{
			Plan: fallback.promptPlan.Trace, Mode: "full_retry", PromptFingerprint: fallback.statefulPrefixFingerprint,
			StatefulDecision: statefulResponseDecision{DisabledReason: "native_replay_rejected"},
			SentMessages:     fallback.generateInput.Messages, FullMessages: fallback.fullLLMMessages,
		}))
	}
	return r.generate(ctx, fallback.generateInput, fallback.fullLLMMessages)
}

func hasNativeItems(messages []llm.Message) bool {
	for _, msg := range messages {
		if len(msg.NativeReplay) > 0 {
			return true
		}
	}
	return false
}
