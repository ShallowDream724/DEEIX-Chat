package conversation

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	appbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	dbilling "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/billing"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	infllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	billingrepo "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/postgres/billing"
	conversationrepo "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/postgres/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/security"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type cameraQuickTestRoute struct {
	routeResolver
	value *channel.ResolvedRoute
}

func (r cameraQuickTestRoute) PreviewRoutes(context.Context, channel.ResolveRouteInput) ([]*channel.ResolvedRoute, error) {
	return []*channel.ResolvedRoute{r.value}, nil
}

func (r cameraQuickTestRoute) ResolveRoute(context.Context, channel.ResolveRouteInput) (*channel.ResolvedRoute, error) {
	return r.value, nil
}

func (cameraQuickTestRoute) MarkRouteFailure(context.Context, *channel.ResolvedRoute, error) {}
func (cameraQuickTestRoute) MarkRouteSuccess(context.Context, *channel.ResolvedRoute)        {}

func TestCameraQuickAnalysisPersistsOnlyPublicMarkdownAndChargesObservedSearchOnce(t *testing.T) {
	var calls atomic.Int64
	complete := make(chan struct{})
	var once sync.Once
	finish := func() { once.Do(func() { close(complete) }) }
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var request struct {
			Store        *bool             `json:"store"`
			Stream       bool              `json:"stream"`
			MaxToolCalls int               `json:"max_tool_calls"`
			Tools        []map[string]any  `json:"tools"`
			Input        []json.RawMessage `json:"input"`
		}
		if json.NewDecoder(r.Body).Decode(&request) != nil || request.Store == nil || *request.Store || !request.Stream || request.MaxToolCalls != 1 ||
			len(request.Tools) != 1 || request.Tools[0]["type"] != "web_search" || len(request.Input) == 0 {
			t.Errorf("unexpected vendor request: %+v", request)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, event := range []string{
			`{"type":"response.created","response":{"id":"local-response"}}`,
			`{"type":"response.output_item.added","output_index":0,"item":{"id":"private","type":"message","phase":"commentary"}}`,
			`{"type":"response.output_text.delta","item_id":"private","output_index":0,"delta":"OK\nShould not be published."}`,
			`{"type":"response.web_search_call.in_progress","item_id":"search-1","output_index":1}`,
			`{"type":"response.web_search_call.completed","item_id":"search-1","output_index":1}`,
			`{"type":"response.output_item.added","output_index":2,"item":{"id":"answer","type":"message","phase":"final_answer"}}`,
			`{"type":"response.output_text.delta","item_id":"answer","output_index":2,"delta":"O"}`,
			`{"type":"response.output_text.delta","item_id":"answer","output_index":2,"delta":"K\r\n**4**"}`,
		} {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", event)
		}
		w.(http.Flusher).Flush()
		select {
		case <-complete:
		case <-r.Context().Done():
			return
		}
		_, _ = fmt.Fprint(w, "data: "+`{"type":"response.completed","response":{"id":"local-response","status":"completed","output":[{"type":"web_search_call","id":"search-1","status":"completed"},{"type":"message","id":"answer","phase":"final_answer","content":[{"type":"output_text","text":"OK\r\n**4**"}]}],"usage":{"input_tokens":120,"output_tokens":8}}}`+"\n\n")
	}))
	t.Cleanup(server.Close)
	t.Cleanup(finish)
	db, err := gorm.Open(sqlite.Open("file:camera_quick_billing?mode=memory&cache=shared"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&models.CameraQuickAnalysis{}, &models.UserSetting{}, &models.SystemSetting{}, &models.Subscription{}, &models.BillingPlan{},
		&models.BillingAccount{}, &models.BalanceTransaction{}, &models.UsageReservation{}, &models.UsageLedger{}, &models.ModelPricing{}); err != nil {
		t.Fatal(err)
	}
	const accountBalance = 100_000_000
	for _, value := range []any{
		&models.SystemSetting{Namespace: "billing", Key: "mode", Value: "self"},
		&models.BillingAccount{UserID: 12, BalanceNanousd: accountBalance},
		&models.ModelPricing{PlatformModelName: "camera", Currency: "USD", PricingMode: "token", InputNanousdPerMTokens: 1_000_000_000, OutputNanousdPerMTokens: 2_000_000_000},
	} {
		if err := db.Create(value).Error; err != nil {
			t.Fatal(err)
		}
	}
	client := infllm.NewClient(security.OutboundPolicy{})
	t.Cleanup(client.CloseIdleConnections)
	book := billingrepo.NewRepo(db)
	service := &Service{
		repo: conversationrepo.NewRepo(db), billingSvc: appbilling.NewService(book), llmClient: client,
		cfg: config.NewRuntime(config.Config{CameraQuickAnalysisEnabled: true, VisionInspectModel: "camera"}),
		routeResolver: cameraQuickTestRoute{value: &channel.ResolvedRoute{
			PlatformModelName: "camera", UpstreamModel: "gpt-5-mini", Protocol: llm.AdapterOpenAIResponses, BaseURL: server.URL, BindingCode: "camera-private",
			ModelCapabilitiesJSON: `{"inputModalities":["text","image"],"nativeToolKeys":["openai.web_search"]}`,
		}},
	}
	var photo bytes.Buffer
	if err := png.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 20, 20))); err != nil {
		t.Fatal(err)
	}
	input := CameraQuickAnalysisInput{BindingKey: "camera_1", Question: "<p>2+2?</p>", Answer: "<p>4</p>", Locale: "en", Analysis: "<p>略</p>", Photos: []VisionPage{{MIME: "image/png", Data: photo.Bytes()}}}
	task, err := service.StartCameraQuickAnalysis(t.Context(), 12, "local-run", input)
	if err != nil || !task.Active() {
		t.Fatalf("start = %+v, %v", task, err)
	}
	running := waitCameraQuickTask(t, service, 12, task.TaskID, func(row model.CameraQuickAnalysis) bool { return row.Markdown != "" || !row.Active() })
	if running.Status != "running" || running.Markdown != "**4**" || running.Verdict != "OK" {
		t.Fatalf("unsafe or missing streaming snapshot: %+v", running)
	}
	for i := 0; i < 3; i++ {
		duplicate, err := service.StartCameraQuickAnalysis(t.Context(), 12, "duplicate", input)
		if err != nil || duplicate.TaskID != task.TaskID {
			t.Fatalf("duplicate = %+v, %v", duplicate, err)
		}
	}
	if _, err := service.GetCameraQuickAnalysis(t.Context(), 13, task.TaskID); !errors.Is(err, ErrCameraQuickNotFound) {
		t.Fatalf("cross-account lookup returned %v", err)
	}
	if err := db.Model(&models.ModelPricing{}).Where("platform_model_name = ?", "camera").
		Update("input_nanousd_per_m_tokens", 8_000_000_000).Error; err != nil {
		t.Fatal(err)
	}
	finish()
	completed := waitCameraQuickTask(t, service, 12, task.TaskID, func(row model.CameraQuickAnalysis) bool { return !row.Active() })
	if completed.Status != "completed" || completed.Reason != "" || completed.Markdown != "**4**" {
		t.Fatalf("final snapshot: %+v", completed)
	}
	reconnected, err := service.FindCameraQuickAnalysis(t.Context(), 12, input.BindingKey, "")
	if err != nil || reconnected.TaskID != task.TaskID || reconnected.Markdown != completed.Markdown || calls.Load() != 1 {
		t.Fatalf("reconnect did not reuse the same task: %+v, err=%v calls=%d", reconnected, err, calls.Load())
	}
	rows, count, err := book.ListUsageByUser(t.Context(), 12, repository.UsageListFilter{Source: dbilling.UsageSourceCameraSearch}, 0, 10)
	if err != nil || count != 1 || len(rows) != 1 || rows[0].FundingSource != dbilling.UsageFundingBalanceOnly ||
		rows[0].InputTokens != 120 || rows[0].OutputTokens != 8 || rows[0].BilledNanousd <= 136_000 ||
		rows[0].BalanceAfterNanousd == nil || *rows[0].BalanceAfterNanousd != accountBalance-rows[0].BilledNanousd ||
		!strings.Contains(rows[0].PricingSnapshotJSON, `"openai.web_search":1`) {
		t.Fatalf("unexpected ledger: %+v, count=%d err=%v", rows, count, err)
	}
	var pricing struct {
		NativeToolBilledNanousd int64 `json:"native_tool_billed_nanousd"`
	}
	if err := json.Unmarshal([]byte(rows[0].PricingSnapshotJSON), &pricing); err != nil ||
		pricing.NativeToolBilledNanousd <= 0 || rows[0].BilledNanousd != pricing.NativeToolBilledNanousd+136_000 {
		t.Fatalf("settlement replaced the price authorized at dispatch: %+v, %v", rows[0], err)
	}
	total, err := book.SumBillableNanousd(t.Context(), 12, time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
	if err != nil || total != 0 {
		t.Fatalf("direct funding leaked into period usage: %d, %v", total, err)
	}
	input.BindingKey, input.Analysis = "camera_2", "先计算两个加数，然后得到 4。"
	skipped, err := service.StartCameraQuickAnalysis(t.Context(), 12, "skip", input)
	if err != nil || skipped.Status != "declined" || skipped.Reason != "ineligible" || calls.Load() != 1 {
		t.Fatalf("existing explanation generated upstream work: %+v, %v", skipped, err)
	}
	input.BindingKey, input.Analysis = "camera_3", ""
	poor, err := service.StartCameraQuickAnalysis(t.Context(), 13, "insufficient-balance", input)
	if err != nil {
		t.Fatal(err)
	}
	poor = waitCameraQuickTask(t, service, 13, poor.TaskID, func(row model.CameraQuickAnalysis) bool { return !row.Active() })
	if poor.Reason != "insufficient_balance" || !poor.Retryable || calls.Load() != 1 {
		t.Fatalf("insufficient balance was not blocked before dispatch: %+v", poor)
	}

	if err := db.Model(&models.ModelPricing{}).Where("platform_model_name = ?", "camera").
		Update("input_nanousd_per_m_tokens", 1_000_000_000).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TRIGGER block_camera_charge BEFORE INSERT ON billing_usage_ledgers BEGIN SELECT RAISE(ABORT, 'test ledger unavailable'); END").Error; err != nil {
		t.Fatal(err)
	}
	input.BindingKey = "camera_4"
	recovery, err := service.StartCameraQuickAnalysis(t.Context(), 12, "needs-reconciliation", input)
	if err != nil {
		t.Fatal(err)
	}
	recovery = waitCameraQuickTask(t, service, 12, recovery.TaskID, func(row model.CameraQuickAnalysis) bool { return !row.Active() })
	if recovery.Reason != "reconciliation_pending" || recovery.Markdown != "**4**" || recovery.ObservedUsageJSON == "" || recovery.Retryable {
		t.Fatalf("known usage lost after settlement failure: %+v", recovery)
	}
	if err := db.Exec("DROP TRIGGER block_camera_charge").Error; err != nil {
		t.Fatal(err)
	}
	taskRepo := service.repo.(cameraQuickAnalysisRepository)
	// Upgrade a pending checkpoint created by the previous writer, which
	// serialized the complete application pricing input.
	var staged appbilling.UsagePricingInput
	if err := json.Unmarshal([]byte(recovery.ObservedUsageJSON), &staged); err != nil {
		t.Fatal(err)
	}
	legacy, err := json.Marshal(staged)
	if err != nil {
		t.Fatal(err)
	}
	if err := taskRepo.StageCameraQuickUsage(t.Context(), recovery, string(legacy)); err != nil {
		t.Fatal(err)
	}
	if err := service.reconcileCameraQuickUsage(t.Context(), taskRepo); err != nil {
		t.Fatal(err)
	}
	// Simulate the old durable record surviving the charging transaction across
	// a process crash. Looking up the existing RefNo must preserve the balance.
	if err := service.recordCameraQuickObservedUsage(t.Context(), taskRepo, recovery, staged); err != nil {
		t.Fatal(err)
	}
	recovered, err := service.GetCameraQuickAnalysis(t.Context(), 12, recovery.TaskID)
	if err != nil || recovered.Reason != "" || recovered.ObservedUsageJSON != "" || calls.Load() != 2 {
		t.Fatalf("reconciliation did not close without resending: %+v, err=%v calls=%d", recovered, err, calls.Load())
	}
	var account models.BillingAccount
	if err := db.Where("user_id = ?", 12).First(&account).Error; err != nil || account.BalanceNanousd != accountBalance-2*rows[0].BilledNanousd {
		t.Fatalf("reconciliation did not settle once: %+v, %v", account, err)
	}
}

func TestCameraQuickEligibilityAndNonAnswerTerminal(t *testing.T) {
	for _, tc := range []struct {
		answer, analysis string
		eligible         bool
	}{
		{"答案：B", "解析：故选B。", true},
		{"4", "略", true},
		{"<img src='/answer.png'>", "", false},
		{"4", "<img src='/analysis.png'>", false},
		{"4", "从条件推出4", false},
	} {
		in := CameraQuickAnalysisInput{Question: "question", Answer: tc.answer, Analysis: tc.analysis}
		if got := cameraQuickCandidateEligible(in); got != tc.eligible {
			t.Errorf("candidate eligibility answer=%q analysis=%q got=%v", tc.answer, tc.analysis, got)
		}
	}
	for _, tc := range []struct {
		raw      string
		complete bool
		want     bool
	}{
		{"MISMATCH", false, false},
		{"MISMATCH", true, true},
		{"MISMATCH\ncommentary", true, false},
		{"UNKNOWN\ntext", true, false},
		{"OK\r\n", true, false},
		{"OK\r\n正文", false, true},
	} {
		if _, _, got := parseCameraQuickOutput(tc.raw, tc.complete); tc.want != got {
			t.Errorf("parse %q complete=%v got=%v", tc.raw, tc.complete, got)
		}
	}
}

func TestCameraQuickBindingDigestMatchesSavedTasks(t *testing.T) {
	input := CameraQuickAnalysisInput{
		BindingKey: "existing", OperationID: "retry", Locale: "zh-CN", Question: "<p>2+2?</p>", Answer: "4",
		Photos: []VisionPage{{Data: []byte("existing crop")}}, PhotoRoles: []string{"target"},
	}
	legacy := []byte(`{"bindingKey":"existing","locale":"zh-CN","question":"\u003cp\u003e2+2?\u003c/p\u003e","answer":"4","analysis":"","questionText":"","answerText":"","photoRoles":["target"]}`)
	photoHash := sha256.Sum256(input.Photos[0].Data)
	want := sha256.Sum256(append(legacy, photoHash[:]...))
	if got := cameraQuickInputDigest(input); got != fmt.Sprintf("%x", want) {
		t.Fatalf("existing binding would miss its task: got %s, want %x", got, want)
	}
}

func waitCameraQuickTask(t *testing.T, service *Service, userID uint, taskID string, ready func(model.CameraQuickAnalysis) bool) model.CameraQuickAnalysis {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		row, err := service.GetCameraQuickAnalysis(t.Context(), userID, taskID)
		if err != nil {
			t.Fatal(err)
		}
		if ready(row) {
			return row
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("camera task did not produce the expected snapshot")
	return model.CameraQuickAnalysis{}
}
