package conversation

import (
	"context"
	"encoding/json"
	"time"

	appbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/billing"
	domainbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/imageusage"
	"go.uber.org/zap"
)

// The billing checkpoint uses the original persisted key names, so earlier
// pending settlements can still be replayed after the HTTP and use-case types evolve.
type cameraQuickUsageSnapshot struct {
	Authorization       *domainbilling.UsageAuthorization
	UserID              uint
	Source              string
	Operation           string
	PlatformModelName   string
	RoutedBindingCode   string
	ProviderProtocol    string
	UpstreamName        string
	UpstreamModelName   string
	UsageServiceTier    string
	UsageSource         string
	BilledReason        string
	InputTokens         int64
	CacheReadTokens     int64
	CacheWriteTokens    int64
	CacheWrite5mTokens  int64
	CacheWrite1hTokens  int64
	OutputTokens        int64
	ReasoningTokens     int64
	CallCount           int64
	LatencyMS           int64
	ServerSideToolUsage map[string]int64
	RawUsageJSON        string
	ImageUsage          imageusage.Usage
}

func cameraQuickUsageCheckpoint(input appbilling.UsagePricingInput) cameraQuickUsageSnapshot {
	return cameraQuickUsageSnapshot{
		Authorization: input.Authorization, UserID: input.UserID, Source: input.Source, Operation: input.Operation,
		PlatformModelName: input.PlatformModelName, RoutedBindingCode: input.RoutedBindingCode, ProviderProtocol: input.ProviderProtocol,
		UpstreamName: input.UpstreamName, UpstreamModelName: input.UpstreamModelName, UsageServiceTier: input.UsageServiceTier,
		UsageSource: input.UsageSource, BilledReason: input.BilledReason, InputTokens: input.InputTokens, OutputTokens: input.OutputTokens,
		CacheReadTokens: input.CacheReadTokens, CacheWriteTokens: input.CacheWriteTokens, CacheWrite5mTokens: input.CacheWrite5mTokens,
		CacheWrite1hTokens: input.CacheWrite1hTokens, ReasoningTokens: input.ReasoningTokens, CallCount: input.CallCount,
		LatencyMS: input.LatencyMS, ServerSideToolUsage: input.ServerSideToolUsage, RawUsageJSON: input.RawUsageJSON, ImageUsage: input.ImageUsage,
	}
}

func (s cameraQuickUsageSnapshot) pricing() appbilling.UsagePricingInput {
	return appbilling.UsagePricingInput{
		Authorization: s.Authorization, UserID: s.UserID, Source: s.Source, Operation: s.Operation,
		PlatformModelName: s.PlatformModelName, RoutedBindingCode: s.RoutedBindingCode, ProviderProtocol: s.ProviderProtocol,
		UpstreamName: s.UpstreamName, UpstreamModelName: s.UpstreamModelName, UsageServiceTier: s.UsageServiceTier,
		UsageSource: s.UsageSource, BilledReason: s.BilledReason, InputTokens: s.InputTokens, OutputTokens: s.OutputTokens,
		CacheReadTokens: s.CacheReadTokens, CacheWriteTokens: s.CacheWriteTokens, CacheWrite5mTokens: s.CacheWrite5mTokens,
		CacheWrite1hTokens: s.CacheWrite1hTokens, ReasoningTokens: s.ReasoningTokens, CallCount: s.CallCount,
		LatencyMS: s.LatencyMS, ServerSideToolUsage: s.ServerSideToolUsage, RawUsageJSON: s.RawUsageJSON, ImageUsage: s.ImageUsage,
	}
}

// StartCameraQuickAccountingRecovery replays confirmed usage with its original
// authorization. It does not resend model requests or infer missing usage.
func (s *Service) StartCameraQuickAccountingRecovery(ctx context.Context) {
	repo, ok := s.repo.(cameraQuickAnalysisRepository)
	if !ok || s.billingSvc == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			if err := s.reconcileCameraQuickUsage(ctx, repo); err != nil && ctx.Err() == nil && s.logger != nil {
				s.logger.Warn("camera_quick_usage_recovery_scan_failed", zap.Error(err))
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}

func (s *Service) reconcileCameraQuickUsage(ctx context.Context, repo cameraQuickAnalysisRepository) error {
	tasks, err := repo.ListRecoverableCameraQuickUsage(ctx, 20)
	if err != nil {
		return err
	}
	for _, task := range tasks {
		var snapshot cameraQuickUsageSnapshot
		if err := json.Unmarshal([]byte(task.ObservedUsageJSON), &snapshot); err != nil {
			// Keep the evidence for inspection while allowing other records to recover.
			_ = repo.CloseCameraQuickUsage(ctx, task, false)
			if s.logger != nil {
				s.logger.Error("camera_quick_usage_evidence_invalid", zap.String("task_id", task.TaskID))
			}
			continue
		}
		settleCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		err = s.recordCameraQuickObservedUsage(settleCtx, repo, task, snapshot.pricing())
		cancel()
		if err != nil && s.logger != nil {
			s.logger.Warn("camera_quick_usage_recovery_failed", zap.String("task_id", task.TaskID))
		}
	}
	return nil
}
