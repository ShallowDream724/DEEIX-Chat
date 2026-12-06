package billing

import (
	"context"
	"errors"
	"strings"
	"time"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

var ErrDirectBalanceBudget = errors.New("direct balance usage budget exceeded")

// AuthorizeDirectBalance prices the bounded request and reserves only account
// balance, independently of the normal chat billing mode.
func (s *Service) AuthorizeDirectBalance(ctx context.Context, refNo string, input UsagePricingInput, tools map[string]string, dailyLimit int64) (*domain.UsageAuthorization, error) {
	if input.UserID == 0 || strings.TrimSpace(refNo) == "" || input.Source == "" || dailyLimit < 0 {
		return nil, repository.ErrInvalidInput
	}
	at := time.Now().UTC()
	pricing, err := s.repo.GetModelPricing(ctx, input.PlatformModelName)
	if errors.Is(err, repository.ErrNotFound) || (err == nil && pricing == nil) {
		return nil, ErrModelPricingRequired
	}
	if err != nil {
		return nil, err
	}
	identity, err := s.resolvePlatformModelIdentity(ctx, input.PlatformModelName)
	if err != nil && !errors.Is(err, repository.ErrNotFound) {
		return nil, err
	}
	var groupID *uint
	subscription, err := s.GetCurrentSubscriptionSnapshot(ctx, input.UserID, at)
	if err != nil {
		return nil, err
	}
	if subscription != nil {
		groupID = subscription.PermissionGroupID
	}
	rate, err := s.resolveGroupRatePercent(ctx, input.UserID, identity.PlatformModelID, groupID)
	if err != nil {
		return nil, err
	}
	auth := &domain.UsageAuthorization{
		UserID: input.UserID, Mode: "usage", RefNo: refNo,
		DirectBalancePricing: &domain.DirectBalancePricingSnapshot{
			Pricing: *pricing, BillingAt: at, GroupRatePercent: rate, GroupID: groupID,
		},
	}
	if err := s.freezeNativeToolPricing(ctx, auth); err != nil {
		return nil, err
	}
	s.AuthorizeNativeTools(auth, tools)
	input.Authorization = auth
	estimate, err := s.BuildUsageLedger(ctx, input)
	if err != nil {
		return nil, err
	}
	if estimate.BilledNanousd == 0 {
		return auth, nil
	}
	reservation, err := s.repo.ReserveUsageBalance(ctx, domain.UsageBalanceReservationRequest{
		UserID: input.UserID, RefNo: refNo, Mode: auth.Mode, RequestedNanousd: estimate.BilledNanousd,
		Source: input.Source, DailyBudgetNanousd: dailyLimit, BillingAt: at,
	})
	switch {
	case errors.Is(err, repository.ErrUsageReservationLimitExceeded):
		return nil, ErrUsageConcurrencyLimitExceeded
	case errors.Is(err, repository.ErrInsufficientBalance):
		return nil, ErrUsageBalanceInsufficient
	case errors.Is(err, repository.ErrConflict):
		return nil, ErrUsageReservationConflict
	case errors.Is(err, repository.ErrUsageBudgetExceeded):
		return nil, ErrDirectBalanceBudget
	case err != nil:
		return nil, err
	}
	auth.Reservation = reservation
	return auth, nil
}

func (s *Service) ValidateDirectBalanceModel(ctx context.Context, modelName string) error {
	pricing, err := s.repo.GetModelPricing(ctx, modelName)
	if errors.Is(err, repository.ErrNotFound) || (err == nil && pricing == nil) {
		return ErrModelPricingRequired
	}
	if err != nil {
		return err
	}
	if !pricing.IsFree && domain.NormalizePricingMode(pricing.PricingMode) == domain.PricingModeDuration {
		return ErrModelPricingRequired
	}
	return nil
}
