package billing

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	appbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/billing"
	appsettings "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/settings"
	domainbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/billing"
	domainsettings "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/settings"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/pkg/secretbox"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
)

const testMobileAttempt = "0123456789abcdef0123456789abcdef"

type mobileCheckoutRepo struct {
	repository.BillingRepository
	order domainbilling.PaymentOrder
}

func TestMobileCheckoutDeadlineDoesNotReplaceAnIssuedOrder(t *testing.T) {
	now := time.Now()
	passed := now.Add(-time.Minute)
	order := &domainbilling.PaymentOrder{
		Status: domainbilling.PaymentStatusPending, CheckoutURL: "https://checkout.example.com/dispatched", ExpiredAt: &passed,
	}
	if status := mobileCheckoutStatus(order, now); status != domainbilling.PaymentStatusPending {
		t.Fatalf("issued checkout awaiting gateway notification = %q", status)
	}
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(http.MethodGet, mobileCheckoutPath, nil)
	writeMobileCheckout(ctx, order)
	if strings.Contains(recorder.Body.String(), order.CheckoutURL) {
		t.Fatalf("expired provider checkout leaked a resumable link: %s", recorder.Body.String())
	}
	order.CheckoutURL = ""
	if status := mobileCheckoutStatus(order, now); status != domainbilling.PaymentStatusExpired {
		t.Fatalf("unissued checkout status = %q", status)
	}
}

func (r mobileCheckoutRepo) GetPaymentOrderByOrderNo(_ context.Context, orderNo string) (*domainbilling.PaymentOrder, error) {
	if r.order.OrderNo != orderNo {
		return nil, repository.ErrNotFound
	}
	return &r.order, nil
}

type mobileStripeRepo struct {
	mobileCheckoutRepo
	closedStatus string
}

func (r *mobileStripeRepo) ClosePendingPaymentOrder(_ context.Context, orderNo, status string) error {
	if orderNo != r.order.OrderNo {
		return repository.ErrNotFound
	}
	r.closedStatus = status
	return nil
}

type stripeWebhookSettings struct {
	repository.SettingsRepository
	encryptedSecret string
}

func (s stripeWebhookSettings) ListByNamespace(_ context.Context, namespace string) ([]domainsettings.SystemSetting, error) {
	return []domainsettings.SystemSetting{{Namespace: namespace, Key: "stripe_webhook_secret", Value: s.encryptedSecret}}, nil
}

func TestMobileCheckoutReplaysOnlyOriginalTermsAndOwner(t *testing.T) {
	const userID = uint(21)
	orderNo := mobileOrderNo(userID, testMobileAttempt)
	original := CreateCheckoutRequest{OrderType: "topup", AmountMinorUnits: 1800, PaymentProvider: "stripe"}
	snapshot, err := json.Marshal(checkoutSnapshot{RequestHash: mobileCheckoutRequestHash(original)})
	if err != nil {
		t.Fatal(err)
	}
	order := domainbilling.PaymentOrder{OrderNo: orderNo, UserID: userID, Status: domainbilling.PaymentStatusPending,
		CheckoutURL: "https://checkout.example.com/current", SnapshotJSON: string(snapshot)}
	h := &Handler{service: appbilling.NewService(mobileCheckoutRepo{order: order})}
	for _, tc := range []struct {
		name       string
		userID     uint
		method     string
		request    CreateCheckoutRequest
		wantStatus int
	}{
		{"same attempt", userID, http.MethodPost, original, http.StatusOK},
		{"different amount", userID, http.MethodPost, CreateCheckoutRequest{OrderType: "topup", AmountMinorUnits: 500, PaymentProvider: "stripe"}, http.StatusConflict},
		{"order lookup", userID, http.MethodGet, CreateCheckoutRequest{}, http.StatusOK},
		{"different account", 22, http.MethodGet, CreateCheckoutRequest{}, http.StatusNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(recorder)
			body, err := json.Marshal(tc.request)
			if err != nil {
				t.Fatal(err)
			}
			ctx.Request = httptest.NewRequest(tc.method, mobileCheckoutPath+"/"+testMobileAttempt, strings.NewReader(string(body)))
			ctx.Params = gin.Params{{Key: "attempt", Value: testMobileAttempt}}
			ctx.Set(middleware.ContextKeyUserID, tc.userID)
			if tc.method == http.MethodPost {
				h.CreateMobileCheckout(ctx)
			} else {
				h.GetMobileCheckout(ctx)
			}
			if recorder.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d: %s", recorder.Code, tc.wantStatus, recorder.Body.String())
			}
			if hasLink := strings.Contains(recorder.Body.String(), order.CheckoutURL); hasLink != (tc.wantStatus == http.StatusOK) {
				t.Fatalf("unexpected checkout link visibility: %s", recorder.Body.String())
			}
		})
	}
}

func TestMobilePaymentReturnUsesConfiguredAPIAndFixedAppCallback(t *testing.T) {
	h := &Handler{cfg: config.NewRuntime(config.Config{Env: "prod", PublicAPIBaseURL: "https://api.example.com"})}
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodPost, "https://untrusted.example.com/checkout", nil)
	prepared, err := h.preparePaymentCheckout(ctx, domainbilling.PaymentProviderStripe, billingPaymentSettings{
		StripeSecretKey: "offline-test",
	}, CreateCheckoutRequest{SuccessURL: "https://untrusted.example.com/finish"}, testMobileAttempt)
	wantURL := "https://api.example.com/api/v1" + mobileCheckoutReturnPath + "/" + testMobileAttempt
	if err != nil || prepared.successURL != wantURL || prepared.cancelURL != wantURL {
		t.Fatalf("unexpected return preparation = %#v, err = %v", prepared, err)
	}

	recorder := httptest.NewRecorder()
	ctx, _ = gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(http.MethodGet, wantURL+"?returnURL=https://untrusted.example.com&payment=success&sign=private", nil)
	ctx.Params = gin.Params{{Key: "attempt", Value: testMobileAttempt}}
	h.MobileCheckoutReturn(ctx)
	page := recorder.Body.String()
	if recorder.Code != http.StatusOK || !strings.Contains(page, "com.deeix.chat:/billing/return?attempt="+testMobileAttempt) {
		t.Fatalf("return page = %d %s", recorder.Code, page)
	}
	for _, untrusted := range []string{"payment=success", "untrusted.example.com", "sign=private"} {
		if strings.Contains(page, untrusted) {
			t.Fatalf("return page included provider query parameter %q", untrusted)
		}
	}
}

func TestMobileStripeOnlyClosesOrdersOnMatchingSignedEvents(t *testing.T) {
	const webhookSecret = "offline-webhook-secret"
	keyring, err := secretbox.NewKeyring("offline-key")
	if err != nil {
		t.Fatal(err)
	}
	encryptedSecret, err := keyring.EncryptString(webhookSecret)
	if err != nil {
		t.Fatal(err)
	}
	order := domainbilling.PaymentOrder{OrderNo: mobileOrderNo(21, testMobileAttempt), Provider: domainbilling.PaymentProviderStripe,
		Status: domainbilling.PaymentStatusPending, PayAmountCents: 1800, PayCurrency: "USD", ExternalCheckoutID: "cs_test_original"}
	for _, tc := range []struct {
		name       string
		event      string
		checkoutID string
		secret     string
		wantHTTP   int
		wantStatus string
	}{
		{"signed expiry", "checkout.session.expired", order.ExternalCheckoutID, webhookSecret, http.StatusOK, domainbilling.PaymentStatusExpired},
		{"signed failure", "checkout.session.async_payment_failed", order.ExternalCheckoutID, webhookSecret, http.StatusOK, domainbilling.PaymentStatusFailed},
		{"wrong checkout", "checkout.session.expired", "cs_test_different", webhookSecret, http.StatusBadRequest, ""},
		{"untrusted signature", "checkout.session.expired", order.ExternalCheckoutID, "wrong-secret", http.StatusBadRequest, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := &mobileStripeRepo{mobileCheckoutRepo: mobileCheckoutRepo{order: order}}
			h := &Handler{service: appbilling.NewService(repo), settings: appsettings.NewService(stripeWebhookSettings{encryptedSecret: encryptedSecret}, keyring)}
			body := fmt.Sprintf(`{"type":%q,"data":{"object":{"id":%q,"client_reference_id":%q,"payment_status":"unpaid","amount_total":1800,"currency":"usd"}}}`,
				tc.event, tc.checkoutID, order.OrderNo)
			timestamp := time.Now().Unix()
			signature := hmac.New(sha256.New, []byte(tc.secret))
			fmt.Fprintf(signature, "%d.%s", timestamp, body)
			recorder := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(recorder)
			ctx.Request = httptest.NewRequest(http.MethodPost, "/api/v1/billing/payments/stripe/webhook", strings.NewReader(body))
			ctx.Request.Header.Set("Stripe-Signature", fmt.Sprintf("t=%d,v1=%s", timestamp, hex.EncodeToString(signature.Sum(nil))))
			h.StripeWebhook(ctx)
			if recorder.Code != tc.wantHTTP || repo.closedStatus != tc.wantStatus {
				t.Fatalf("result = %d, state = %q, response = %s", recorder.Code, repo.closedStatus, recorder.Body.String())
			}
		})
	}
}
