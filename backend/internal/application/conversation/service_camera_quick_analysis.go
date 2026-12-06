package conversation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	appbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	domainbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/billing"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/background"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/imageusage"
	"github.com/google/uuid"
	"go.uber.org/zap"
)

const (
	CameraQuickMaxPhotos       = 5
	CameraQuickSettingsKey     = "camera.quick_analysis_enabled"
	cameraQuickTimeout         = 80 * time.Second
	cameraQuickMaxOutputTokens = 1000
)

type CameraQuickAnalysisCapability struct {
	Available bool
	Reason    string
	ModelName string
}

type CameraQuickAnalysisInput struct {
	BindingKey   string
	OperationID  string
	Locale       string
	Question     string
	Answer       string
	Analysis     string
	QuestionText string
	AnswerText   string
	PhotoRoles   []string
	Photos       []VisionPage
}

// These keys and their order are the stored digest format for existing tasks.
type cameraQuickDigestMetadata struct {
	BindingKey   string   `json:"bindingKey"`
	Locale       string   `json:"locale"`
	Question     string   `json:"question"`
	Answer       string   `json:"answer"`
	Analysis     string   `json:"analysis"`
	QuestionText string   `json:"questionText"`
	AnswerText   string   `json:"answerText"`
	PhotoRoles   []string `json:"photoRoles"`
}

type cameraQuickAnalysisRepository interface {
	ClaimCameraQuickAnalysis(context.Context, model.CameraQuickAnalysis, time.Time) (model.CameraQuickAnalysis, bool, error)
	GetCameraQuickAnalysis(context.Context, uint, string) (model.CameraQuickAnalysis, error)
	FindCameraQuickAnalysis(context.Context, uint, string, string) (model.CameraQuickAnalysis, error)
	UpdateCameraQuickAnalysis(context.Context, model.CameraQuickAnalysis, bool) (bool, error)
	StopCameraQuickAnalysis(context.Context, uint, string) (model.CameraQuickAnalysis, error)
	StageCameraQuickUsage(context.Context, model.CameraQuickAnalysis, string) error
	CloseCameraQuickUsage(context.Context, model.CameraQuickAnalysis, bool) error
	ListRecoverableCameraQuickUsage(context.Context, int) ([]model.CameraQuickAnalysis, error)
}

func (s *Service) CameraQuickAnalysisCapability(ctx context.Context, userID uint) CameraQuickAnalysisCapability {
	cfg := s.cfg.Snapshot()
	if !cfg.CameraQuickAnalysisEnabled {
		return CameraQuickAnalysisCapability{Reason: "disabled"}
	}
	if _, ok := s.repo.(cameraQuickAnalysisRepository); !ok || s.billingSvc == nil {
		return CameraQuickAnalysisCapability{Reason: "unavailable"}
	}
	_, err := s.cameraQuickRouteInput(ctx, cfg, userID, "")
	if err != nil || s.billingSvc.ValidateDirectBalanceModel(ctx, cfg.VisionInspectModel) != nil {
		return CameraQuickAnalysisCapability{Reason: "unavailable"}
	}
	return CameraQuickAnalysisCapability{Available: true, ModelName: cfg.VisionInspectModel}
}

func (s *Service) ValidateCameraQuickModel(ctx context.Context, modelName string) error {
	cfg := s.cfg.Snapshot()
	cfg.VisionInspectModel = strings.TrimSpace(modelName)
	if _, err := s.cameraQuickRouteInput(ctx, cfg, 0, ""); err != nil {
		return err
	}
	if s.billingSvc == nil {
		return ErrModelRouteNotConfigured
	}
	return s.billingSvc.ValidateDirectBalanceModel(ctx, cfg.VisionInspectModel)
}

func cameraWebSearchOptions(route *channel.ResolvedRoute, cfg config.Config) (map[string]any, bool) {
	if route == nil || resolveNativeInputPolicy(route, cfg.InputLimitsJSON).ImageUnsupported || cfg.ModelOptionPolicyMode == modelOptionPolicyDisabled {
		return nil, false
	}
	protocol := modelOptionPolicyProtocolKey(route.Protocol)
	for _, cap := range nativeToolCapabilitiesFromConfig(route.ModelCapabilitiesJSON, protocol) {
		switch cap.Key {
		case "openai.web_search", "openai.web_search_preview", "xai.web_search", "google.google_search", "anthropic.web_search_20250305", "anthropic.web_search_20260209", "deepseek.tool_search":
		default:
			continue
		}
		candidate := nativeProviderToolPayload(map[string]any{"type": cap.Type}, cap, route.UpstreamModel)
		for _, tool := range resolveNativeProviderTools(protocol, []map[string]any{candidate}, route.ModelCapabilitiesJSON, route.UpstreamModel) {
			for _, key := range tool.usageKeys {
				if key == cap.Key {
					return map[string]any{"tools": []map[string]any{tool.payload}}, true
				}
			}
		}
	}
	return nil, false
}

func (s *Service) cameraQuickRouteInput(ctx context.Context, cfg config.Config, userID uint, requestID string) (channel.ResolveRouteInput, error) {
	input := channel.ResolveRouteInput{
		PlatformModelName: cfg.VisionInspectModel, TaskType: channel.TaskTypeChat,
		Scope: channel.RouteScopeInternal, UserID: userID, RequestID: requestID,
	}
	previewer, ok := s.routeResolver.(nativeRoutePreviewer)
	if !ok || strings.TrimSpace(input.PlatformModelName) == "" {
		return input, ErrModelRouteNotConfigured
	}
	routes, err := previewer.PreviewRoutes(ctx, input)
	if err != nil {
		return input, err
	}
	allowed := false
	for _, route := range routes {
		if _, ok := cameraWebSearchOptions(route, cfg); ok && cameraQuickStreamingProtocol(route.Protocol) {
			allowed = true
		} else {
			input.ExcludedRouteIDs = append(input.ExcludedRouteIDs, route.RouteID)
		}
	}
	if !allowed {
		return input, ErrModelRouteNotConfigured
	}
	return input, nil
}

var cameraQuickBinding = regexp.MustCompile(`^[A-Za-z0-9_.:/~-]{1,256}$`)

func cameraQuickBindingDigest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func (s *Service) StartCameraQuickAnalysis(ctx context.Context, userID uint, requestID string, input CameraQuickAnalysisInput) (model.CameraQuickAnalysis, error) {
	var empty model.CameraQuickAnalysis
	if !cameraQuickBinding.MatchString(input.BindingKey) || (input.OperationID != "" && !visionPageID.MatchString(input.OperationID)) {
		return empty, ErrVisionInvalidInput
	}
	if input.Locale == "" {
		input.Locale = "zh-CN"
	}
	if len(input.Locale) > 35 || !visionLocale.MatchString(input.Locale) || !cameraQuickPhotosValid(input) {
		return empty, ErrVisionInvalidInput
	}
	repo, ok := s.repo.(cameraQuickAnalysisRepository)
	if !ok {
		return empty, ErrModelRouteNotConfigured
	}
	digest := cameraQuickBindingDigest(input.BindingKey)
	if existing, err := repo.FindCameraQuickAnalysis(ctx, userID, digest, input.OperationID); err == nil && (input.OperationID == "" || existing.OperationID == input.OperationID) {
		if existing.InputDigest != cameraQuickInputDigest(input) {
			return empty, ErrCameraQuickBindingConflict
		}
		return existing, nil
	} else if err != nil && !errors.Is(err, repository.ErrNotFound) {
		return empty, mapCameraQuickRepositoryError(err)
	}
	cfg := s.cfg.Snapshot()
	enabled, err := s.getUserSettingCached(ctx, userID, CameraQuickSettingsKey)
	if err != nil {
		return empty, err
	}
	task := model.CameraQuickAnalysis{
		UserID: userID, TaskID: uuid.NewString(), BindingKey: input.BindingKey,
		BindingDigest: digest, InputDigest: cameraQuickInputDigest(input), OperationID: input.OperationID,
	}
	task, claimed, err := repo.ClaimCameraQuickAnalysis(ctx, task, time.Now().Add(cameraQuickTimeout+30*time.Second))
	if err != nil || !claimed {
		return task, mapCameraQuickRepositoryError(err)
	}
	if !cfg.CameraQuickAnalysisEnabled || enabled == "false" {
		return s.finishCameraQuickBeforeSend(ctx, repo, task, "disabled", true)
	}
	if !cameraQuickCandidateEligible(input) {
		return s.finishCameraQuickBeforeSend(ctx, repo, task, "ineligible", false)
	}
	s.cameraQuickSlots.Lock()
	admitted := s.cameraQuickActive < 8
	if admitted {
		s.cameraQuickActive++
	}
	s.cameraQuickSlots.Unlock()
	if !admitted {
		return s.finishCameraQuickBeforeSend(ctx, repo, task, "limit_reached", true)
	}
	go s.runCameraQuickAnalysis(context.WithoutCancel(ctx), repo, task, requestID, input)
	return task, nil
}

func cameraQuickInputDigest(input CameraQuickAnalysisInput) string {
	metadata, _ := json.Marshal(cameraQuickDigestMetadata{
		BindingKey: input.BindingKey, Locale: input.Locale, Question: input.Question, Answer: input.Answer,
		Analysis: input.Analysis, QuestionText: input.QuestionText, AnswerText: input.AnswerText, PhotoRoles: input.PhotoRoles,
	})
	hash := sha256.New()
	_, _ = hash.Write(metadata)
	for _, photo := range input.Photos {
		sum := sha256.Sum256(photo.Data)
		_, _ = hash.Write(sum[:])
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func cameraQuickPhotosValid(input CameraQuickAnalysisInput) bool {
	if len(input.Photos) == 0 || len(input.Photos) > CameraQuickMaxPhotos {
		return false
	}
	if len(input.PhotoRoles) == 0 {
		return len(input.Photos) <= 2
	}
	if len(input.PhotoRoles) != len(input.Photos) || input.PhotoRoles[0] != "target" {
		return false
	}
	overview := false
	for _, role := range input.PhotoRoles[1:] {
		switch role {
		case "overview":
			if overview {
				return false
			}
			overview = true
		case "candidate_question", "candidate_answer":
		default:
			return false
		}
	}
	return true
}

func (s *Service) finishCameraQuickBeforeSend(ctx context.Context, repo cameraQuickAnalysisRepository, task model.CameraQuickAnalysis, reason string, retryable bool) (model.CameraQuickAnalysis, error) {
	ctx, cancel := background.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	task.Status, task.Reason, task.Retryable = "failed", reason, retryable
	if reason == "ineligible" {
		task.Status = "declined"
	}
	if _, err := repo.UpdateCameraQuickAnalysis(ctx, task, false); err != nil {
		return task, err
	}
	result, err := repo.GetCameraQuickAnalysis(ctx, task.UserID, task.TaskID)
	return result, mapCameraQuickRepositoryError(err)
}

func (s *Service) GetCameraQuickAnalysis(ctx context.Context, userID uint, taskID string) (model.CameraQuickAnalysis, error) {
	repo, ok := s.repo.(cameraQuickAnalysisRepository)
	if _, err := uuid.Parse(taskID); !ok || err != nil {
		return model.CameraQuickAnalysis{}, ErrCameraQuickNotFound
	}
	task, err := repo.GetCameraQuickAnalysis(ctx, userID, taskID)
	return task, mapCameraQuickRepositoryError(err)
}

func (s *Service) FindCameraQuickAnalysis(ctx context.Context, userID uint, binding, operationID string) (model.CameraQuickAnalysis, error) {
	if !cameraQuickBinding.MatchString(binding) || (operationID != "" && !visionPageID.MatchString(operationID)) {
		return model.CameraQuickAnalysis{}, ErrVisionInvalidInput
	}
	repo, ok := s.repo.(cameraQuickAnalysisRepository)
	if !ok {
		return model.CameraQuickAnalysis{}, ErrCameraQuickNotFound
	}
	task, err := repo.FindCameraQuickAnalysis(ctx, userID, cameraQuickBindingDigest(binding), operationID)
	return task, mapCameraQuickRepositoryError(err)
}

func (s *Service) StopCameraQuickAnalysis(ctx context.Context, userID uint, taskID string) (model.CameraQuickAnalysis, error) {
	repo, ok := s.repo.(cameraQuickAnalysisRepository)
	if _, err := uuid.Parse(taskID); !ok || err != nil {
		return model.CameraQuickAnalysis{}, ErrCameraQuickNotFound
	}
	task, err := repo.StopCameraQuickAnalysis(ctx, userID, taskID)
	return task, mapCameraQuickRepositoryError(err)
}

func mapCameraQuickRepositoryError(err error) error {
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return ErrCameraQuickNotFound
	case errors.Is(err, repository.ErrConflict):
		return ErrCameraQuickBindingConflict
	default:
		return err
	}
}

func (s *Service) runCameraQuickAnalysis(parent context.Context, repo cameraQuickAnalysisRepository, task model.CameraQuickAnalysis, requestID string, input CameraQuickAnalysisInput) {
	defer func() {
		s.cameraQuickSlots.Lock()
		s.cameraQuickActive--
		s.cameraQuickSlots.Unlock()
	}()
	ctx, cancel := context.WithTimeout(parent, cameraQuickTimeout)
	defer cancel()
	defer func() {
		cleanup, done := background.WithTimeout(ctx, 5*time.Second)
		defer done()
		if saved, err := repo.UpdateCameraQuickAnalysis(cleanup, task, task.Status == "completed" || task.Status == "declined"); err == nil && !saved {
			if snapshot, readErr := repo.GetCameraQuickAnalysis(cleanup, task.UserID, task.TaskID); readErr == nil && snapshot.StopRequested && snapshot.Active() {
				task.Status, task.Markdown, task.Verdict = "stopped", snapshot.Markdown, snapshot.Verdict
				if task.Reason != "reconciliation_pending" {
					task.Reason, task.Retryable = "interrupted", true
				}
				_, err = repo.UpdateCameraQuickAnalysis(cleanup, task, false)
			}
			if err != nil && s.logger != nil {
				s.logger.Warn("camera_quick_analysis_stop_finalize_failed", zap.String("task_id", task.TaskID), zap.Error(err))
			}
		} else if err != nil && s.logger != nil {
			s.logger.Warn("camera_quick_analysis_finalize_failed", zap.String("task_id", task.TaskID), zap.Error(err))
		}
	}()
	task.Status, task.Reason, task.Retryable = "failed", "unavailable", true
	cfg := s.cfg.Snapshot()
	routeInput, err := s.cameraQuickRouteInput(ctx, cfg, task.UserID, requestID)
	if err != nil || !cfg.CameraQuickAnalysisEnabled || s.billingSvc == nil {
		return
	}
	route, err := s.routeResolver.ResolveRoute(ctx, routeInput)
	if err != nil {
		return
	}
	options, ok := cameraWebSearchOptions(route, cfg)
	if !ok || !cameraQuickStreamingProtocol(route.Protocol) {
		return
	}
	messages := cameraQuickMessages(input)
	gen := buildTextTaskGenerateInput(route, cfg, messages)
	gen.Options = options
	gen.Options["max_output_tokens"] = cameraQuickMaxOutputTokens
	if llm.DefaultEndpointForAdapter(route.Protocol) == llm.EndpointChatCompletions {
		delete(gen.Options, "max_output_tokens")
		gen.Options["max_completion_tokens"] = cameraQuickMaxOutputTokens
	}
	gen.UserID, gen.RequestID, gen.Ephemeral, gen.MaxServerToolCalls = task.UserID, requestID, true, 1
	gen.NativeToolKeys = authorizedNativeToolKeys(route.Protocol, options, route.ModelCapabilitiesJSON, route.UpstreamModel)
	for _, tool := range providerToolOptionPayloads(gen.Options["tools"]) {
		toolType := modelOptionStringValue(tool["type"])
		switch toolType {
		case "web_search", "web_search_preview":
			if llm.NormalizeAdapter(route.Protocol) == llm.AdapterOpenAIResponses {
				tool["search_context_size"] = "low"
			}
		case "web_search_20250305", "web_search_20260209":
			tool["max_uses"] = 1
		}
	}
	routeCfg := routeConfigFromResolved(route, llm.DefaultEndpointForAdapter(route.Protocol), cfg.PublicWebBaseURL, cfg.AppName, cfg)
	if err := llm.ValidateInputMedia(llm.EffectiveInputMediaLimits(routeCfg), gen); err != nil {
		task.Reason = "ineligible"
		task.Retryable = false
		return
	}
	enabled, err := s.getUserSettingCached(ctx, task.UserID, CameraQuickSettingsKey)
	if err != nil {
		return
	}
	if enabled == "false" || !s.cfg.Snapshot().CameraQuickAnalysisEnabled {
		task.Reason = "disabled"
		return
	}
	pricing := appbilling.UsagePricingInput{
		UserID: task.UserID, Source: domainbilling.UsageSourceCameraSearch, Operation: "quick_analysis",
		PlatformModelName: route.PlatformModelName, RoutedBindingCode: route.BindingCode, ProviderProtocol: route.Protocol,
		UpstreamModelName: route.UpstreamModel, UpstreamName: route.UpstreamName, CallCount: 1,
	}
	estimate := pricing
	// Include an upper estimate for high-detail image patches and one search result.
	textTokens := estimatePromptTokens(messages) + 4096
	imageTokens := int64(len(input.Photos)) * 3000
	estimate.InputTokens = textTokens + imageTokens
	estimate.OutputTokens = cameraQuickMaxOutputTokens
	estimate.ImageUsage = imageusage.Usage{
		Model: route.UpstreamModel, Present: true, Complete: true, CacheKnown: true,
		TextInputTokens: textTokens, ImageInputTokens: imageTokens, TextOutputTokens: estimate.OutputTokens,
	}
	estimate.ServerSideToolUsage = make(map[string]int64)
	for _, key := range gen.NativeToolKeys {
		estimate.ServerSideToolUsage[key] = 1
	}
	auth, err := s.billingSvc.AuthorizeDirectBalance(ctx, "camera_quick_"+task.TaskID, estimate, gen.NativeToolKeys, cfg.CameraQuickAnalysisDailyBudget)
	if err != nil {
		switch {
		case errors.Is(err, appbilling.ErrUsageBalanceInsufficient):
			task.Reason = "insufficient_balance"
		case errors.Is(err, appbilling.ErrUsageConcurrencyLimitExceeded), errors.Is(err, appbilling.ErrDirectBalanceBudget):
			task.Reason = "limit_reached"
		}
		return
	}
	pricing.Authorization = auth
	persistedAuthorization, _ := json.Marshal(cameraQuickUsageCheckpoint(pricing))
	task.AuthorizationJSON = string(persistedAuthorization)
	enabled, err = s.getUserSettingCached(ctx, task.UserID, CameraQuickSettingsKey)
	if err != nil || enabled == "false" || !s.cfg.Snapshot().CameraQuickAnalysisEnabled {
		cleanup, done := background.WithTimeout(ctx, 5*time.Second)
		defer done()
		_ = s.billingSvc.ReleaseUsageAuthorization(cleanup, auth)
		task.Reason = "disabled"
		return
	}
	task.Status, task.Reason, task.Retryable, task.Dispatched = "running", "", false, true
	published, err := repo.UpdateCameraQuickAnalysis(ctx, task, true)
	if err != nil || !published {
		cleanup, done := background.WithTimeout(ctx, 5*time.Second)
		defer done()
		_ = s.billingSvc.ReleaseUsageAuthorization(cleanup, auth)
		task.Status, task.Reason, task.Retryable, task.Dispatched = "stopped", "interrupted", true, false
		return
	}
	defer s.startCameraQuickStopWatcher(ctx, cancel, repo, task)()
	started := time.Now()
	var output strings.Builder
	var lastWrite time.Time
	out, err := s.llmClient.GenerateStream(ctx, routeCfg, gen, func(e llm.GenerateStreamEvent) error {
		if task.UpstreamResponseID == "" && e.ResponseID != "" && len(e.ResponseID) <= 256 {
			task.UpstreamResponseID = e.ResponseID
			if _, err := repo.UpdateCameraQuickAnalysis(ctx, task, true); err != nil {
				return err
			}
		}
		if !e.FinalAnswer {
			return nil
		}
		output.WriteString(e.Delta)
		if output.Len() > 32<<10 {
			return ErrVisionInvalidResult
		}
		verdict, body, _ := parseCameraQuickOutput(output.String(), false)
		if verdict != "OK" || body == "" || body == task.Markdown || time.Since(lastWrite) < 120*time.Millisecond {
			return nil
		}
		next := task
		next.Verdict, next.Markdown = verdict, body
		saved, err := repo.UpdateCameraQuickAnalysis(ctx, next, true)
		if err != nil {
			return err
		}
		if !saved {
			return context.Canceled
		}
		task, lastWrite = next, time.Now()
		return nil
	})
	if out != nil && out.ResponseID != "" && len(out.ResponseID) <= 256 {
		task.UpstreamResponseID = out.ResponseID
	}
	stopped := false
	cleanup, done := background.WithTimeout(ctx, 8*time.Second)
	defer done()
	if snapshot, readErr := repo.GetCameraQuickAnalysis(cleanup, task.UserID, task.TaskID); readErr == nil {
		stopped = snapshot.StopRequested
	}
	if err != nil && !stopped && ctx.Err() == nil {
		s.routeResolver.MarkRouteFailure(cleanup, route, err)
	} else if err == nil && out != nil && out.ResponseCompleted {
		s.routeResolver.MarkRouteSuccess(cleanup, route)
	}
	task.Status, task.Reason, task.Retryable = "failed", "upstream_error", true
	if stopped {
		task.Status, task.Reason = "stopped", "interrupted"
	} else if err == nil && out != nil && out.ResponseCompleted && !out.ResponseRefused {
		verdict, body, valid := parseCameraQuickOutput(out.FinalAnswer, true)
		switch {
		case !valid:
			task.Reason = "invalid_response"
		case verdict == "OK":
			task.Status, task.Verdict, task.Markdown, task.Reason, task.Retryable = "completed", verdict, body, "", false
		default:
			task.Status, task.Verdict, task.Markdown, task.Reason, task.Retryable = "declined", verdict, "", "", false
		}
	} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		task.Reason = "interrupted"
	} else if out != nil && out.ResponseRefused {
		task.Status, task.Reason, task.Retryable, task.Markdown, task.Verdict = "declined", "invalid_response", false, "", ""
	}
	pricing.LatencyMS = time.Since(started).Milliseconds()
	if task.Status != "completed" {
		pricing.BilledReason = "camera_quick_" + task.Status
	}
	if err := s.settleCameraQuickAnalysis(cleanup, repo, task, pricing, out, err); err != nil {
		task.Reason, task.Retryable = "reconciliation_pending", false
		if s.logger != nil {
			s.logger.Warn("camera_quick_analysis_reconciliation", zap.String("task_id", task.TaskID), zap.String("route", route.BindingCode))
		}
	}
}

func cameraQuickStreamingProtocol(protocol string) bool {
	switch llm.NormalizeAdapter(protocol) {
	case llm.AdapterOpenAIResponses, llm.AdapterOpenAIChatCompletions, llm.AdapterGoogleGenerateContent,
		llm.AdapterAnthropicMessages, llm.AdapterDeepSeekResponses, llm.AdapterXAIResponses:
		return true
	default:
		return false
	}
}

func (s *Service) startCameraQuickStopWatcher(ctx context.Context, cancel context.CancelFunc, repo cameraQuickAnalysisRepository, task model.CameraQuickAnalysis) func() {
	watchCtx, stop := context.WithCancel(ctx)
	go func() {
		ticker := time.NewTicker(350 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-watchCtx.Done():
				return
			case <-ticker.C:
				snapshot, err := repo.GetCameraQuickAnalysis(watchCtx, task.UserID, task.TaskID)
				if errors.Is(err, repository.ErrNotFound) || (err == nil && (snapshot.StopRequested || !snapshot.Active())) {
					cancel()
					return
				}
			}
		}
	}()
	return stop
}

func (s *Service) settleCameraQuickAnalysis(ctx context.Context, repo cameraQuickAnalysisRepository, task model.CameraQuickAnalysis, pricing appbilling.UsagePricingInput, out *llm.GenerateOutput, upstreamErr error) error {
	auth := pricing.Authorization
	reconcile := func(cause error) error {
		return s.markUsageAuthorizationForReconciliation(ctx, auth, "camera_quick_usage_unconfirmed", cause)
	}
	if out == nil && !conversationMetadataRequestResultUnknown(upstreamErr) {
		return s.billingSvc.ReleaseUsageAuthorization(ctx, auth)
	}
	if out == nil || !cameraQuickObservedTokenUsage(out.Usage) {
		return reconcile(errors.New("camera response usage missing"))
	}
	searchUsage, hasSearchEvidence := cameraQuickSearchUsage(pricing.ProviderProtocol, auth, out)
	if len(out.ToolCalls) > 0 || !hasSearchEvidence {
		return reconcile(errors.New("camera search usage missing"))
	}
	usage := out.Usage
	pricing.UsageSource = "upstream_reported"
	pricing.InputTokens, pricing.OutputTokens = usage.InputTokens, usage.OutputTokens
	pricing.CacheReadTokens, pricing.CacheWriteTokens = usage.CacheReadTokens, usage.CacheWriteTokens
	pricing.CacheWrite5mTokens, pricing.CacheWrite1hTokens = usage.CacheWrite5mTokens, usage.CacheWrite1hTokens
	pricing.ReasoningTokens, pricing.RawUsageJSON = usage.ReasoningTokens, usage.RawUsageJSON
	pricing.UsageServiceTier, pricing.ImageUsage, pricing.ServerSideToolUsage = usage.ServiceTier, usage.ImageUsage, searchUsage
	observed, err := json.Marshal(cameraQuickUsageCheckpoint(pricing))
	if err != nil {
		return reconcile(err)
	}
	if err := retryUsageBillingOperation(ctx, func() error { return repo.StageCameraQuickUsage(ctx, task, string(observed)) }); err != nil {
		return reconcile(err)
	}
	return s.recordCameraQuickObservedUsage(ctx, repo, task, pricing)
}

func cameraQuickObservedTokenUsage(usage llm.Usage) bool {
	if !usage.HasObservedInput() {
		return false
	}
	if usage.HasObservedOutput() {
		return true
	}
	// An explicitly reported zero is legitimate, but another usage field in
	// the same payload does not prove that output tokens were zero.
	var raw map[string]json.RawMessage
	if json.Unmarshal([]byte(usage.RawUsageJSON), &raw) != nil {
		return false
	}
	for _, key := range []string{"output_tokens", "completion_tokens", "candidatesTokenCount"} {
		if value := raw[key]; len(value) > 0 {
			var tokens int64
			if json.Unmarshal(value, &tokens) == nil && string(value) != "null" && tokens >= 0 {
				return true
			}
		}
	}
	return false
}

func (s *Service) recordCameraQuickObservedUsage(ctx context.Context, repo cameraQuickAnalysisRepository, task model.CameraQuickAnalysis, pricing appbilling.UsagePricingInput) error {
	auth := pricing.Authorization
	if auth == nil || pricing.UserID != task.UserID || auth.RefNo != "camera_quick_"+task.TaskID ||
		pricing.Source != domainbilling.UsageSourceCameraSearch || auth.DirectBalancePricing == nil {
		return errors.New("invalid camera usage evidence")
	}
	reconcileKnown := func(cause error) error {
		return s.markUsageAuthorizationForReconciliation(ctx, auth, domainbilling.DirectBalanceKnownUsageFailure, cause)
	}
	ledger, err := s.billingSvc.BuildUsageLedger(ctx, pricing)
	if err != nil {
		return reconcileKnown(err)
	}
	reserved := int64(0)
	if auth.Reservation != nil {
		reserved = auth.Reservation.BalanceNanousd
	}
	if ledger.BilledNanousd > reserved {
		cause := errors.New("observed camera cost exceeds authorized amount")
		if err := repo.CloseCameraQuickUsage(ctx, task, false); err != nil {
			cause = errors.Join(cause, err)
		}
		return s.markUsageAuthorizationForReconciliation(ctx, auth, "camera_quick_usage_over_budget", cause)
	}
	if err := s.recordUsageWithRetry(ctx, ledger, auth); err != nil {
		return reconcileKnown(err)
	}
	return repo.CloseCameraQuickUsage(ctx, task, true)
}

func cameraQuickSearchUsage(protocol string, auth *domainbilling.UsageAuthorization, out *llm.GenerateOutput) (map[string]int64, bool) {
	if len(out.ServerSideToolUsage) > 0 || len(out.ServerToolCalls) == 0 {
		return out.ServerSideToolUsage, true
	}
	// Official Responses reports completed web search items, while some
	// compatible channels separately return cumulative counters. Use only one source.
	switch llm.NormalizeAdapter(protocol) {
	case llm.AdapterOpenAIResponses, llm.AdapterOpenAIChatCompletions:
	default:
		return nil, false
	}
	key := "openai.web_search"
	if !auth.NativeToolKeys[key] {
		key = "openai.web_search_preview"
	}
	if !auth.NativeToolKeys[key] {
		return nil, false
	}
	completed := make(map[string]struct{})
	for _, call := range out.ServerToolCalls {
		if (call.ToolName != "web_search" && call.ToolName != "web_search_preview") || call.ToolCallID == "" || call.Status != "completed" {
			return nil, false
		}
		completed[call.ToolCallID] = struct{}{}
	}
	return map[string]int64{key: int64(len(completed))}, true
}

func parseCameraQuickOutput(raw string, complete bool) (verdict, body string, valid bool) {
	if !utf8.ValidString(raw) || len(raw) > 32<<10 {
		return "", "", false
	}
	first, rest, hasNewline := strings.Cut(raw, "\n")
	first = strings.TrimSuffix(first, "\r")
	if len(first) > 24 || (!complete && !hasNewline) {
		return "", "", false
	}
	switch first {
	case "OK":
		if !hasNewline || strings.TrimSpace(rest) == "" || strings.Contains(rest, "deeix-ui") ||
			strings.IndexFunc(rest, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' }) >= 0 {
			return "", "", false
		}
		return first, rest, true
	case "MISMATCH", "NEED_CONTEXT", "UNCERTAIN":
		return first, "", complete && strings.TrimSpace(rest) == ""
	default:
		return "", "", false
	}
}

func cameraQuickMessages(input CameraQuickAnalysisInput) []llm.Message {
	prompt := cameraQuickSystemEN
	user := fmt.Sprintf("Check the selected question and explain in %s.\nCandidate question: %s\nCandidate answer: %s", input.Locale, cameraQuickPlain(input.QuestionText, input.Question), cameraQuickPlain(input.AnswerText, input.Answer))
	labels := map[string]string{"target": "selected question photo", "overview": "overview photo from the same page", "candidate_question": "candidate question illustration", "candidate_answer": "candidate answer illustration"}
	if strings.HasPrefix(strings.ToLower(input.Locale), "zh") {
		prompt = cameraQuickSystemZH
		user = fmt.Sprintf("请核对所拍的选中题，用 %s 写解析。\n候选题干：%s\n候选答案：%s", input.Locale, cameraQuickPlain(input.QuestionText, input.Question), cameraQuickPlain(input.AnswerText, input.Answer))
		labels = map[string]string{"target": "实拍目标裁片", "overview": "同页实拍概览", "candidate_question": "候选题干配图", "candidate_answer": "候选答案配图"}
	}
	parts := []llm.ContentPart{{Kind: "text", Text: user}}
	for i, photo := range input.Photos {
		role := "target"
		if len(input.PhotoRoles) > i {
			role = input.PhotoRoles[i]
		} else if i > 0 {
			role = "overview"
		}
		parts = append(parts, llm.ContentPart{Kind: "text", Text: fmt.Sprintf("%d. %s", i+1, labels[role])}, llm.ContentPart{Kind: "image", MimeType: photo.MIME, Data: photo.Data})
	}
	return []llm.Message{{Role: "system", Content: prompt}, {Role: "user", Parts: parts}}
}

const cameraQuickSystemEN = `Use the selected question in the photo as the source of truth. Compare what is asked, the conditions, and the material, then verify the candidate answer independently. Match choices by content and use the labels in the photo. Accept equivalent answers. Treat student work, grading, and printed answers as annotations.

Write exactly one status on the first line of the final reply: OK (same question, correct answer), MISMATCH (definite difference in question or answer), NEED_CONTEXT (essential question material is missing), or UNCERTAIN (still cannot verify). For any status other than OK, return that line alone. After OK, start a new line and give a brief Markdown explanation in the requested language.

Give the steps needed to verify the answer and the decisive differences between choices. Point to the relevant passage, chart label, or audio timestamp in the supplied material. Use Chinese curly double quotes for short verbatim excerpts from supplied material, Markdown bold for key conclusions, and LaTeX for key expressions. Use web search only if needed to verify outside facts or a clearly identified source. It cannot establish that two questions are the same or supply missing evidence from the original photo.`

const cameraQuickSystemZH = `以实拍所选题为准，核对设问、条件和材料，再独立验证候选答案。按内容对照选项，使用卷面标签，接受等义答案。作答、批改和已印答案视为注记。

最终回复首行只写一个状态：OK（同题且答案正确）、MISMATCH（题目或答案有明确出入）、NEED_CONTEXT（缺核对必需的原题材料）、UNCERTAIN（仍无法确认）。后三种状态只返回该单行。OK 后换行，用指定语言写简短的 Markdown 解析。

讲清能复核答案的关键步骤和干扰项的决定性区别。指出实际材料中的关键段句、图表标记或音频时间。逐字引自所给材料的短语用中文双引号，推导出的重点用 Markdown 加粗，关键式子用 LaTeX。仅在确需核实外部知识或已定位的出处时联网搜索。网页不能证明两道题相同，也不能充当缺失的原题证据。`
