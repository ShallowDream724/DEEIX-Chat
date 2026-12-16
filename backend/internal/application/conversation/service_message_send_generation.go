package conversation

import (
	"context"
	"strings"
	"time"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	platformtracing "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/observability/tracing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/pkg/traceid"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/deepseekmodel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
)

// routeGenerationMode 区分首个路由的提示词规划与路由故障转移后的重建。
type routeGenerationMode int

const (
	routeGenerationInitial routeGenerationMode = iota
	routeGenerationFailover
)

// routeGenerationContext 汇集与具体路由无关、整条消息共享的请求形状输入。
type routeGenerationContext struct {
	parentPublicID          string
	input                   SendMessageInput
	conversation            *model.Conversation
	cfg                     config.Config
	tools                   []llm.ToolDefinition
	promptCacheSessionKey   string
	statefulContextConfig   string
	statefulContextState    string
	normalizedBranchReason  string
	attributionReferer      string
	attributionTitle        string
	contextObservationScope repository.HistoricalMessageScope
	requestDateContext      func() string
}

type routeGenerationPreparationInput struct {
	Generation               routeGenerationContext
	Route                    *channel.ResolvedRoute
	PromptPlan               PromptPlan
	ReasoningContentPassback bool
	Mode                     routeGenerationMode
	TraceRecorder            *messageTraceRecorder
}

// routeGenerationPlan 是一条路由上首次上游调用的完整请求形状。
type routeGenerationPlan struct {
	replayPrefix             string
	portable                 *routeGenerationPreparationInput
	route                    *channel.ResolvedRoute
	routeConfig              llm.RouteConfig
	promptPlan               PromptPlan
	reasoningContentPassback bool
	filteredOptions          map[string]any
	// reasoningEffort 是本路由生效的规范推理档位；模型在该协议上没有推理能力时为空。
	reasoningEffort string
	// llmMessages 是工具回灌追加前的完整上下文；fullLLMMessages 是它在剥离
	// Responses instructions 与有状态续传裁剪之前的副本，用于续传指纹与账单输入估算。
	llmMessages               []llm.Message
	fullLLMMessages           []llm.Message
	generateInput             llm.GenerateInput
	estimatedPromptTokens     int64
	contextBudget             contextBudgetPolicy
	budgetDecision            contextBudgetDecision
	statefulPrefixFingerprint string
	statefulDecision          statefulResponseDecision
	statefulContinuation      bool
	promptMode                string
	promptShape               promptShape
	contextMeter              contextInputMeter
}

// prepareRouteGeneration 把路由级提示词规划固化为一次上游调用的请求形状：过滤模型参数、配置提示词
// 缓存、检查完整上下文预算、剥离 Responses instructions，并计算有状态续传指纹。
// 首个路由额外决定是否沿用 previous_response_id；故障转移后的路由总是发送完整上下文。
func (s *Service) prepareRouteGeneration(ctx context.Context, input routeGenerationPreparationInput) routeGenerationPlan {
	gen := input.Generation
	route := input.Route
	promptPlan := input.PromptPlan
	reasoningContentPassback := input.ReasoningContentPassback
	mode := input.Mode
	traceRecorder := input.TraceRecorder
	cfg := gen.cfg
	messageInput := gen.input
	conversation := gen.conversation
	plan := routeGenerationPlan{
		route:                    route,
		routeConfig:              messageRouteConfig(route, gen.attributionReferer, gen.attributionTitle, cfg),
		promptPlan:               promptPlan,
		reasoningContentPassback: reasoningContentPassback,
	}

	if messageInput.CameraMode != "" && plan.routeConfig.InputLimits != nil {
		limits := *plan.routeConfig.InputLimits
		if limits.ImageCount <= 0 || limits.ImageCount > 8 {
			limits.ImageCount = 8
		}
		plan.routeConfig.InputLimits = &limits
	}
	llmMessages := withDeepSeekRequestDate(promptPlan.Messages, route, gen.requestDateContext)
	if deepseekmodel.IsFlash(route.UpstreamModel) {
		llmMessages = restoreDeepSeekURLContext(llmMessages)
	}
	filteredOptions, reasoningEffort := resolveChatModelOptions(messageInput.Options, route.Protocol, modelOptionPolicyConfig{
		UpstreamModel:         route.UpstreamModel,
		Mode:                  cfg.ModelOptionPolicyMode,
		AllowedPathsJSON:      cfg.ModelOptionAllowedPaths,
		DeniedPathsJSON:       cfg.ModelOptionDeniedPaths,
		ModelCapabilitiesJSON: route.ModelCapabilitiesJSON,
		CatalogReasoning:      route.CatalogReasoning,
		Controls:              messageInput.Controls,
	})
	filteredOptions = restrictDeepSeekToolsForRoute(route, filteredOptions)
	filteredOptions = withMessageRouteReasoningPassbackOptions(
		filteredOptions,
		messageInput.Options,
		route,
		reasoningContentPassback,
		llmMessages,
	)
	var promptCacheKey string
	promptCacheKey, filteredOptions, llmMessages = configureOpenAIPromptCacheRequestForRoute(
		route,
		gen.promptCacheSessionKey,
		filteredOptions,
		llmMessages,
	)
	generateInput := llm.GenerateInput{
		UserID:                 messageInput.UserID,
		RequestID:              strings.TrimSpace(messageInput.RequestID),
		ConversationID:         messageInput.ConversationID,
		ConversationPublicID:   strings.TrimSpace(conversation.PublicID),
		ConversationSessionKey: strings.TrimSpace(conversation.SessionKey),
		PromptCacheKey:         promptCacheKey,
		Messages:               cloneLLMMessages(llmMessages),
		Tools:                  gen.tools,
		Options:                filteredOptions,
		NativeToolKeys:         authorizedNativeToolKeys(route.Protocol, filteredOptions, route.ModelCapabilitiesJSON, route.UpstreamModel),
	}
	generateInput.NativeFiles, _ = deepSeekNativeFilesPolicy(route)
	generateInput = enforceRouteGeneratePolicy(route.Protocol, generateInput)
	if h := promptPlan.replay; h != nil {
		// Defer planning the fallback until it is needed. In the usual case
		// there is no second budget or database lookup.
		plain := input
		plain.PromptPlan.replay = nil
		plain.PromptPlan.Messages = portableReplayMessages(promptPlan.Messages)
		plain.TraceRecorder = nil
		plain.Mode = routeGenerationFailover
		if h.withoutEvidence != nil {
			current := withDeepSeekRequestDate(h.withoutEvidence, route, gen.requestDateContext)
			_, _, generateInput.Messages = configureOpenAIPromptCacheRequestForRoute(route, gen.promptCacheSessionKey, filteredOptions, current)
		}
		projected, prefix, ok := h.project(generateInput, promptPlan.toolServers)
		if !ok {
			plain.TraceRecorder = traceRecorder
			plain.Mode = mode
			return s.prepareRouteGeneration(ctx, plain)
		}
		plan.portable = &plain
		plan.replayPrefix = prefix
		llmMessages = projected
		if deepseekmodel.IsFlash(route.UpstreamModel) {
			llmMessages = restoreDeepSeekURLContext(llmMessages)
		}
		generateInput.Messages = cloneLLMMessages(llmMessages)
		generateInput.Options = withMessageRouteReasoningPassbackOptions(filteredOptions, messageInput.Options, route, reasoningContentPassback, llmMessages)
		filteredOptions = generateInput.Options
	} else if route.Protocol != llm.AdapterChat01ChatCompletions {
		digest := newNativeDigest(generateInput, promptPlan.toolServers)
		for _, m := range generateInput.Messages {
			digest.add(m)
		}
		plan.replayPrefix = digest.hex()
	}
	plan.contextMeter = contextInputMeter{
		identity: contextObservationRouteIdentity(route, gen.statefulContextConfig),
		prior:    s.contextInputBaselines(ctx, gen.contextObservationScope),
	}
	if supportsOpenAIResponsesBackgroundMode(route) {
		generateInput.ResponsesBackground = true
	}
	fullLLMMessages := cloneLLMMessages(llmMessages)
	applyOpenAIResponsesInstructions(route, plan.routeConfig.Endpoint, &generateInput)
	plan.estimatedPromptTokens = plan.contextMeter.estimate(generateInput)
	plan.contextBudget = resolveContextBudgetPolicy(cfg, route.UpstreamModel, route.ModelCapabilitiesJSON, generateInput.Options)
	plan.budgetDecision = plan.contextBudget.evaluate(generateInput, plan.estimatedPromptTokens)
	if plan.portable != nil && plan.budgetDecision.err() != nil {
		plain := s.prepareRouteGeneration(ctx, *plan.portable)
		if plain.budgetDecision.err() == nil {
			return plain
		}
	}
	plan.statefulPrefixFingerprint = buildPromptStateFingerprint(promptStateFingerprintInput{
		AssistantPublicID: gen.parentPublicID,
		RouteIdentity:     plan.contextMeter.identity,
		Protocol:          route.Protocol,
		Endpoint:          plan.routeConfig.Endpoint,
		UpstreamID:        route.UpstreamID,
		UpstreamModel:     route.UpstreamModel,
		PlatformModelName: conversation.Model,
		ContextConfig:     gen.statefulContextConfig,
		ContextState:      gen.statefulContextState,
		Messages:          promptStatePrefixMessages(fullLLMMessages),
		Tools:             gen.tools,
		Options:           filteredOptions,
	})

	switch mode {
	case routeGenerationInitial:
		plan.statefulDecision = resolveStatefulPreviousResponseID(
			route,
			gen.normalizedBranchReason,
			conversation.LastResponseID,
			conversation.LastPromptFingerprint,
			plan.statefulPrefixFingerprint,
			filteredOptions,
		)
		// 有状态续传只裁剪发送的消息，上游仍按完整上下文计输入，规划预估保持完整形状。
		plan.statefulContinuation = applyStatefulResponseContinuation(plan.routeConfig.Endpoint, plan.statefulDecision, &generateInput)
		plan.promptMode = "full"
		if strings.TrimSpace(generateInput.PreviousResponseID) != "" {
			plan.promptMode = "stateful"
		}
	case routeGenerationFailover:
		plan.statefulDecision = statefulResponseDecision{DisabledReason: "route_failover"}
		plan.promptMode = "route_failover"
	}
	plan.promptShape = summarizePromptShape(plan.promptMode, generateInput.Messages, fullLLMMessages, generateInput.PreviousResponseID)
	if traceRecorder != nil {
		traceRecorder.recordPromptTrace(buildMessagePromptTrace(messagePromptTraceInput{
			Plan:               plan.promptPlan.Trace,
			Mode:               plan.promptMode,
			PromptFingerprint:  plan.statefulPrefixFingerprint,
			StatefulDecision:   plan.statefulDecision,
			SentMessages:       generateInput.Messages,
			FullMessages:       fullLLMMessages,
			PreviousResponseID: generateInput.PreviousResponseID,
		}))
	}

	plan.filteredOptions = filteredOptions
	plan.reasoningEffort = reasoningEffort
	plan.llmMessages = llmMessages
	plan.fullLLMMessages = fullLLMMessages
	plan.generateInput = generateInput
	return plan
}

// messageGenerationRunner 执行一条消息内的每次上游 LLM 调用，并累计跨调用的运行观测：
// 请求计数、用量、可见输出、首字延迟与后台 Responses 恢复状态。中断收尾与最终结果都从这里读取。
type messageGenerationRunner struct {
	route           *channel.ResolvedRoute
	nativeURLInput  deepSeekURLInput
	nativeToolUsage map[string]int64
	service         *Service
	input           SendMessageInput
	runID           string
	startedAt       time.Time
	latencyTiming   *sendLatencyTiming
	preferStream    bool
	onDelta         func(string) error
	maxLLMCalls     int
	usage           *messageUsageAccumulator
	traceRecorder   *messageTraceRecorder
	// routeConfig 是当前路由的调用配置，路由故障转移时随之更新。
	routeConfig llm.RouteConfig

	llmRequestCount       int
	completedLLMCallCount int
	upstreamCallStarted   bool
	// attemptHadSideEffect 表示当前路由上已有用量、推理或工具事件产生，此后不得再切换路由重试。
	attemptHadSideEffect        bool
	visibleDeltaCount           int
	firstVisibleDeltaLatencyMS  int64
	streamedText                strings.Builder
	responsesBackgroundRecovery openAIResponsesBackgroundRecoveryState
	lastAttemptObservation      *generationAttemptObservation
	contextBudget               contextBudgetPolicy
	contextMeter                contextInputMeter
	contextObservation          contextInputObservation
	interruptedNativeToolRows   []model.ToolCall
	replayRetried               bool
}

// emitVisibleDelta 把一段可见增量交给客户端回调，并记录首字延迟与累计可见文本。
func (r *messageGenerationRunner) emitVisibleDelta(delta string) error {
	if delta == "" {
		return nil
	}
	r.visibleDeltaCount++
	if r.firstVisibleDeltaLatencyMS == 0 {
		r.firstVisibleDeltaLatencyMS = time.Since(r.startedAt).Milliseconds()
		if r.firstVisibleDeltaLatencyMS < 0 {
			r.firstVisibleDeltaLatencyMS = 0
		}
	}
	if r.traceRecorder != nil {
		r.traceRecorder.completeProcess()
		r.traceRecorder.completeUpstreamThink()
	}
	if err := r.onDelta(delta); err != nil {
		return err
	}
	r.streamedText.WriteString(delta)
	return nil
}

// beginRouteFailover 切换到新路由：重置只属于上一路由的观测，已累计的用量与调用计数保留。
func (r *messageGenerationRunner) beginRouteFailover(routeConfig llm.RouteConfig) {
	r.routeConfig = routeConfig
	r.attemptHadSideEffect = false
	r.streamedText.Reset()
}

func (r *messageGenerationRunner) warn(ctx context.Context, event string, route *channel.ResolvedRoute, err error) {
	if r.service.logger == nil {
		return
	}
	r.service.logger.Warn(event,
		zap.String("trace_id", traceid.FromContext(ctx)),
		zap.Uint("conversation_id", r.input.ConversationID),
		zap.String("protocol", route.Protocol),
		zap.String("upstream_name", route.UpstreamName),
		zap.Error(err),
	)
}

// generationCall 是一次上游调用的局部观测：本次可见文本、流式用量与可重试性判断。
type generationCall struct {
	runner              *messageGenerationRunner
	observation         *generationAttemptObservation
	visibleText         strings.Builder
	thinkingRouter      *thinkingDeltaRouter
	streamUsage         llm.Usage
	observedServerTools map[string]string
	streamedServerTools interruptedServerTools
	preambles           streamedToolPreambles
	firstEventTiming    *upstreamFirstEventTiming
}

func (c *generationCall) emitVisibleDelta(delta string) error {
	if delta != "" {
		c.observation.markObservable()
	}
	if err := c.runner.emitVisibleDelta(delta); err != nil {
		return err
	}
	c.visibleText.WriteString(delta)
	c.runner.usage.recordCallVisibleText(delta)
	return nil
}

// finalizeNonStreamingOutput 把非流式返回同步进 trace，并按需把正文作为一次性可见增量发出。
func (c *generationCall) finalizeNonStreamingOutput(output *llm.GenerateOutput, emitVisible bool) error {
	if output == nil {
		return nil
	}
	r := c.runner
	if r.traceRecorder != nil && r.traceRecorder.enabled() && r.traceRecorder.onEvent != nil &&
		(output.Reasoning != nil || len(output.ServerToolCalls) > 0) {
		c.observation.markObservable()
	}
	r.usage.recordCallReasoningText(outputReasoningContent(output))
	for _, item := range output.ProcessOrder {
		if item.AssistantText != "" {
			r.usage.recordCallVisibleText(visibleToolPreamble(item.AssistantText, output.ContentNormalized))
		}
	}
	cleanText, _ := syncUpstreamOutputTrace(r.traceRecorder, output, r.runID)
	if r.input.CameraMode != "" {
		cleanText = cameraFinalText(output)
	}
	output.Text = cleanText
	if emitVisible {
		return c.emitVisibleDelta(cleanText)
	}
	r.usage.recordCallVisibleText(cleanText)
	return nil
}

// handleStreamEvent 消费一条上游流式事件：换算用量增量、转发媒体与推理事件、同步服务端工具 trace，
// 并把正文增量路由到可见文本或思考轨迹。
func (c *generationCall) handleStreamEvent(generationCtx context.Context, currentInput llm.GenerateInput, event llm.GenerateStreamEvent) error {
	r := c.runner
	if c.firstEventTiming != nil && !c.firstEventTiming.recorded {
		c.firstEventTiming.record(time.Now(), streamEventTimingKind(event), false)
	}
	if currentInput.ResponsesBackground {
		if responseID := strings.TrimSpace(event.ResponseID); responseID != "" {
			r.responsesBackgroundRecovery.ResponseID = responseID
		}
	}
	if event.ServerToolCall != nil {
		r.attemptHadSideEffect = true
		c.observation.markObservable()
		c.streamedServerTools.observe(*event.ServerToolCall)
	}
	if r.service.isMessageGenerationCanceled(generationCtx, r.runID) {
		return ErrMessageGenerationCanceled
	}
	if event.Usage != (llm.Usage{}) {
		r.attemptHadSideEffect = true
		c.observation.markObservable()
		// 上游流式 usage 通常是“本次 LLM 调用累计值”，但一条消息可能包含多轮 LLM 调用。
		// 这里先换算成本次调用内增量，再累加成本轮消息总量，保证实时展示和最终账单口径一致。
		usageDelta := diffLLMUsage(event.Usage, c.streamUsage)
		// Keep the largest per-call snapshot so duplicate or older cumulative
		// events cannot make the next snapshot charge the same interval again.
		c.streamUsage = addLLMUsage(c.streamUsage, usageDelta)
		r.usage.observeContextInput(c.streamUsage)
		if currentInput.ResponsesBackground {
			r.responsesBackgroundRecovery.ObservedUsage = c.streamUsage
		}
		currentUsage := r.usage.addObservedUsage(usageDelta)
		if r.input.OnEvent != nil {
			if err := emitLLMUsageEvent(r.input.OnEvent, currentUsage); err != nil {
				return err
			}
		}
	}
	if event.GeneratedImage != nil {
		r.attemptHadSideEffect = true
		c.observation.markObservable()
		if err := emitMediaImageDelta(r.input.OnEvent, event); err != nil {
			return err
		}
	}
	if event.Reasoning != nil && event.Reasoning.Text != "" {
		r.attemptHadSideEffect = true
		c.observation.markObservable()
		if event.Reasoning.Kind != messageTraceThinkKindSignature {
			r.usage.recordCallReasoningText(event.Reasoning.Text)
		}
	}
	if r.traceRecorder != nil && event.Reasoning != nil && event.Reasoning.Text != "" {
		r.traceRecorder.appendUpstreamReasoning(event.Reasoning.Kind, event.Reasoning.Text, reasoningPayload(event.Reasoning))
		if strings.EqualFold(strings.TrimSpace(event.Reasoning.Status), "completed") {
			r.traceRecorder.completeUpstreamThink()
		}
	}
	if event.ToolPreamble != "" {
		r.attemptHadSideEffect = true
		c.observation.markObservable()
		emitEvent(r.input.OnEvent, "tool_turn_started", nil)
		c.preambles.stage(r.traceRecorder, event)
		c.visibleText.Reset()
		c.thinkingRouter = &thinkingDeltaRouter{}
	}
	if r.traceRecorder != nil && event.ServerToolCall != nil {
		syncStreamingServerToolTrace(r.traceRecorder, *event.ServerToolCall, r.runID, c.observedServerTools)
	}
	if r.input.CameraMode != "" && !event.FinalAnswer {
		// A provider can still turn this item into a tool preamble. Wait for its completed output.
		return nil
	}
	if r.onDelta == nil || event.Delta == "" {
		return nil
	}
	if event.ContentNormalized {
		return c.emitVisibleDelta(event.Delta)
	}
	visibleDelta, thinkDelta := c.thinkingRouter.consume(event.Delta)
	if thinkDelta != "" {
		r.attemptHadSideEffect = true
		c.observation.markObservable()
		r.usage.recordCallReasoningText(thinkDelta)
	}
	if r.traceRecorder != nil && thinkDelta != "" {
		if r.traceRecorder.enabled() && r.traceRecorder.onEvent != nil {
			c.observation.markObservable()
		}
		r.traceRecorder.appendUpstreamReasoning(messageTraceThinkKindContent, thinkDelta, nil)
	}
	if visibleDelta == "" {
		return nil
	}
	return c.emitVisibleDelta(visibleDelta)
}

// generate 执行一次上游调用：优先流式，流式不受支持或在产生任何副作用前失败时回退到非流式。
// fullMessages 是本次调用对应的完整上下文，有状态续传时用于估算上游实际计费的输入规模。
func (r *messageGenerationRunner) generate(ctx context.Context, currentInput llm.GenerateInput, fullMessages []llm.Message) (*llm.GenerateOutput, error) {
	currentInput = enforceRouteGeneratePolicy(r.routeConfig.Protocol, currentInput)
	var fetchBudget deepSeekURLBudget
	if !r.nativeURLInput.prepared && len(deepSeekExplicitURLs(currentInput)) > 0 {
		fetchBudget = deepSeekURLBudget{route: r.route, estimate: followUpUsageBudgetEstimate(r.usage.billedUsage(), r.contextMeter.estimate(fullContextObservationInput(currentInput, fullMessages)), currentInput.Options)}
	}
	preparedInput, fetchUsage, fetchCalls, fetchErr := r.service.prepareDeepSeekURLInput(ctx, r.routeConfig, currentInput, r.input.UsageAuthorization, &r.nativeURLInput, fetchBudget)
	if len(fetchUsage) > 0 {
		r.nativeToolUsage = addServerSideToolUsage(r.nativeToolUsage, fetchUsage)
		r.attemptHadSideEffect = true
	}
	if len(fetchCalls) > 0 {
		appendUpstreamServerToolTrace(r.traceRecorder, upstreamServerToolCallRows(&llm.GenerateOutput{ServerToolCalls: fetchCalls}, r.runID))
	}
	if fetchErr != nil {
		return nil, fetchErr
	}
	if len(r.nativeURLInput.parts) > 0 {
		currentInput = preparedInput
		fullMessages = cloneLLMMessages(currentInput.Messages)
	}
	// The retained context shares the media budget even when Responses sends
	// only a delta. Validate before recording an attempted upstream call.
	fullInput := fullContextObservationInput(currentInput, fullMessages)
	if err := validateGenerationInputMedia(r.routeConfig, fullInput); err != nil {
		return nil, err
	}
	current := describeContextInput(r.contextMeter.identity, fullInput, nil)
	estimatedInputTokens := r.contextMeter.estimateDescribed(current)
	if err := r.contextBudget.evaluate(fullInput, estimatedInputTokens).err(); err != nil {
		return nil, err
	}
	if len(r.nativeURLInput.parts) > 0 {
		estimate := followUpUsageBudgetEstimate(r.usage.billedUsage(), estimatedInputTokens, currentInput.Options)
		estimate.NativeToolUsage = addServerSideToolUsage(nil, r.nativeToolUsage)
		if estimate.NativeToolUsage == nil {
			estimate.NativeToolUsage = map[string]int64{}
		}
		estimate.NativeToolUsage["deepseek.tool_fetch"]++ // reserve the next hosted operation as well
		if err := r.service.ensureUsageBudgetCoversEstimate(ctx, r.input.UsageAuthorization, r.route, currentInput.Options, estimate); err != nil {
			return nil, err
		}
	}
	transportInput, releaseTransport, transportErr := r.service.prepareAttachmentTransport(ctx, r.routeConfig.Protocol, r.input.UserID, currentInput)
	if transportErr != nil {
		return nil, transportErr
	}
	defer releaseTransport()
	currentInput = transportInput
	// Attachment/context preparation ends at dispatch, not at the first visible
	// upstream token. Heartbeats and parser buffering must not keep it spinning.
	if r.traceRecorder != nil {
		r.traceRecorder.completeProcess()
	}
	call := &generationCall{
		runner:              r,
		observation:         &generationAttemptObservation{},
		thinkingRouter:      &thinkingDeltaRouter{},
		observedServerTools: make(map[string]string),
	}
	r.lastAttemptObservation = call.observation
	callPromptMode := "full"
	if strings.TrimSpace(currentInput.PreviousResponseID) != "" {
		callPromptMode = "stateful"
	}
	streamRequested := r.preferStream && r.onDelta != nil
	streamSupported := llm.SupportsStreamingAdapter(r.routeConfig.Protocol)
	callPromptShape := summarizePromptShape(callPromptMode, currentInput.Messages, currentInput.Messages, currentInput.PreviousResponseID)
	r.usage.beginCall(estimatedInputTokens)
	r.contextObservation = current
	if currentInput.ResponsesBackground {
		r.responsesBackgroundRecovery = openAIResponsesBackgroundRecoveryState{Enabled: true}
	} else {
		r.responsesBackgroundRecovery = openAIResponsesBackgroundRecoveryState{}
	}
	generationCtx, generationSpan := platformtracing.Start(ctx, "conversation.llm.generate",
		trace.WithAttributes(append([]attribute.KeyValue{
			attribute.Int64("conversation.id", int64(r.input.ConversationID)),
			attribute.String("llm.model", r.routeConfig.UpstreamModel),
			attribute.String("llm.protocol", r.routeConfig.Protocol),
			attribute.String("llm.endpoint", r.routeConfig.Endpoint),
			attribute.Bool("llm.stream", streamRequested && streamSupported),
			attribute.Bool("llm.tools_disabled", currentInput.DisableTools),
			attribute.Bool("llm.responses_background", currentInput.ResponsesBackground),
			attribute.Int("llm.message_count", len(currentInput.Messages)),
			attribute.Int("llm.tool_count", len(currentInput.Tools)),
		}, promptShapeTraceAttributes("llm.prompt", callPromptShape)...)...),
	)
	var generateErr error
	defer func() {
		platformtracing.RecordError(generationSpan, generateErr)
		generationSpan.End()
	}()

	if !streamRequested || !streamSupported {
		r.upstreamCallStarted = true
		r.llmRequestCount++
		firstEventTiming := r.latencyTiming.beginUpstream(time.Now(), r.llmRequestCount, r.routeConfig.Protocol, false)
		output, err := r.service.llmClient.Generate(generationCtx, r.routeConfig, currentInput)
		firstEventTiming.recordResponse(time.Now(), output, err != nil)
		r.recordNativeToolUsage(output)
		generateErr = err
		if err != nil {
			call.recordPartialUsage(output)
		}
		if err == nil {
			generateErr = call.finalizeNonStreamingOutput(output, streamRequested)
			if generateErr != nil {
				call.recordPartialUsage(output)
				return output, generateErr
			}
		}
		if generateErr == nil {
			r.completedLLMCallCount++
			call.recordContextObservation(output)
			r.usage.finishCall(
				output != nil && output.Usage.HasObservedInput(),
				output != nil && output.Usage.HasObservedOutput(),
			)
		}
		return output, err
	}

	r.upstreamCallStarted = true
	r.llmRequestCount++
	call.firstEventTiming = r.latencyTiming.beginUpstream(time.Now(), r.llmRequestCount, r.routeConfig.Protocol, true)
	output, streamErr := r.service.llmClient.GenerateStream(generationCtx, r.routeConfig, currentInput, func(event llm.GenerateStreamEvent) error {
		return call.handleStreamEvent(generationCtx, currentInput, event)
	})
	call.firstEventTiming.record(time.Now(), "none", streamErr != nil)
	r.recordNativeToolUsage(output)
	generateErr = streamErr
	if generateErr == nil && r.input.CameraMode != "" && cameraQuickStreamingProtocol(r.routeConfig.Protocol) &&
		(output == nil || len(output.ToolCalls) == 0 && !output.ResponseCompleted) {
		generateErr = llm.MarkRequestAccepted(ErrMessageGenerationInterrupted)
	}
	if generateErr != nil {
		call.recordPartialUsage(output)
		if output != nil && len(output.ServerToolCalls) > 0 {
			r.attemptHadSideEffect = true
			call.observation.markObservable()
		}
	}
	if generateErr == nil {
		visibleTail, thinkTail := call.thinkingRouter.flush()
		r.usage.recordCallReasoningText(thinkTail)
		if r.traceRecorder != nil && thinkTail != "" {
			r.traceRecorder.appendUpstreamReasoning(messageTraceThinkKindContent, thinkTail, nil)
		}
		finalizeStreamingOutputTrace(r.traceRecorder, output, r.runID, call.observedServerTools, &call.preambles)
		if visibleTail != "" {
			if tailErr := call.emitVisibleDelta(visibleTail); tailErr != nil {
				generateErr = tailErr
			}
		}
		if output != nil {
			if r.input.CameraMode != "" {
				final := cameraFinalText(output)
				if suffix, ok := strings.CutPrefix(final, call.visibleText.String()); ok {
					if suffix != "" {
						generateErr = call.emitVisibleDelta(suffix)
					}
				} else {
					generateErr = ErrVisionInvalidResult
				}
				output.Text = final
			} else if output.HasToolPreambles() || (len(output.ServerToolCalls) > 0 && call.visibleText.Len() == 0) {
				output.Text = syncUpstreamOutputThinking(nil, output)
				r.usage.reconcileCallVisibleText(nativeToolOutputEstimateText(output, output.Text))
			} else {
				output.Text = call.visibleText.String()
			}
		}
	}
	if !r.attemptHadSideEffect && r.llmRequestCount < r.maxLLMCalls &&
		call.observation.canRetry(generateErr, shouldFallbackToNonStreaming) {
		r.llmRequestCount++
		firstEventTiming := r.latencyTiming.beginUpstream(time.Now(), r.llmRequestCount, r.routeConfig.Protocol, false)
		output, generateErr = r.service.llmClient.Generate(generationCtx, r.routeConfig, currentInput)
		firstEventTiming.recordResponse(time.Now(), output, generateErr != nil)
		r.recordNativeToolUsage(output)
		if generateErr == nil {
			generateErr = call.finalizeNonStreamingOutput(output, true)
		}
	}
	if output != nil {
		output.ProviderStateJSON = withDeepSeekURLContext(output.ProviderStateJSON, r.routeConfig.Protocol, r.nativeURLInput.parts)
	}
	if generateErr == nil {
		r.completedLLMCallCount++
		call.recordContextObservation(output)
		r.usage.finishCall(
			call.streamUsage.HasObservedInput() || (output != nil && output.Usage.HasObservedInput()),
			call.streamUsage.HasObservedOutput() || (output != nil && output.Usage.HasObservedOutput()),
		)
	} else if rows := call.streamedServerTools.rows(output, r.runID); len(rows) > 0 {
		r.attemptHadSideEffect = true
		call.observation.markObservable()
		r.interruptedNativeToolRows = append(r.interruptedNativeToolRows, rows...)
	}
	return output, generateErr
}

// Provider counters in the returned output are final per-request snapshots.
// Record each request once, including accepted requests that end in cancellation.
func (r *messageGenerationRunner) recordNativeToolUsage(output *llm.GenerateOutput) {
	if output != nil {
		r.nativeToolUsage = addServerSideToolUsage(r.nativeToolUsage, output.ServerSideToolUsage)
		for _, count := range output.ServerSideToolUsage {
			if count > 0 {
				r.attemptHadSideEffect = true
				if r.lastAttemptObservation != nil {
					r.lastAttemptObservation.markObservable()
				}
				break
			}
		}
	}
}

func (c *generationCall) recordPartialUsage(output *llm.GenerateOutput) {
	if output == nil || output.Usage == (llm.Usage{}) {
		return
	}
	delta := diffLLMUsage(output.Usage, c.streamUsage)
	c.streamUsage = addLLMUsage(c.streamUsage, delta)
	c.runner.usage.addObservedUsage(delta)
	c.runner.usage.observeContextInput(c.streamUsage)
	c.runner.attemptHadSideEffect = true
	c.observation.markObservable()
}

// runRouteAttempt 在当前路由上发起首次调用，并按上游拒绝原因就地降级重试：
// 按具体错误放弃后台模式、远端引用或原生条目，一次请求只降级重发一次。
// 降级会写回 plan，使后续工具回灌沿用降级后的请求形状。
func (r *messageGenerationRunner) runRouteAttempt(ctx context.Context, plan *routeGenerationPlan, sendSpan trace.Span) (*llm.GenerateOutput, error) {
	r.contextBudget = plan.contextBudget
	r.contextMeter = plan.contextMeter
	output, attemptErr := r.generate(ctx, plan.generateInput, plan.fullLLMMessages)
	if !r.attemptHadSideEffect && r.llmRequestCount < r.maxLLMCalls && plan.generateInput.ResponsesBackground &&
		r.lastAttemptObservation.canRetry(attemptErr, shouldRetryWithoutResponsesBackground) {
		r.warn(ctx, "openai_responses_background_rejected_retry_standard", plan.route, attemptErr)
		plan.generateInput.ResponsesBackground = false
		r.responsesBackgroundRecovery = openAIResponsesBackgroundRecoveryState{}
		return r.generate(ctx, plan.generateInput, plan.fullLLMMessages)
	}
	if !r.attemptHadSideEffect && r.llmRequestCount < r.maxLLMCalls && strings.TrimSpace(plan.generateInput.PreviousResponseID) != "" &&
		r.lastAttemptObservation.canRetry(attemptErr, shouldRetryWithoutPreviousResponseID) {
		r.warn(ctx, "previous_response_id_rejected_retry_full_context", plan.route, attemptErr)
		_ = r.service.repo.UpdateConversationLastResponseID(ctx, r.input.ConversationID, "")
		plan.generateInput.PreviousResponseID = ""
		plan.generateInput.Messages = plan.fullLLMMessages
		applyOpenAIResponsesInstructions(plan.route, plan.routeConfig.Endpoint, &plan.generateInput)
		plan.promptShape = summarizePromptShape("full_retry", plan.generateInput.Messages, plan.fullLLMMessages, "")
		if r.traceRecorder != nil {
			r.traceRecorder.recordPromptTrace(buildMessagePromptTrace(messagePromptTraceInput{
				Plan:              plan.promptPlan.Trace,
				Mode:              "full_retry",
				PromptFingerprint: plan.statefulPrefixFingerprint,
				StatefulDecision: statefulResponseDecision{
					DisabledReason: "previous_response_rejected",
				},
				SentMessages: plan.generateInput.Messages,
				FullMessages: plan.fullLLMMessages,
			}))
		}
		sendSpan.SetAttributes(promptShapeTraceAttributes("conversation.prompt_retry", plan.promptShape)...)
		return r.generate(ctx, plan.generateInput, plan.fullLLMMessages)
	}
	if plan.portable != nil && plan.generateInput.PreviousResponseID == "" &&
		!r.attemptHadSideEffect && r.visibleDeltaCount == 0 && ctx.Err() == nil && r.canRecoverReplay(attemptErr) {
		return r.retryPortable(ctx, plan)
	}
	return output, attemptErr
}

func (c *generationCall) recordContextObservation(output *llm.GenerateOutput) {
	if output != nil && output.ReasoningRemoved && c.runner.service.logger != nil {
		c.runner.service.logger.Info("chat_upstream_removed_reasoning",
			zap.Uint("conversation_id", c.runner.input.ConversationID), zap.String("protocol", c.runner.routeConfig.Protocol))
	}
	usage := c.streamUsage
	if output != nil && output.Usage.HasObservedInput() {
		usage = output.Usage
	}
	c.runner.usage.observeContextInput(usage)
	c.runner.contextMeter.record(c.runner.contextObservation, usage)
}

// canRetainStatefulToolContext checks whether the next request can rebuild the
// context kept by Responses. Local tool results belong to this run only and
// are absent from the next branch's model messages.
func canRetainStatefulToolContext(messages []llm.Message) bool {
	for _, message := range messages {
		if len(message.ToolResults) > 0 {
			return false
		}
	}
	return true
}

// mergeFollowUpUsage 把工具回灌后一次调用的用量并入本条消息累计：上游有观测值时以累计观测为准，
// 上游未上报时回退到运行期估算的累计口径。
func mergeFollowUpUsage(total llm.Usage, next *llm.GenerateOutput, usage *messageUsageAccumulator) llm.Usage {
	total = addLLMUsage(total, next.Usage)
	if next.Usage != (llm.Usage{}) {
		usage.setObservedUsage(total)
	} else if usage.usage() != (llm.Usage{}) {
		total = usage.usage()
	}
	return total
}

// generationCanceled 判断上游调用是否因请求取消或用户显式停止而终止。
func generationCanceled(ctx context.Context, generateErr error) bool {
	if generateErr == nil {
		return false
	}
	return ctx.Err() != nil || isMessageGenerationCanceledError(generateErr)
}
