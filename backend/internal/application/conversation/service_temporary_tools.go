package conversation

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

type temporaryGenerationResult struct {
	Output             *llm.GenerateOutput
	Usage              llm.Usage
	FirstTokenLatency  int64
	InitialObservation contextInputObservation
	// MCPToolUsage 聚合本次临时生成中成功的 MCP 调用；错误中断时也需带出已产生的上游费用。
	MCPToolUsage []MCPToolUsageItem
	// LLMCallCount 是成功返回的上游 LLM 调用数，供按次计费结算。
	LLMCallCount int
}

type temporaryGenerationInput struct {
	Request       TemporaryChatInput
	Route         *channel.ResolvedRoute
	RouteConfig   llm.RouteConfig
	InitialInput  llm.GenerateInput
	ContextBudget contextBudgetPolicy
	ContextMeter  contextInputMeter
	ToolRuntime   selectedToolRuntime
	TraceRecorder *messageTraceRecorder
	StartedAt     time.Time
	OnDelta       func(string) error
}

func (s *Service) runTemporaryGeneration(ctx context.Context, input temporaryGenerationInput) (temporaryGenerationResult, error) {
	request := input.Request
	route := input.Route
	routeConfig := input.RouteConfig
	initialInput := input.InitialInput
	toolRuntime := input.ToolRuntime
	traceRecorder := input.TraceRecorder
	startedAt := input.StartedAt
	onDelta := input.OnDelta
	cfg := s.cfg.Snapshot()
	totalUsage := llm.Usage{}
	totalServerToolUsage := map[string]int64(nil)
	var totalMCPToolUsage []MCPToolUsageItem
	firstTokenLatency := int64(0)
	llmCallCount := 0
	completedLLMCallCount := 0
	meter := input.ContextMeter
	var initialObservation contextInputObservation
	var nativeURLInput deepSeekURLInput

	runGenerate := func(currentInput llm.GenerateInput) (*llm.GenerateOutput, error) {
		currentInput = enforceTemporaryGenerateInput(currentInput)
		currentInput = enforceRouteGeneratePolicy(route.Protocol, currentInput)
		var fetchBudget deepSeekURLBudget
		if !nativeURLInput.prepared && len(deepSeekExplicitURLs(currentInput)) > 0 {
			fetchBudget = deepSeekURLBudget{route: route, estimate: followUpUsageBudgetEstimate(totalUsage, meter.estimate(currentInput), currentInput.Options)}
		}
		preparedInput, fetchUsage, fetchCalls, fetchErr := s.prepareDeepSeekURLInput(ctx, routeConfig, currentInput, request.UsageAuthorization, &nativeURLInput, fetchBudget)
		totalServerToolUsage = addServerSideToolUsage(totalServerToolUsage, fetchUsage)
		if len(fetchCalls) > 0 {
			appendUpstreamServerToolTrace(traceRecorder, upstreamServerToolCallRows(&llm.GenerateOutput{ServerToolCalls: fetchCalls}, request.ClientRunID))
		}
		if fetchErr != nil {
			return &llm.GenerateOutput{ServerSideToolUsage: totalServerToolUsage}, fetchErr
		}
		currentInput = preparedInput
		if err := validateGenerationInputMedia(routeConfig, currentInput); err != nil {
			return &llm.GenerateOutput{ServerSideToolUsage: totalServerToolUsage}, err
		}
		current := describeContextInput(meter.identity, currentInput, nil)
		estimate := meter.estimateDescribed(current)
		if err := input.ContextBudget.evaluate(currentInput, estimate).err(); err != nil {
			return &llm.GenerateOutput{ServerSideToolUsage: totalServerToolUsage}, err
		}
		// Each follow-up is independently billable. Reject a local input limit
		// before raising the budget reservation for this upstream call.
		if llmCallCount > 0 || len(nativeURLInput.parts) > 0 {
			budgetEstimate := followUpUsageBudgetEstimate(totalUsage, estimate, initialInput.Options)
			if len(nativeURLInput.parts) > 0 {
				budgetEstimate.NativeToolUsage = addServerSideToolUsage(nil, totalServerToolUsage)
				budgetEstimate.NativeToolUsage["deepseek.tool_fetch"]++
			}
			if err := s.ensureUsageBudgetCoversEstimate(ctx, request.UsageAuthorization, route, initialInput.Options, budgetEstimate); err != nil {
				return &llm.GenerateOutput{ServerSideToolUsage: totalServerToolUsage}, err
			}
		}

		var callText strings.Builder
		observedServerTools := make(map[string]string)
		transportInput, releaseTransport, transportErr := s.prepareAttachmentTransport(ctx, route.Protocol, request.UserID, currentInput)
		if transportErr != nil {
			return nil, transportErr
		}
		defer releaseTransport()
		currentInput = transportInput
		if traceRecorder != nil {
			traceRecorder.completeProcess()
		}
		var observedUsage llm.Usage
		var preambles streamedToolPreambles
		var thinkingRouter thinkingDeltaRouter
		emitVisible := func(delta string) error {
			if delta == "" {
				return nil
			}
			if firstTokenLatency == 0 {
				firstTokenLatency = time.Since(startedAt).Milliseconds()
			}
			if traceRecorder != nil {
				traceRecorder.completeProcess()
				traceRecorder.completeUpstreamThink()
			}
			callText.WriteString(delta)
			if onDelta != nil {
				return onDelta(delta)
			}
			return nil
		}
		emitThinking := func(delta string) {
			if traceRecorder != nil && delta != "" {
				traceRecorder.appendUpstreamReasoning(messageTraceThinkKindContent, delta, nil)
			}
		}
		llmCallCount++
		output, err := s.llmClient.GenerateStream(ctx, routeConfig, currentInput, func(event llm.GenerateStreamEvent) error {
			if event.ToolPreamble != "" {
				emitEvent(request.OnEvent, "tool_turn_started", nil)
				preambles.stage(traceRecorder, event)
				callText.Reset()
				thinkingRouter = thinkingDeltaRouter{}
			}
			if event.ServerToolCall != nil {
				syncStreamingServerToolTrace(traceRecorder, *event.ServerToolCall, request.ClientRunID, observedServerTools)
			}
			if event.Usage != (llm.Usage{}) {
				observedUsage = addLLMUsage(observedUsage, diffLLMUsage(event.Usage, observedUsage))
				if emitErr := emitLLMUsageEvent(request.OnEvent, addLLMUsage(totalUsage, observedUsage)); emitErr != nil {
					return emitErr
				}
			}
			if traceRecorder != nil && event.Reasoning != nil && event.Reasoning.Text != "" {
				traceRecorder.appendUpstreamReasoning(event.Reasoning.Kind, event.Reasoning.Text, reasoningPayload(event.Reasoning))
				if strings.EqualFold(strings.TrimSpace(event.Reasoning.Status), "completed") {
					traceRecorder.completeUpstreamThink()
				}
			}
			if event.ContentNormalized {
				return emitVisible(event.Delta)
			}
			visible, thinking := thinkingRouter.consume(event.Delta)
			emitThinking(thinking)
			return emitVisible(visible)
		})
		if output == nil {
			output = &llm.GenerateOutput{}
		}
		output.ProviderStateJSON = withDeepSeekURLContext(output.ProviderStateJSON, route.Protocol, nativeURLInput.parts)
		if err == nil {
			visible, thinking := thinkingRouter.flush()
			emitThinking(thinking)
			err = emitVisible(visible)
		}
		output.Text = visibleToolPreamble(output.Text, output.ContentNormalized)
		if output.Text == "" && !output.HasToolPreambles() {
			output.Text = callText.String()
		}
		if err == nil {
			finalizeStreamingOutputTrace(traceRecorder, output, request.ClientRunID, observedServerTools, &preambles)
		}
		output.Usage = addLLMUsage(observedUsage, diffLLMUsage(output.Usage, observedUsage))
		totalUsage = addLLMUsage(totalUsage, output.Usage)
		totalServerToolUsage = addServerSideToolUsage(totalServerToolUsage, output.ServerSideToolUsage)
		output.ServerSideToolUsage = totalServerToolUsage
		if err != nil {
			if !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, llm.ErrInputTooLarge) {
				s.routeResolver.MarkRouteFailure(ctx, route, err)
			}
			return output, err
		}
		s.routeResolver.MarkRouteSuccess(ctx, route)
		completedLLMCallCount++
		meter.record(current, output.Usage)
		if llmCallCount == 1 && len(meter.observed) > 0 {
			initialObservation = meter.observed[0]
		}
		return output, nil
	}

	output, err := runGenerate(initialInput)
	buildResult := func() temporaryGenerationResult {
		return temporaryGenerationResult{
			Output:             output,
			Usage:              totalUsage,
			FirstTokenLatency:  firstTokenLatency,
			InitialObservation: initialObservation,
			MCPToolUsage:       totalMCPToolUsage,
			LLMCallCount:       completedLLMCallCount,
		}
	}
	if err != nil {
		return buildResult(), err
	}

	messages := cloneLLMMessages(initialInput.Messages)
	remainingToolCalls := s.resolveMaxToolCallsPerRun()
	maxLLMCalls := s.resolveMaxLLMCallsPerRun()
	ledger := newToolExecutionLedger()
	runFollowUp := func(nextInput llm.GenerateInput) error {
		// Initial Responses messages already had their system instructions
		// extracted. A final-synthesis instruction must add to that prefix.
		previousInstructions := nextInput.Instructions
		applyOpenAIResponsesInstructions(route, routeConfig.Endpoint, &nextInput)
		if previousInstructions != "" && nextInput.Instructions != previousInstructions {
			nextInput.Instructions = previousInstructions + "\n\n" + nextInput.Instructions
		}
		next, err := runGenerate(nextInput)
		if next != nil && (!errors.Is(err, llm.ErrInputTooLarge) || next.Text != "") {
			output = next
		}
		return err
	}
	for promptPolicyForRoute(route).LocalTools && len(output.ToolCalls) > 0 && llmCallCount < maxLLMCalls && remainingToolCalls > 0 {
		pending := output.ToolCalls
		if len(pending) > remainingToolCalls {
			pending = pending[:remainingToolCalls]
		}
		assistantToolMessage := llm.Message{
			NativeReplay:          output.NativeReplay,
			NativeReasoningTokens: output.Usage.ReasoningTokens,
			ProviderStateJSON:     output.ProviderStateJSON,
			NativeContentTokens:   output.NativeContentTokens,
			Role:                  "assistant",
			Content:               output.Text,
			ToolCalls:             pending,
		}
		resultBudget := resolveToolResultTokenBudget(
			initialInput,
			messages,
			assistantToolMessage,
			route.UpstreamModel,
			route.ModelCapabilitiesJSON,
			cfg.ContextWindowFallbackTokens,
			meter.estimate,
		)
		toolResult := s.executeAssistantToolCalls(ctx, executeAssistantToolCallsInput{
			UserID:            request.UserID,
			ConversationID:    0,
			MessageID:         0,
			RequestID:         request.RequestID,
			RunID:             request.ClientRunID,
			ToolCalls:         pending,
			ToolCallLimit:     remainingToolCalls,
			AssistantPreamble: syncUpstreamOutputThinking(nil, output),
			TraceRecorder:     traceRecorder,
			ToolNameMap:       toolRuntime.nameMap,
			MCPBindings:       toolRuntime.mcpBindings,
			ToolSchemas:       toolRuntime.schemas,
			Ledger:            ledger,
			ResultTokenBudget: resultBudget,
			Ephemeral:         true,
		})
		totalMCPToolUsage = mergeMCPToolUsage(totalMCPToolUsage, toolResult.MCPToolUsage)
		remainingToolCalls -= len(toolResult.Rows)
		if toolResult.FatalErr != nil {
			return buildResult(), toolResult.FatalErr
		}
		if len(toolResult.ToolResults) == 0 {
			break
		}
		assistantToolMessage, resultMessage := toolFollowUpMessages(assistantToolMessage, output.ToolCalls, toolResult)
		messages = append(messages, assistantToolMessage, resultMessage)

		messages, _ = rebalanceToolFollowUpResults(initialInput, messages, route.UpstreamModel,
			route.ModelCapabilitiesJSON, cfg.ContextWindowFallbackTokens, meter.estimate)

		followUp := initialInput
		followUp.Messages = messages
		if llmCallCount+1 >= maxLLMCalls {
			followUp.Messages = buildFinalToolSynthesisMessages(messages, "The maximum number of LLM calls for this run has been reached. Stop calling tools and produce the final answer based on the tool results already available.")
			followUp.Tools = nil
			followUp.DisableTools = true
		}
		if err = runFollowUp(followUp); err != nil {
			return buildResult(), err
		}
	}

	if promptPolicyForRoute(route).LocalTools && len(output.ToolCalls) > 0 && remainingToolCalls <= 0 && llmCallCount < maxLLMCalls {
		finalInput := initialInput
		finalInput.Messages = buildFinalToolSynthesisMessages(messages, "The maximum number of tool calls for this run has been reached. Stop calling tools and produce the final answer based on the tool results already available.")
		finalInput.Tools = nil
		finalInput.DisableTools = true
		if err = runFollowUp(finalInput); err != nil {
			return buildResult(), err
		}
	}

	return buildResult(), nil
}
