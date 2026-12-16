package channel

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"testing/synctest"
	"time"

	domainchannel "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/channel"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/cache/memory"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

const routingTestEncryptionKey = "test-routing-encryption-key-32-bytes"

func routeWithKeys(t *testing.T, routeID, upstreamID uint, priority int, keys ...string) repository.ChannelUpstreamRouteRow {
	t.Helper()
	payload := apiKeysPayload{Strategy: "round_robin"}
	for _, value := range keys {
		payload.Keys = append(payload.Keys, apiKeyPayload{Key: value, Status: "active"})
	}
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	encrypted, err := encryptAPIKeys(testKeyring(t, routingTestEncryptionKey), string(data))
	if err != nil {
		t.Fatal(err)
	}
	return repository.ChannelUpstreamRouteRow{
		RouteID: routeID, UpstreamID: upstreamID, UpstreamModelID: upstreamID + 100,
		PlatformModelID: 10, PlatformModelName: "test-model", ModelKindsJSON: `["chat"]`,
		BaseURL: "https://upstream.example.com/v1", Protocol: llm.AdapterOpenAIResponses,
		APIKeysEnc: encrypted, BindingCode: "binding", UpstreamModelName: "actual-model",
		Weight: 1, RoutePriority: priority,
	}
}

func affinityTestService(routes []repository.ChannelUpstreamRouteRow, cache repository.ChannelCacheRepository) (*Service, *routeResolutionRepositoryStub) {
	repo := &routeResolutionRepositoryStub{
		model:  domainchannel.PlatformModel{ID: 10, PlatformModelName: "test-model", AccessScope: ModelAccessScopePublic},
		routes: routes,
	}
	return newTestService(config.Config{DataEncryptionKey: routingTestEncryptionKey}, repo, nil, cache, nil), repo
}

func requireRoute(t *testing.T, svc *Service, input ResolveRouteInput, wantRoute uint, wantKey string) *ResolvedRoute {
	t.Helper()
	route, err := svc.ResolveRoute(t.Context(), input)
	if err != nil {
		t.Fatal(err)
	}
	if route.RouteID != wantRoute || route.APIKey != wantKey {
		t.Fatalf("got route %d and key %q, want route %d and key %q", route.RouteID, route.APIKey, wantRoute, wantKey)
	}
	return route
}

func TestChatRouteAffinityUsesSuccessfulBindingsAndDoesNotAdvanceUnselectedKeys(t *testing.T) {
	cache := memory.NewChannelCache(memory.New())
	routes := []repository.ChannelUpstreamRouteRow{
		routeWithKeys(t, 1, 101, 1, "first-a", "first-b"),
		routeWithKeys(t, 2, 102, 1, "second-a", "second-b"),
	}
	service, _ := affinityTestService(routes, cache)
	input := ResolveRouteInput{UserID: 17, ConversationID: 9, PlatformModelName: "test-model", ChatRouting: true}
	// Select the second route for the first request without sampling the first.
	input.ExcludedRouteIDs = []uint{1}
	initial := requireRoute(t, service, input, 2, "second-a")
	if initial.CredentialFingerprint == "" || initial.CredentialFingerprint == initial.APIKey {
		t.Fatal("expected a non-plaintext credential fingerprint")
	}
	service.MarkRouteSuccess(t.Context(), initial)

	// A separately constructed service sees the same preference after the
	// configured ordering changes. Reusing it must leave the cursor untouched.
	routes[1] = routeWithKeys(t, 2, 102, 1, "second-b", "second-a")
	otherService, _ := affinityTestService(routes, cache)
	input.ExcludedRouteIDs = nil
	sticky := requireRoute(t, otherService, input, 2, "second-a")
	if sticky.CredentialFingerprint != initial.CredentialFingerprint {
		t.Fatal("credential fingerprint changed after key reorder")
	}

	input.ExcludedRouteIDs = []uint{2}
	different := requireRoute(t, otherService, input, 1, "first-a")
	otherService.MarkRouteFailure(t.Context(), different, llm.MarkRequestAccepted(&llm.UpstreamError{StatusCode: http.StatusBadGateway}))
	input.ExcludedRouteIDs = nil
	requireRoute(t, service, input, 2, "second-a")
	if next, _ := cache.IncrAPIKeyCounter(t.Context(), 102); next != 1 {
		t.Fatalf("sticking to a configured key advanced the round-robin cursor to %d", next)
	}
	if next, _ := cache.IncrAPIKeyCounter(t.Context(), 101); next != 1 {
		t.Fatalf("unselected route advanced the round-robin cursor to %d", next)
	}
}

func TestChatCheckpointTakesPriorityOverLatestSuccessfulBindingWithinRoutePriority(t *testing.T) {
	cache := memory.NewChannelCache(memory.New())
	routes := []repository.ChannelUpstreamRouteRow{
		routeWithKeys(t, 1, 101, 1, "first"),
		routeWithKeys(t, 2, 102, 1, "second"),
	}
	service, repo := affinityTestService(routes, cache)
	input := ResolveRouteInput{UserID: 17, ConversationID: 9, PlatformModelName: "test-model", ChatRouting: true}
	input.ExcludedRouteIDs = []uint{2}
	checkpoint := requireRoute(t, service, input, 1, "first").Binding()
	input.ExcludedRouteIDs = []uint{1}
	service.MarkRouteSuccess(t.Context(), requireRoute(t, service, input, 2, "second"))

	input.ExcludedRouteIDs = nil
	requireRoute(t, service, input, 2, "second")
	input.PreferredBinding = &checkpoint
	requireRoute(t, service, input, 1, "first")

	// The selected alias still limits the available routes. A different route
	// ID can refer to the same upstream binding and credential.
	routes[0].RouteID = 3
	routes[0].PlatformModelID = 11
	routes[0].PlatformModelName = "test-alias"
	routes[1].PlatformModelID = 11
	repo.model.ID = 11
	input.PlatformModelName = "test-alias"
	requireRoute(t, service, input, 3, "first")
	for _, scope := range []domainchannel.RouteAffinityScope{
		{UserID: 17, ConversationID: 9, PlatformModelID: 11},
		{UserID: 18, ConversationID: 9, PlatformModelID: 10},
		{UserID: 17, ConversationID: 19, PlatformModelID: 10},
	} {
		binding, err := cache.GetRouteAffinity(t.Context(), scope)
		if err != nil || binding.RouteID != 0 {
			t.Fatalf("success leaked to scope %+v: binding=%+v, error=%v", scope, binding, err)
		}
	}
	routes[0], routes[1] = routes[1], routes[0]
	routes[1].RoutePriority = 2
	requireRoute(t, service, input, 2, "second")
}

func TestChatHalfOpenCheckpointPreservesHealthyPreferenceAndReleasesProbe(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cache := memory.NewChannelCache(memory.New())
		service, repo := affinityTestService([]repository.ChannelUpstreamRouteRow{
			routeWithKeys(t, 1, 101, 1, "checkpoint-key", "probe-key"),
			routeWithKeys(t, 2, 102, 1, "healthy-key"),
		}, cache)
		repo.breakerDefaults.Enabled = true
		input := ResolveRouteInput{UserID: 17, ConversationID: 9, PlatformModelName: "test-model", ChatRouting: true}
		input.ExcludedRouteIDs = []uint{2}
		checkpoint := requireRoute(t, service, input, 1, "checkpoint-key").Binding()
		input.ExcludedRouteIDs = []uint{1}
		service.MarkRouteSuccess(t.Context(), requireRoute(t, service, input, 2, "healthy-key"))
		if err := cache.RecordCircuitFailure(t.Context(), repository.CircuitFailureInput{
			UpstreamID: 101, ModelKey: bindingCircuitKey("binding"), UpstreamFailureThreshold: 1, UpstreamDurationSec: 1,
		}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)

		input.ExcludedRouteIDs = nil
		input.PreferredBinding = &checkpoint
		requireRoute(t, service, input, 2, "healthy-key")
		input.ExcludedRouteIDs = []uint{2}
		probe := requireRoute(t, service, input, 1, "probe-key")
		if !probe.UpstreamProbeGranted {
			t.Fatal("expected the ordinary selection to acquire the released half-open probe")
		}
	})
}

func TestCredentialFailureSkipsOnlyTheFailedKeyUntilOrdinaryRateLimit(t *testing.T) {
	cache := memory.NewChannelCache(memory.New())
	service, repo := affinityTestService([]repository.ChannelUpstreamRouteRow{
		routeWithKeys(t, 1, 101, 1, "first-key", "next-key"),
		routeWithKeys(t, 2, 102, 2, "fallback"),
	}, cache)
	repo.breakerDefaults.Enabled = true
	input := ResolveRouteInput{UserID: 17, ConversationID: 9, PlatformModelName: "test-model", ChatRouting: true}
	first := requireRoute(t, service, input, 1, "first-key")
	service.MarkRouteSuccess(t.Context(), first)
	firstBinding := first.Binding()
	input.PreferredBinding = &firstBinding
	credentialError := &llm.UpstreamError{StatusCode: http.StatusTooManyRequests, Body: `{"error":{"code":"token_quota_exhausted"}}`}
	service.MarkRouteFailure(t.Context(), first, credentialError)
	if remaining, err := cache.GetRateLimitBackoff(t.Context(), 101, 1); err != nil || remaining != 0 {
		t.Fatalf("credential failure set route backoff: %v (%v)", remaining, err)
	}
	if open, _ := cache.QueryUpstreamCircuitStatus(t.Context(), 101); open {
		t.Fatal("credential failure opened circuit for upstream")
	}
	second := requireRoute(t, service, input, 1, "next-key")
	service.MarkRouteSuccess(t.Context(), second)
	service.MarkRouteFailure(t.Context(), second, &llm.UpstreamError{StatusCode: http.StatusTooManyRequests})
	if remaining, err := cache.GetRateLimitBackoff(t.Context(), 101, 1); err != nil || remaining <= 0 {
		t.Fatalf("ordinary rate limit did not set route backoff: %v (%v)", remaining, err)
	}
	requireRoute(t, service, input, 2, "fallback")
}

func TestChatCredentialExclusionWorksWithoutCacheAndDuringKeyRemoval(t *testing.T) {
	service, repo := affinityTestService([]repository.ChannelUpstreamRouteRow{
		routeWithKeys(t, 1, 101, 1, "first-key", "next-key"),
		routeWithKeys(t, 2, 102, 2, "next-key"),
	}, nil)
	input := ResolveRouteInput{UserID: 17, PlatformModelName: "test-model", ChatRouting: true}
	first := requireRoute(t, service, input, 1, "first-key").Binding()
	input.PreferredBinding = &first
	input.ExcludedCredentials = []RouteCredential{first.Credential()}
	second := requireRoute(t, service, input, 1, "next-key").Binding()
	input.ExcludedCredentials = append(input.ExcludedCredentials, second.Credential())
	fallback := requireRoute(t, service, input, 2, "next-key")
	if fallback.CredentialFingerprint == second.CredentialFingerprint {
		t.Fatal("credential fingerprint is shared across upstreams")
	}
	input.ExcludedRouteIDs = []uint{2}
	if _, err := service.ResolveRoute(t.Context(), input); !errors.Is(err, ErrAllRoutesUnavailable) {
		t.Fatalf("ResolveRoute() retried an exhausted upstream: %v", err)
	}
	input.ExcludedRouteIDs = nil
	repo.routes[0] = routeWithKeys(t, 1, 101, 1, "replacement")
	input.ExcludedCredentials = nil
	requireRoute(t, service, input, 1, "replacement")
	input.ExcludedRouteIDs = []uint{1, 2}
	if _, err := service.ResolveRoute(t.Context(), input); !errors.Is(err, ErrAllRoutesUnavailable) {
		t.Fatalf("ResolveRoute() error = %v, want ErrAllRoutesUnavailable", err)
	}
}

func TestPersonalChatCredentialFingerprintTracksConfiguredSourceAndKey(t *testing.T) {
	service := &Service{cfg: config.NewRuntime(config.Config{DataEncryptionKey: routingTestEncryptionKey})}
	input := ExternalRouteInput{
		ExternalModel: ExternalModel{Ref: "personal:one/gpt-5.5", Model: "gpt-5.5", Protocols: []string{llm.AdapterOpenAIResponses}},
		BaseURL:       "https://api.openai.com/v1", APIKey: "personal-key", TaskType: TaskTypeChat,
	}
	first, err := service.BuildExternalRoute(input)
	if err != nil || first.UpstreamID != 0 || first.CredentialFingerprint == "" || first.CredentialFingerprint == input.APIKey {
		t.Fatalf("personal source did not get a fingerprint without a platform ID: error=%v", err)
	}
	input.APIKey = "other-key"
	rotated, err := service.BuildExternalRoute(input)
	if err != nil || rotated.CredentialFingerprint == first.CredentialFingerprint {
		t.Fatalf("fingerprint did not change after a personal key change: error=%v", err)
	}
	input.APIKey = "personal-key"
	input.Ref = "personal:two/gpt-5.5"
	other, err := service.BuildExternalRoute(input)
	if err != nil || other.CredentialFingerprint == first.CredentialFingerprint {
		t.Fatalf("fingerprint was shared across personal providers: error=%v", err)
	}
}

func TestChatRouteWithCustomAuthenticationHasNoKeyFingerprint(t *testing.T) {
	row := routeWithKeys(t, 1, 101, 1, "first-key", "second-key")
	service, repo := affinityTestService([]repository.ChannelUpstreamRouteRow{row}, memory.NewChannelCache(memory.New()))
	input := ResolveRouteInput{UserID: 17, ConversationID: 9, PlatformModelName: "test-model", ChatRouting: true}
	first := requireRoute(t, service, input, 1, "first-key")
	service.MarkRouteSuccess(t.Context(), first)
	repo.routes[0].RouteHeadersJSON = `{"aUtHoRiZaTiOn":"Bearer configured-header"}`
	route := requireRoute(t, service, input, 1, "second-key")
	if route.CredentialFingerprint != "" {
		t.Fatal("custom authentication was attributed to a key from the configured rotation")
	}
}

func TestShouldFailoverCredentialRequiresExplicitRejectionBeforeAcceptance(t *testing.T) {
	for _, test := range []struct {
		name  string
		cause error
		want  bool
	}{
		{"invalid API key", &llm.UpstreamError{StatusCode: 401, Body: `{"error":{"code":"invalid_api_key"}}`}, true},
		{"Google credential", &llm.UpstreamError{StatusCode: 400, Body: `{"error":{"code":400,"details":[{"reason":"API_KEY_INVALID"}]}}`}, true},
		{"Google project restrictions", &llm.UpstreamError{StatusCode: 403, Body: `{"error":{"code":403,"details":[{"reason":"SERVICE_DISABLED"}]}}`}, false},
		{"explicit token expiry", &llm.UpstreamError{StatusCode: 401, Message: "令牌已过期"}, true},
		{"New API invalid key", &llm.UpstreamError{StatusCode: 401, Message: "Invalid token"}, true},
		{"New API token quota", &llm.UpstreamError{StatusCode: 403, Body: `{"error":{"code":"pre_consume_token_quota_failed","message":"token quota is not enough, token remain quota: 0, need quota: 1"}}`}, true},
		{"New API ambiguous token reservation error", &llm.UpstreamError{StatusCode: 403, Body: `{"error":{"code":"pre_consume_token_quota_failed","message":"database error"}}`}, false},
		{"token quota", &llm.UpstreamError{StatusCode: 429, Body: `{"code":"token_quota_exceeded"}`}, true},
		{"bare rate limit", &llm.UpstreamError{StatusCode: 429}, false},
		{"provider quota", &llm.UpstreamError{StatusCode: 429, Body: `{"error":{"code":"insufficient_quota"}}`}, false},
		{"permission", &llm.UpstreamError{StatusCode: 403, Message: "Access denied to model"}, false},
		{"bare unauthorized", &llm.UpstreamError{StatusCode: 401}, false},
		{"accepted stream", llm.MarkRequestAccepted(&llm.UpstreamError{StatusCode: 401, Message: "invalid api key"}), false},
		{"caller cancellation", context.Canceled, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := ShouldFailoverCredential(test.cause); got != test.want {
				t.Fatalf("ShouldFailoverCredential() = %v, want %v", got, test.want)
			}
		})
	}
}
