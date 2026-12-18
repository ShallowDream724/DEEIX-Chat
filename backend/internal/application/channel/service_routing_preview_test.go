package channel

import (
	"errors"
	"testing"
	"time"

	domainchannel "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/channel"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

func TestPlatformAndPersonalRoutesShareDisplayedCatalogContextWindow(t *testing.T) {
	const encryptionKey = "test-data-encryption-key-32-bytes"
	const auto = `{"contextWindow":64000,"_deeixContextWindowMode":"auto","maxOutputTokens":4096}`
	keys, err := encryptAPIKeys(testKeyring(t, encryptionKey), `{"strategy":"failover","keys":[{"key":"sk-test"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	first := repository.ChannelUpstreamRouteRow{
		RouteID: 1, UpstreamID: 2, UpstreamModelID: 3, BindingCode: "first",
		PlatformModelID: 10, PlatformModelName: "relay-only", ModelVendor: "anthropic",
		UpstreamModelName: "claude-alias", ModelKindsJSON: `["chat"]`,
		Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://api.openai.com/v1",
		APIKeysEnc: keys, ModelCapabilitiesJSON: auto, RoutePriority: 1,
	}
	second := first
	second.RouteID, second.BindingCode, second.Protocol, second.RoutePriority = 2, "relay", llm.AdapterOpenRouterChat, 2
	repo := &routeResolutionRepositoryStub{
		model:  domainchannel.PlatformModel{ID: 10, PlatformModelName: "relay-only", AccessScope: ModelAccessScopePublic},
		routes: []repository.ChannelUpstreamRouteRow{first, second},
	}
	service := newTestService(config.Config{DataEncryptionKey: encryptionKey}, repo, nil, nil, nil)
	entries := []domainchannel.ModelCatalogEntry{{
		Provider: "openrouter", ModelID: "anthropic/relay-only", ContextWindow: 200_000, InputModalities: []string{"text", "pdf"},
		Reasoning: true, Options: []domainchannel.ReasoningCatalogOption{
			{Type: domainchannel.ReasoningCatalogOptionEffort, Values: []string{"low", "high"}},
		},
	}}
	service.SetModelCatalogSources(nil, nil, reasoningTestSnapshot("builtin", time.Now(), entries))
	service.LoadModelCatalog(t.Context())

	info := service.ModelCapabilityResolver().Resolve(ModelView{
		PlatformModelName: "relay-only", Vendor: "anthropic", CapabilitiesJSON: auto,
		ProtocolsJSON: `["openai_chat_completions","openrouter_chat_completions"]`,
	})
	if info.ContextWindow != 200_000 || !info.InputModalities.Supports(domainchannel.InputModalityPDF) || info.View == nil {
		t.Fatalf("expected catalog capabilities on the model card, got %+v", info)
	}
	input := ResolveRouteInput{PlatformModelName: "relay-only", TaskType: TaskTypeChat}
	preview, err := service.PreviewRoutes(t.Context(), input)
	if err != nil || len(preview) != 2 {
		t.Fatalf("preview routes = %v, error = %v", preview, err)
	}
	input.ExcludedRouteIDs = []uint{second.RouteID}
	selected, err := service.ResolveRoute(t.Context(), input)
	if err != nil || selected.RouteID != first.RouteID {
		t.Fatalf("selected route = %+v, error = %v", selected, err)
	}
	for _, route := range append(preview, selected) {
		caps := route.ModelCaps(32_000)
		modalities := domainchannel.ResolveInputModalities(route.ModelCapabilitiesJSON, route.CatalogInputModalities)
		if caps.ContextWindow != info.ContextWindow || caps.MaxOutputTokens != 4096 || !modalities.Supports(domainchannel.InputModalityPDF) {
			t.Fatalf("route %d disagrees with the model card: %+v %+v", route.RouteID, caps, modalities)
		}
		if route.CatalogReasoning == nil || !route.CatalogReasoning.HasLevel("high") {
			t.Fatalf("route %d dropped a supported reasoning level", route.RouteID)
		}
	}

	external := ExternalModel{
		Ref: "personal:1/anthropic/relay-only", Model: "anthropic/relay-only",
		Protocols: []string{llm.AdapterOpenAIChatCompletions},
	}
	personal, err := service.BuildExternalRoute(ExternalRouteInput{ExternalModel: external, TaskType: TaskTypeChat})
	if err != nil {
		t.Fatal(err)
	}
	personalInfo := service.ModelCapabilityResolver().ResolveExternal(service.ExternalModelView(external))
	if got := personal.ModelCaps(32_000).ContextWindow; got != 200_000 || personalInfo.ContextWindow != got {
		t.Fatalf("expected external catalog context in routing and display, got %d and %d", got, personalInfo.ContextWindow)
	}
}

func TestPreviewRoutesAuthorizesAndDoesNotSelectAPIKey(t *testing.T) {
	const encryptionKey = "test-data-encryption-key-32-bytes"
	keys, err := encryptAPIKeys(testKeyring(t, encryptionKey), `{"strategy":"round_robin","keys":[{"key":"sk-one","status":"active"},{"key":"sk-two","status":"active"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	repo := &routeResolutionRepositoryStub{model: domainchannel.PlatformModel{ID: 10, PlatformModelName: "test-model", AccessScope: ModelAccessScopePublic}, routes: []repository.ChannelUpstreamRouteRow{{
		RouteID: 1, UpstreamID: 2, UpstreamModelID: 3, BindingCode: "binding", UpstreamModelName: "model", ModelKindsJSON: `["chat"]`, Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://api.openai.com/v1", APIKeysEnc: keys,
	}}}
	service := newTestService(config.Config{DataEncryptionKey: encryptionKey}, repo, nil, nil, nil)
	input := ResolveRouteInput{PlatformModelName: "test-model", Scope: RouteScopeUser, UserID: 7, TaskType: TaskTypeChat}
	routes, err := service.PreviewRoutes(t.Context(), input)
	if err != nil || len(routes) != 1 || routes[0].APIKey != "" {
		t.Fatalf("preview must not select or expose API keys: %#v, %v", routes, err)
	}
	if index := service.nextLocalAPIKeyIndex(2); index != 0 {
		t.Fatalf("preview advanced key selection: %d", index)
	}
	if repo.breakerLoads != 0 {
		t.Fatal("preview must not load or claim circuit probes")
	}
	repo.model.AccessScope = ModelAccessScopeInternal
	if _, err := service.PreviewRoutes(t.Context(), input); !errors.Is(err, ErrModelAccessDenied) {
		t.Fatalf("internal model should be denied, got %v", err)
	}
}
