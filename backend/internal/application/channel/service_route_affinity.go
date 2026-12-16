package channel

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	domainchannel "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/channel"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"go.uber.org/zap"
)

const (
	routeAffinityTTL        = 30 * 24 * time.Hour
	credentialBlockDuration = 5 * time.Minute
)

type chatRoutePreferences struct {
	scope      domainchannel.RouteAffinityScope
	checkpoint RouteBinding
	affinity   RouteBinding
	excluded   map[RouteCredential]struct{}
	signingKey []byte
}

func (s *Service) chatRoutePreferences(ctx context.Context, input ResolveRouteInput, modelID uint) chatRoutePreferences {
	if !input.ChatRouting || NormalizeTaskType(input.TaskType) != TaskTypeChat || normalizeRouteScope(input.Scope) != RouteScopeUser {
		return chatRoutePreferences{}
	}
	var preferences chatRoutePreferences
	if input.PreferredBinding != nil {
		preferences.checkpoint = *input.PreferredBinding
	}
	if len(input.ExcludedCredentials) > 0 {
		preferences.excluded = make(map[RouteCredential]struct{}, len(input.ExcludedCredentials))
		for _, credential := range input.ExcludedCredentials {
			preferences.excluded[credential] = struct{}{}
		}
	}
	preferences.signingKey = s.routeCredentialSigningKey()
	if input.UserID == 0 || input.ConversationID == 0 || modelID == 0 || s.cache == nil {
		return preferences
	}
	preferences.scope = domainchannel.RouteAffinityScope{
		UserID: input.UserID, ConversationID: input.ConversationID, PlatformModelID: modelID,
	}
	affinity, err := s.cache.GetRouteAffinity(ctx, preferences.scope)
	if err != nil {
		s.warn("get_chat_route_affinity_failed", zap.Error(err))
		return preferences
	}
	preferences.affinity = affinity
	return preferences
}

func (p chatRoutePreferences) preferredCandidate(candidates []routeCandidate, halfOpen map[uint]struct{}) *routeCandidate {
	if preferred := findBoundRoute(candidates, p.checkpoint, halfOpen); preferred != nil {
		return preferred
	}
	return findBoundRoute(candidates, p.affinity, halfOpen)
}

func findBoundRoute(candidates []routeCandidate, binding RouteBinding, halfOpen map[uint]struct{}) *routeCandidate {
	if binding.UpstreamID == 0 {
		return nil
	}
	var equivalent *routeCandidate
	for i := range candidates {
		row := candidates[i].row
		if _, skip := halfOpen[row.RouteID]; skip || !matchesRouteBinding(row, binding) {
			continue
		}
		if row.RouteID == binding.RouteID {
			return &candidates[i]
		}
		if equivalent == nil {
			equivalent = &candidates[i]
		}
	}
	return equivalent
}

func matchesRouteBinding(row repository.ChannelUpstreamRouteRow, binding RouteBinding) bool {
	if binding.UpstreamID == 0 || row.UpstreamID != binding.UpstreamID || (binding.Protocol != "" && row.Protocol != binding.Protocol) {
		return false
	}
	if binding.UpstreamModelID != 0 {
		return row.UpstreamModelID == binding.UpstreamModelID
	}
	return binding.RouteID != 0 && row.RouteID == binding.RouteID
}

func (s *Service) routeCredentialSigningKey() []byte {
	if s == nil || s.cfg == nil {
		return nil
	}
	secret := strings.TrimSpace(s.cfg.Snapshot().DataEncryptionKey)
	if secret == "" {
		return nil
	}
	key := sha256.Sum256([]byte("deeix:chat:route-credential:v1:" + secret))
	return key[:]
}

func routeCredentialFingerprint(signingKey []byte, source string, key string) string {
	key = strings.TrimSpace(key)
	if len(signingKey) == 0 || key == "" {
		return ""
	}
	mac := hmac.New(sha256.New, signingKey)
	_, _ = mac.Write([]byte(source + "\x00" + key))
	return hex.EncodeToString(mac.Sum(nil))
}

type routeKey struct {
	value       string
	fingerprint string
}

func (s *Service) eligibleRouteKeys(ctx context.Context, row repository.ChannelUpstreamRouteRow, entries []domainchannel.APIKey, preferences chatRoutePreferences) []routeKey {
	keys := make([]routeKey, 0, len(entries))
	identifyKeys := len(preferences.signingKey) > 0 && row.UpstreamID != 0 && !usesCustomAuthorization(row)
	source := "upstream:" + strconv.FormatUint(uint64(row.UpstreamID), 10)
	var fingerprints []string
	for _, entry := range entries {
		if (entry.Status != "" && entry.Status != "active") || strings.TrimSpace(entry.Key) == "" {
			continue
		}
		key := routeKey{value: entry.Key}
		if identifyKeys {
			key.fingerprint = routeCredentialFingerprint(preferences.signingKey, source, entry.Key)
			credential := RouteCredential{UpstreamID: row.UpstreamID, CredentialFingerprint: key.fingerprint}
			if _, excluded := preferences.excluded[credential]; excluded {
				continue
			}
			fingerprints = append(fingerprints, key.fingerprint)
		}
		keys = append(keys, key)
	}
	if s.cache == nil || len(fingerprints) == 0 {
		return keys
	}
	blocked, err := s.cache.GetBlockedRouteCredentials(ctx, row.UpstreamID, fingerprints)
	if err != nil {
		s.warn("get_blocked_route_credentials_failed", zap.Uint("upstream_id", row.UpstreamID), zap.Error(err))
		return keys
	}
	eligible := keys[:0]
	for _, key := range keys {
		if !blocked[key.fingerprint] {
			eligible = append(eligible, key)
		}
	}
	return eligible
}

// Custom authentication can override the configured key at the adapter.
// Treat the credential as unknown for isolation and protocol resumption.
func usesCustomAuthorization(row repository.ChannelUpstreamRouteRow) bool {
	var headers map[string]any
	_ = json.Unmarshal([]byte(mergeHeaderJSON(row.HeadersJSON, row.RouteHeadersJSON)), &headers)
	for name := range headers {
		switch strings.ToLower(strings.TrimSpace(name)) {
		case "authorization", "api-key", "x-api-key", "x-goog-api-key", "cookie":
			return true
		}
	}
	return false
}

func (s *Service) pickRouteKey(ctx context.Context, row repository.ChannelUpstreamRouteRow, keys []routeKey, strategy string, preferences chatRoutePreferences, halfOpen bool) routeKey {
	if !halfOpen {
		for _, binding := range []RouteBinding{preferences.checkpoint, preferences.affinity} {
			if binding.CredentialFingerprint == "" || !matchesRouteBinding(row, binding) {
				continue
			}
			for _, key := range keys {
				if key.fingerprint == binding.CredentialFingerprint {
					return key
				}
			}
		}
	}
	return keys[s.pickAPIKeyIndex(ctx, row.UpstreamID, strategy, len(keys))]
}

func (s *Service) recordRouteAffinity(ctx context.Context, route *ResolvedRoute) {
	if route.routeAffinityScope == (domainchannel.RouteAffinityScope{}) || route.RouteID == 0 {
		return
	}
	if err := s.cache.SetRouteAffinity(ctx, route.routeAffinityScope, route.Binding(), routeAffinityTTL); err != nil {
		s.warn("set_chat_route_affinity_failed", zap.Uint("route_id", route.RouteID), zap.Error(err))
	}
}

func (s *Service) blockRouteCredential(ctx context.Context, route *ResolvedRoute, cause error) {
	retryAfter := min(upstreamRetryAfterSeconds(cause, time.Now()), int((24*time.Hour)/time.Second))
	blockDuration := max(credentialBlockDuration, time.Duration(retryAfter)*time.Second)
	if err := s.cache.BlockRouteCredential(ctx, route.Binding().Credential(), blockDuration); err != nil {
		s.warn("block_route_credential_failed", zap.Uint("upstream_id", route.UpstreamID), zap.Error(err))
	}
}

// ShouldFailoverCredential recognizes explicit key/authorization token errors
// before request acceptance. A general authentication failure or 429 is not
// evidence that another configured credential has access or capacity.
func ShouldFailoverCredential(cause error) bool {
	if llm.RequestWasAccepted(cause) || errors.Is(cause, context.Canceled) {
		return false
	}
	var upstreamErr *llm.UpstreamError
	if !errors.As(cause, &upstreamErr) {
		return false
	}
	status := upstreamErr.StatusCode
	authError := status == http.StatusBadRequest || status == http.StatusUnauthorized || status == http.StatusForbidden
	quotaError := status == http.StatusPaymentRequired || status == http.StatusForbidden || status == http.StatusTooManyRequests
	if !authError && !quotaError {
		return false
	}
	var payload struct {
		Code    any    `json:"code"`
		Message string `json:"message"`
		Error   struct {
			Code    any    `json:"code"`
			Message string `json:"message"`
			Details []struct {
				Reason string `json:"reason"`
			} `json:"details"`
		} `json:"error"`
	}
	if json.Unmarshal([]byte(upstreamErr.Body), &payload) == nil {
		// Google uses a numeric error.code and reports the credential error
		// in google.rpc.ErrorInfo. Project-level limits are not key failures.
		if authError {
			for _, detail := range payload.Error.Details {
				if strings.EqualFold(detail.Reason, "API_KEY_INVALID") {
					return true
				}
			}
		}
		for _, value := range []any{payload.Error.Code, payload.Code} {
			raw, _ := value.(string)
			switch strings.ToLower(strings.TrimSpace(raw)) {
			case "invalid_api_key", "api_key_invalid", "api_key_expired", "api_key_revoked", "api_key_disabled":
				return authError
			case "invalid_token", "token_expired", "token_revoked", "token_disabled":
				return status == http.StatusUnauthorized || status == http.StatusForbidden
			case "token_quota_exceeded", "token_quota_exhausted", "insufficient_token_quota", "api_key_quota_exceeded":
				return quotaError
			}
		}
	}
	for _, raw := range []string{upstreamErr.Message, payload.Error.Message, payload.Message} {
		message := strings.ToLower(strings.TrimSpace(raw))
		if authError && hasMessagePrefix(message, "incorrect api key provided", "invalid api key", "invalid x-api-key", "api key expired", "api key is invalid", "api key has expired", "api key not valid.") ||
			status == http.StatusUnauthorized && hasMessagePrefix(message, "invalid token", "令牌已过期", "令牌已禁用", "无效的令牌") ||
			quotaError && hasMessagePrefix(message, "api key quota exceeded", "token quota exceeded", "token quota is not enough, token remain quota:", "该令牌额度已用尽", "令牌额度已用尽") {
			return true
		}
	}
	return false
}

func hasMessagePrefix(message string, prefixes ...string) bool {
	for _, prefix := range prefixes {
		if strings.HasPrefix(message, prefix) {
			return true
		}
	}
	return false
}
