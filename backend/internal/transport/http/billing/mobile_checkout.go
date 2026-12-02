package billing

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"time"

	appbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/billing"
	domainbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/response"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
)

const mobileCheckoutPath = "/billing/payments/mobile-checkout"
const mobileCheckoutReturnPath = "/billing/payments/mobile-return"

var mobileAttemptPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

// CreateMobileCheckout reserves or resumes a checkout using the caller's attempt ID.
// @Summary 创建或恢复移动端支付收银台
// @Tags billing
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param attempt path string true "客户端付款尝试标识"
// @Param body body CreateCheckoutRequest true "支付参数"
// @Success 200 {object} CheckoutResponseDoc
// @Failure 409 {object} ErrorDoc
// @Router /billing/payments/mobile-checkout/{attempt} [post]
func (h *Handler) CreateMobileCheckout(c *gin.Context) {
	attempt := c.Param("attempt")
	if !mobileAttemptPattern.MatchString(attempt) {
		response.ErrorFrom(c, http.StatusBadRequest, appbilling.ErrInvalidPaymentOrder)
		return
	}
	h.createCheckout(c, attempt)
}

// GetMobileCheckout returns only the authenticated user's payment order.
// @Summary 查询移动端支付单状态
// @Tags billing
// @Produce json
// @Security BearerAuth
// @Param attempt path string true "客户端付款尝试标识"
// @Success 200 {object} CheckoutResponseDoc
// @Failure 404 {object} ErrorDoc
// @Router /billing/payments/mobile-checkout/{attempt} [get]
func (h *Handler) GetMobileCheckout(c *gin.Context) {
	attempt := c.Param("attempt")
	if !mobileAttemptPattern.MatchString(attempt) {
		response.ErrorFrom(c, http.StatusNotFound, appbilling.ErrPaymentOrderNotFound)
		return
	}
	userID := middleware.MustUserID(c)
	order, err := h.service.GetPaymentOrder(c.Request.Context(), mobileOrderNo(userID, attempt))
	if errors.Is(err, appbilling.ErrPaymentOrderNotFound) || (err == nil && order.UserID != userID) {
		response.ErrorFrom(c, http.StatusNotFound, appbilling.ErrPaymentOrderNotFound)
		return
	}
	if err != nil {
		response.InternalError(c, err)
		return
	}
	writeMobileCheckout(c, order)
}

func mobileOrderNo(userID uint, attempt string) string {
	digest := sha256.Sum256([]byte(fmt.Sprintf("mobile-checkout:%d:%s", userID, attempt)))
	return domainbilling.MobilePaymentOrderPrefix + hex.EncodeToString(digest[:16])
}

func mobileCheckoutRequestHash(req CreateCheckoutRequest) string {
	req.SuccessURL = ""
	req.CancelURL = ""
	encoded, _ := json.Marshal(req)
	digest := sha256.Sum256(encoded)
	return hex.EncodeToString(digest[:])
}

type checkoutSnapshot struct {
	RequestHash     string `json:"checkout_request_hash"`
	PlanName        string `json:"plan_name"`
	PlanCode        string `json:"plan_code"`
	PlanDescription string `json:"plan_description"`
}

func mobileCheckoutSnapshot(order *domainbilling.PaymentOrder) checkoutSnapshot {
	var snapshot checkoutSnapshot
	_ = json.Unmarshal([]byte(order.SnapshotJSON), &snapshot)
	return snapshot
}

func (s checkoutSnapshot) plan() *domainbilling.Plan {
	return &domainbilling.Plan{Name: s.PlanName, Code: s.PlanCode, Description: s.PlanDescription}
}

// findMobileCheckout answers a completed preparation directly. An order without a
// link can retry preparation with the immutable quote and the same provider key.
func (h *Handler) findMobileCheckout(c *gin.Context, userID uint, identity *appbilling.CheckoutAttempt) (*domainbilling.PaymentOrder, bool) {
	order, err := h.service.GetPaymentOrder(c.Request.Context(), identity.OrderNo)
	if errors.Is(err, appbilling.ErrPaymentOrderNotFound) {
		return nil, false
	}
	if err != nil {
		response.InternalError(c, err)
		return nil, true
	}
	if order.UserID != userID || mobileCheckoutSnapshot(order).RequestHash != identity.RequestHash {
		response.ErrorFrom(c, http.StatusConflict, appbilling.ErrCheckoutAttemptConflict)
		return nil, true
	}
	if order.CheckoutURL != "" || mobileCheckoutStatus(order, time.Now()) != domainbilling.PaymentStatusPending {
		writeMobileCheckout(c, order)
		return nil, true
	}
	return order, false
}

func mobileCheckoutStatus(order *domainbilling.PaymentOrder, now time.Time) string {
	if order.Status == domainbilling.PaymentStatusPending && order.CheckoutURL == "" && checkoutDeadlinePassed(order, now) {
		return domainbilling.PaymentStatusExpired
	}
	return order.Status
}

func checkoutDeadlinePassed(order *domainbilling.PaymentOrder, now time.Time) bool {
	return order.ExpiredAt != nil && !now.Before(*order.ExpiredAt)
}

func writeMobileCheckout(c *gin.Context, order *domainbilling.PaymentOrder) {
	result := toCheckoutResponse(order)
	now := time.Now()
	result.Status = mobileCheckoutStatus(order, now)
	if result.Status != domainbilling.PaymentStatusPending || checkoutDeadlinePassed(order, now) {
		result.CheckoutURL = ""
	}
	c.Header("Cache-Control", "no-store")
	response.Success(c, CheckoutDataResponse{Checkout: result})
}

// MobileCheckoutReturn hands control back to the app. Gateway parameters never
// enter the callback, and visiting this page does not change the payment order.
func (h *Handler) MobileCheckoutReturn(c *gin.Context) {
	attempt := c.Param("attempt")
	if !mobileAttemptPattern.MatchString(attempt) {
		c.Status(http.StatusNotFound)
		return
	}
	callback := "com.deeix.chat:/billing/return?attempt=" + attempt
	c.Header("Cache-Control", "no-store")
	c.Header("Referrer-Policy", "no-referrer")
	c.Header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
	c.Data(http.StatusOK, "text/html; charset=utf-8", []byte(fmt.Sprintf(mobileCheckoutReturnPage, callback, callback)))
}

const mobileCheckoutReturnPage = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="0;url=%s">
<title>DEEIX</title>
<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;font:16px system-ui}a{color:inherit;padding:12px 18px;border:1px solid;border-radius:8px;text-decoration:none}</style>
<a href="%s">返回 DEEIX · <span lang="en">Return to DEEIX</span></a>
</html>`
