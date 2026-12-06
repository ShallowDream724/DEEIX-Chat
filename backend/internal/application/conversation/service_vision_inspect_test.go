package conversation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	appbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	domainbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	billingrepo "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/postgres/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestVisionQuestionBankIsIndependentOfCameraAnalysis(t *testing.T) {
	if visionCapabilities(config.Config{}).QuestionBankEnabled {
		t.Fatal("question bank should default to disabled")
	}

	cfg := config.Config{VisionQuestionBankEnabled: true}
	service := &Service{cfg: config.NewRuntime(cfg)}
	caps := service.VisionCapabilities()
	if !caps.QuestionBankEnabled || caps.Enabled || caps.QuestionsEnabled || caps.SuggestionsEnabled {
		t.Fatalf("unexpected capabilities with only the question bank enabled: %+v", caps)
	}
	for _, mode := range []string{"questions", "suggestions"} {
		if _, err := service.InspectVision(t.Context(), 1, "test", mode, "", nil); !errors.Is(err, ErrVisionDisabled) {
			t.Errorf("inspection mode %s returned %v, want %v", mode, err, ErrVisionDisabled)
		}
	}

	cfg = config.Config{VisionInspectEnabled: true, VisionSuggestionsEnabled: true, VisionQuestionsEnabled: true, VisionInspectModel: "test-model"}
	caps = visionCapabilities(cfg)
	if caps.QuestionBankEnabled || !caps.Enabled || !caps.QuestionsEnabled || !caps.SuggestionsEnabled {
		t.Fatalf("unexpected capabilities with only camera analysis enabled: %+v", caps)
	}
}

func TestVisionSuggestionsFiltersAndCapsBilingualJSON(t *testing.T) {
	for _, raw := range []string{`{"suggestions":[`, `{"suggestions":null}`, `Here: {"suggestions":[]}`} {
		if _, err := parseVisionSuggestions(raw, "en-US"); !errors.Is(err, ErrVisionInvalidResult) {
			t.Errorf("parse %q = %v", raw, err)
		}
	}
	result, err := parseVisionSuggestions(`{"suggestions":[null,
		{"label":"解释表格","prompt":"请根据图中的表格解释这组数据的变化。"},
		{"label":"解释　表格","prompt":"请说明图中表格列出的数据有什么变化。"},
		{"label":"读图例","prompt":"请根据图中的表格解释这组数据的变化！"},
		{"label":"短标题1","prompt":"请读出左下角图例写了什么。"},
		{"label":"解释标注","prompt":"请读出左下角图例写了什么。","reply":"invalid"},
		{"label":"问一个超过十字的长标题","prompt":"请解释左下角图例的内容。"},
		{"label":"查看图例","prompt":"请说明\n图例是什么。"},
		{"label":"Read caption","prompt":"Read the image caption in English."},
		{"label":"翻译图例","prompt":"请把图例中的英文翻译成简体中文。"}]}`, "zh-CN")
	if err != nil || len(result.Suggestions) != 2 || result.Suggestions[0].Label != "解释表格" || result.Suggestions[1].Label != "翻译图例" {
		t.Fatalf("Chinese suggestions = %+v, %v", result, err)
	}
	var suggestions []map[string]string
	for _, item := range []string{"rice", "pork", "fish", "tofu", "salad", "fruit", "soup"} {
		suggestions = append(suggestions, map[string]string{"label": "Read " + item + " dishes", "prompt": "List the " + item + " dishes on this menu."})
	}
	raw, err := json.Marshal(map[string]any{"suggestions": suggestions})
	if err != nil {
		t.Fatal(err)
	}
	result, err = parseVisionSuggestions(string(raw), "en-US")
	if err != nil || len(result.Suggestions) != 6 || result.Suggestions[5].Label != "Read fruit dishes" {
		t.Fatalf("English suggestions = %+v, %v", result, err)
	}
}

type visionSuggestionGateway struct {
	temporaryLLMGatewayStub
	generate func(llm.GenerateInput) (*llm.GenerateOutput, error)
}

func (g *visionSuggestionGateway) Generate(_ context.Context, _ llm.RouteConfig, input llm.GenerateInput) (*llm.GenerateOutput, error) {
	return g.generate(input)
}

func TestVisionSuggestionsUsesOneBilingualImageRequestAndOneLedger(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:camera_vision_billing?mode=memory&cache=shared"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&models.SystemSetting{}, &models.Subscription{}, &models.BillingPlan{}, &models.BillingAccount{},
		&models.BalanceTransaction{}, &models.UsageReservation{}, &models.UsageLedger{}, &models.ModelPricing{}); err != nil {
		t.Fatal(err)
	}
	for _, value := range []any{
		&models.SystemSetting{Namespace: "billing", Key: "mode", Value: "self"},
		&models.ModelPricing{PlatformModelName: "camera", Currency: "USD", PricingMode: "token", InputNanousdPerMTokens: 1_000_000_000, OutputNanousdPerMTokens: 2_000_000_000},
	} {
		if err := db.Create(value).Error; err != nil {
			t.Fatal(err)
		}
	}
	gateway := &visionSuggestionGateway{generate: func(input llm.GenerateInput) (*llm.GenerateOutput, error) {
		return nil, fmt.Errorf("unexpected call")
	}}
	service := &Service{
		cfg:        config.NewRuntime(config.Config{VisionInspectEnabled: true, VisionSuggestionsEnabled: true, VisionInspectModel: "camera"}),
		billingSvc: appbilling.NewService(billingrepo.NewRepo(db)), llmClient: gateway,
		routeResolver: &textTaskRouteResolverStub{routes: map[string]*channel.ResolvedRoute{"camera": {
			PlatformModelName: "camera", UpstreamModel: "gpt-4o-mini", Protocol: llm.AdapterOpenAIChatCompletions,
			ModelCapabilitiesJSON: `{"inputModalities":["text","image"]}`,
		}}},
	}
	photo := []VisionPage{{ID: "photo", Data: []byte("photo"), MIME: "image/png"}}
	for _, language := range []string{"en-US", "zh-CN"} {
		calls := 0
		gateway.generate = func(input llm.GenerateInput) (*llm.GenerateOutput, error) {
			calls++
			_, system, user := visionSuggestionLanguage(language)
			if !input.DisableTools || !input.Ephemeral || input.Options["max_completion_tokens"] != 512 || len(input.Messages) != 2 ||
				input.Messages[0].Role != "system" || input.Messages[0].Content != system || input.Messages[1].Role != "user" ||
				len(input.Messages[1].Parts) != 2 || input.Messages[1].Parts[0].Text != user || input.Messages[1].Parts[1].Kind != "image" {
				t.Fatalf("unexpected image request: %+v", input)
			}
			return &llm.GenerateOutput{Text: `{"suggestions":[]}`, Usage: llm.Usage{InputTokens: 120, OutputTokens: 8}}, nil
		}
		for range 2 {
			if _, err := service.InspectVisionWithKey(t.Context(), 12, "request", "suggestions", language, photo, "photo-"+language); err != nil {
				t.Fatalf("suggestions = %v", err)
			}
		}
		if calls != 1 {
			t.Fatalf("%s upstream calls = %d", language, calls)
		}
	}
	if _, err := service.InspectVisionWithKey(t.Context(), 12, "request", "suggestions", "zh-CN", photo, "photo-en-US"); !errors.Is(err, ErrVisionInvalidInput) {
		t.Fatalf("old idempotency key can unexpectedly be reused in a different language: %v", err)
	}
	var rows []models.UsageLedger
	if err := db.Where("user_id = ?", 12).Find(&rows).Error; err != nil || len(rows) != 2 {
		t.Fatalf("usage ledger = %+v, %v", rows, err)
	}
	for _, row := range rows {
		if row.Source != domainbilling.UsageSourceVision || row.Operation != "suggestions" || row.InputTokens != 120 || row.OutputTokens != 8 ||
			!strings.HasPrefix(row.RefNo, "basic_vision_suggestions_") {
			t.Fatalf("unexpected settled row: %+v", row)
		}
	}
}
