package conversation

import (
	"bytes"
	"errors"
	"strings"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/objectstorage"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

func TestResolveNativeInputPolicy(t *testing.T) {
	pdfCatalog := []string{"text", "image", "pdf"}
	for _, test := range []struct {
		name      string
		route     channel.ResolvedRoute
		wantImage bool
		wantPDF   bool
	}{
		{name: "unknown model keeps sending images", route: channel.ResolvedRoute{Protocol: llm.AdapterAnthropicMessages}, wantImage: true},
		{name: "anthropic catalog pdf on any base url", route: channel.ResolvedRoute{Protocol: llm.AdapterAnthropicMessages, BaseURL: "https://relay.example.com", CatalogInputModalities: pdfCatalog}, wantImage: true, wantPDF: true},
		{name: "gemini catalog pdf", route: channel.ResolvedRoute{Protocol: llm.AdapterGoogleGenerateContent, CatalogInputModalities: pdfCatalog}, wantImage: true, wantPDF: true},
		{name: "official openai", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIResponses, BaseURL: "https://api.openai.com/v1", CatalogInputModalities: pdfCatalog}, wantImage: true, wantPDF: true},
		{name: "openai-compatible relay follows catalog", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://relay.example.com/v1", CatalogInputModalities: pdfCatalog}, wantImage: true, wantPDF: true},
		{name: "openrouter responses relay follows catalog", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenRouterResponses, BaseURL: "https://relay.example.com/v1", CatalogInputModalities: pdfCatalog}, wantImage: true, wantPDF: true},
		{name: "openai-compatible relay with explicit declaration", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://relay.example.com/v1", ModelCapabilitiesJSON: `{"inputModalities":["image","pdf"]}`}, wantImage: true, wantPDF: true},
		{name: "official openrouter", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenRouterChat, BaseURL: "https://openrouter.ai/api/v1", CatalogInputModalities: pdfCatalog}, wantImage: true, wantPDF: true},
		{name: "protocol without document blocks", route: channel.ResolvedRoute{Protocol: llm.AdapterXAIResponses, BaseURL: "https://api.x.ai/v1", CatalogInputModalities: pdfCatalog}, wantImage: true},
		{name: "text-only catalog model", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIChatCompletions, CatalogInputModalities: []string{"text"}}},
		{name: "explicit declaration overrides catalog", route: channel.ResolvedRoute{Protocol: llm.AdapterAnthropicMessages, CatalogInputModalities: pdfCatalog, ModelCapabilitiesJSON: `{"inputModalities":["image"]}`}, wantImage: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			route := test.route
			got := resolveNativeInputPolicy(&route)
			if got.ImageUnsupported == test.wantImage || got.PDF != test.wantPDF {
				t.Fatalf("policy = %+v, want image=%v pdf=%v", got, test.wantImage, test.wantPDF)
			}
		})
	}
}

func nativePDF(fileID string, size int64, pages int, current bool) AttachmentInput {
	return AttachmentInput{
		FileID: fileID, FileName: fileID + ".pdf", FileCategory: fileCategoryPDF, MimeType: "application/pdf",
		StoragePath: "files/" + fileID, FileSize: size, PageCount: pages, ExtractedText: "提取文本",
		ContextMode: fileContextModeFull, Current: current, MessageRole: "user",
	}
}

func selectNativeInputs(attachments []AttachmentInput, policy nativeInputPolicy) []AttachmentInput {
	selected, _ := selectNativeInputsWithRejections(attachments, policy)
	return selected
}

func TestSelectNativeDocumentsDoesNotDropOlderFiles(t *testing.T) {
	retrieval := nativePDF("retrieval", 1024, 2, false)
	retrieval.ContextMode = fileContextModeRAG
	assistant := nativePDF("assistant", 1024, 2, false)
	assistant.MessageRole = "assistant"
	scanned := nativePDF("scanned", 1024, 3, false)
	scanned.ContextMode, scanned.ExtractedText = fileContextModeSkipped, ""
	tooLong := nativePDF("too_long_text", 1024, 3, false)
	tooLong.ContextMode = fileContextModeSkipped
	policy := nativeInputPolicy{PDF: true, budgetConfigured: true, Budget: nativeInputBudget{Count: 3}}
	files := []AttachmentInput{retrieval, assistant, scanned, tooLong}
	if selected := selectNativeInputs(files, policy); len(selected) != 3 || selected[0].FileID != retrieval.FileID {
		t.Fatalf("all historical user PDFs should fit and the assistant output should be excluded: %#v", selected)
	}
	files = append(files, nativePDF("current", 1024, 1, true))
	selected, rejected := selectNativeInputsWithRejections(files, policy)
	err := validateRequiredNativeInputs(files, nativeInputs{Policy: policy, Rejected: rejected})
	if detail := llm.InputLimitDetails(err); len(selected) != 0 || detail == nil || detail.Dimension != "nativeCount" || detail.Actual != 4 {
		t.Fatalf("all four user files are required: selected=%#v, err=%v", selected, err)
	}
}

// 端到端：原生 PDF 随所属轮次发送并留文件名说明；不支持原生文档的路由（故障转移）退回文本。
func TestBuildMessageRoutePromptSendsNativePDFPerRoute(t *testing.T) {
	store := objectstorage.NewLocal(t.TempDir())
	if _, err := store.Put(t.Context(), "files/report", bytes.NewReader([]byte("%PDF-1.7 report")), objectstorage.PutOptions{ContentType: "application/pdf"}); err != nil {
		t.Fatalf("put pdf: %v", err)
	}
	service := &Service{storeProvider: &conversationTestStoreProvider{store: store}}
	report := nativePDF("report", int64(len("%PDF-1.7 report")), 2, true)
	report.ContextMode = fileContextModeNativeDocument
	input := messageRoutePromptInput{
		DomainMessages:    []model.Message{{Role: "user", Content: "总结这份报告"}},
		ConversationFiles: []AttachmentInput{report},
	}

	native, err := service.buildMessageRoutePrompt(t.Context(), &channel.ResolvedRoute{
		Protocol: llm.AdapterOpenAIResponses, BaseURL: "https://relay.example.com/v1", CatalogInputModalities: []string{"text", "image", "pdf"},
	}, input)
	if err != nil {
		t.Fatalf("build native prompt: %v", err)
	}
	parts := native.Messages[len(native.Messages)-1].Parts
	if len(parts) != 3 || parts[0].Kind != llm.ContentPartFile || parts[1].Kind != llm.ContentPartDocument || parts[2].Text != "总结这份报告" {
		t.Fatalf("expected file note, native document, then question, got %#v", parts)
	}
	if !strings.Contains(parts[0].Text, `<document source="report.pdf" access="native">`) || strings.Contains(parts[0].Text, "提取文本") {
		t.Fatalf("native files must be named without duplicating the extracted text, got %q", parts[0].Text)
	}
	if string(parts[1].Data) != "%PDF-1.7 report" || parts[1].MimeType != "application/pdf" || parts[1].PageCount != 2 {
		t.Fatalf("unexpected native document part: %#v", parts[1])
	}
	// 没有动态上下文时整条消息都会在下一轮原样重现，缓存断点落在最后一个内容块上，覆盖原生文档。
	if parts[1].CacheControl != nil || parts[2].CacheControl == nil {
		t.Fatalf("expected the cache boundary after the native document, got %#v", parts)
	}

	fallback, err := service.buildMessageRoutePrompt(t.Context(), &channel.ResolvedRoute{
		Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://relay.example.com/v1", CatalogInputModalities: []string{"text", "image", "pdf"},
		ModelCapabilitiesJSON: `{"inputModalities":["text","image"]}`,
	}, input)
	if err != nil {
		t.Fatalf("build fallback prompt: %v", err)
	}
	for _, part := range fallback.Messages[len(fallback.Messages)-1].Parts {
		if part.Kind == llm.ContentPartDocument {
			t.Fatalf("disabling PDF must prevent original delivery, got %#v", part)
		}
	}
	if documents, _ := turnParts(t, fallback.Messages[len(fallback.Messages)-1]); !strings.Contains(documents, "提取文本") {
		t.Fatalf("disabling PDF should fall back to extracted text, got %q", documents)
	}
}

func TestBuildMessageRoutePromptRejectsUserImagesForTextOnlyModels(t *testing.T) {
	service := &Service{}
	image := AttachmentInput{FileID: "photo", FileName: "photo.png", Kind: "image", MimeType: "image/png", StoragePath: "images/photo",
		ContextMode: fileContextModeDirectImage, Current: true, MessageRole: "user"}
	route := &channel.ResolvedRoute{
		Protocol: llm.AdapterOpenAIChatCompletions, CatalogInputModalities: []string{"text"},
	}
	for _, scope := range []string{"current", "history"} {
		image.Current = scope == "current"
		_, err := service.buildMessageRoutePrompt(t.Context(), route, messageRoutePromptInput{
			DomainMessages:    []model.Message{{Role: "user", Content: "图里是什么"}},
			ConversationFiles: []AttachmentInput{image},
		})
		if detail := AttachmentInputErrorDetails(err); !errors.Is(err, ErrFileUnsupportedByModel) ||
			detail == nil || detail.FileName != "photo.png" || detail.Scope != scope {
			t.Fatalf("expected an unsupported %s image error with its name, got %v (%#v)", scope, err, detail)
		}
	}
}

// 文件上下文展示按路由的最终决定分组：原生 PDF 归入 native，模型不支持的图片归入 unsupported 并计入未纳入。
func TestAttachmentRouteTraceShowsNativeAndUnsupportedFiles(t *testing.T) {
	store := objectstorage.NewLocal(t.TempDir())
	if _, err := store.Put(t.Context(), "files/report", bytes.NewReader([]byte("%PDF-1.7")), objectstorage.PutOptions{ContentType: "application/pdf"}); err != nil {
		t.Fatalf("put pdf: %v", err)
	}
	provider := &conversationTestStoreProvider{store: store}
	service := &Service{storeProvider: provider}
	report := nativePDF("report", int64(len("%PDF-1.7")), 1, true)
	missing := nativePDF("missing", 1024, 1, true)
	photo := AttachmentInput{FileID: "photo", FileName: "photo.png", Kind: "image", MimeType: "image/png", ContextMode: fileContextModeDirectImage, Current: true, MessageRole: "user"}
	files := []AttachmentInput{report, missing, photo}
	cache := newNativeInputCache()
	pdfPrompt := []llm.Message{{Parts: []llm.ContentPart{{SourceFileIDs: []string{"report", "missing"}}}}}
	relayPrompt := []llm.Message{{Parts: []llm.ContentPart{{SourceFileIDs: []string{"report", "missing", "photo"}}}}}

	pdfRoute := &channel.ResolvedRoute{Protocol: llm.AdapterAnthropicMessages, CatalogInputModalities: []string{"text", "pdf"}}
	trace := attachmentRouteTrace{fileMode: "auto", items: files}
	trace.resolveFinal(t.Context(), service, pdfRoute, files, cache, pdfPrompt, config.Config{})

	groups := trace.payload.FileGroupRefs
	if len(groups.Native) != 1 || groups.Native[0].FileID != "report" {
		t.Fatalf("expected the readable PDF as native, got %#v", groups)
	}
	if len(groups.Adaptive) != 1 || groups.Adaptive[0].FileID != "missing" {
		t.Fatalf("an unreadable PDF falls back to extracted text, got %#v", groups)
	}
	if len(groups.Unsupported) != 1 || groups.Unsupported[0].FileID != "photo" || len(groups.DirectImages) != 0 {
		t.Fatalf("expected the image as unsupported on a model without image input, got %#v", groups)
	}
	if stage := firstTraceStage(trace.payload); stage == nil || stage.IncludedCount != 2 || stage.SkippedCount != 1 {
		t.Fatalf("unsupported files count as not included, got %#v", stage)
	}

	// 故障转移到另一条路由：重新判断，但已读取（或读取失败）的文件不再访问存储。
	opens := provider.opens
	relay := &channel.ResolvedRoute{Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://relay.example.com/v1", CatalogInputModalities: []string{"text", "image"}}
	trace.resolveFinal(t.Context(), service, relay, files, cache, relayPrompt, config.Config{})
	groups = trace.payload.FileGroupRefs
	if len(groups.Native) != 0 || len(groups.DirectImages) != 1 || len(groups.Adaptive) != 2 {
		t.Fatalf("relay route must show extracted text and direct images, got %#v", groups)
	}
	trace.resolveFinal(t.Context(), service, pdfRoute, files, cache, pdfPrompt, config.Config{})
	if provider.opens != opens {
		t.Fatalf("cached native documents must not be read again, opens %d -> %d", opens, provider.opens)
	}
}

func TestReplaceProcessSectionUpdatesFileContextAfterFailover(t *testing.T) {
	recorder := &messageTraceRecorder{
		cfg:       config.Config{ProcessTraceEnabled: true},
		assistant: &model.Message{ID: 1, ConversationID: 2, UserID: 3, RunID: "run_1"},
	}
	files := []AttachmentInput{nativePDF("report", 1024, 1, true)}
	first := routeAttachmentTraceItems(files, nativeInputs{Policy: nativeInputPolicy{PDF: true}, Parts: map[string]llm.ContentPart{"report": {}}}, false)
	summary, markdown, payload := buildAttachmentProcessTrace("auto", first)
	recorder.appendProcessSection(summary, markdown, payload, messageTraceStatusStreaming)
	recorder.appendProcessSection("检索完成", "**内容检索**：完成。", nil, messageTraceStatusStreaming)

	nextSummary, nextMarkdown, nextPayload := buildAttachmentProcessTrace("auto", routeAttachmentTraceItems(files, nativeInputs{Policy: nativeInputPolicy{}}, false))
	recorder.replaceProcessSection(summary, markdown, nextSummary, nextMarkdown, nextPayload)

	if refs := recorder.process.payload.FileGroupRefs; len(refs.Native) != 0 || len(refs.Adaptive) != 1 {
		t.Fatalf("expected file groups of the failover route, got %#v", refs)
	}
	if strings.Count(recorder.process.contentMarkdown, "**文件上下文**") != 1 || !strings.Contains(recorder.process.contentMarkdown, "**内容检索**") {
		t.Fatalf("expected the file context section replaced in place, got %q", recorder.process.contentMarkdown)
	}
	if recorder.process.summary != "检索完成" {
		t.Fatalf("a later stage title must be kept, got %q", recorder.process.summary)
	}
	fileStages := 0
	for _, stage := range recorder.process.payload.Stages {
		if stage.Kind == processTraceKindFileContext {
			fileStages++
		}
	}
	if fileStages != 1 {
		t.Fatalf("expected a single file context stage, got %#v", recorder.process.payload.Stages)
	}
}

func nativeMedia(fileID string, mime string, size int64) AttachmentInput {
	category := fileCategoryAudio
	if strings.HasPrefix(mime, "video/") {
		category = fileCategoryVideo
	}
	return AttachmentInput{
		FileID: fileID, FileName: fileID, FileCategory: category, MimeType: mime, DetectedMIME: mime,
		StoragePath: "files/" + fileID, FileSize: size, ContextMode: fileContextModeSkipped, Current: true, MessageRole: "user",
	}
}

// 音视频按协议与格式判断：Gemini 内联音视频；OpenAI Chat 只收 wav / mp3 且不收视频；OpenRouter 收视频；
// 官方地址和兼容地址使用相同的模态与格式规则。
func TestResolveNativeInputPolicyForAudioAndVideo(t *testing.T) {
	all := []string{"text", "image", "pdf", "audio", "video"}
	mp3 := nativeMedia("voice.mp3", "audio/mpeg", 1024)
	m4a := nativeMedia("voice.m4a", "audio/mp4", 1024)
	mov := nativeMedia("clip.mov", "video/quicktime", 1024)
	for _, test := range []struct {
		name  string
		route channel.ResolvedRoute
		want  map[string]bool
	}{
		{name: "gemini", route: channel.ResolvedRoute{Protocol: llm.AdapterGoogleGenerateContent, BaseURL: "https://relay.example.com", CatalogInputModalities: all},
			want: map[string]bool{"voice.mp3": true, "voice.m4a": false, "clip.mov": true}},
		{name: "official openai chat", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://api.openai.com/v1", CatalogInputModalities: all},
			want: map[string]bool{"voice.mp3": true, "voice.m4a": false, "clip.mov": false}},
		{name: "official openai responses", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIResponses, BaseURL: "https://api.openai.com/v1", CatalogInputModalities: all},
			want: map[string]bool{"voice.mp3": true, "voice.m4a": true, "clip.mov": false}},
		{name: "responses relay follows catalog", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIResponses, BaseURL: "https://relay.example.com/v1", CatalogInputModalities: all},
			want: map[string]bool{"voice.mp3": true, "voice.m4a": true, "clip.mov": false}},
		{name: "responses admin disables audio", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIResponses, BaseURL: "https://api.openai.com/v1", CatalogInputModalities: all, ModelCapabilitiesJSON: `{"inputModalities":["text"]}`},
			want: map[string]bool{"voice.mp3": false, "voice.m4a": false, "clip.mov": false}},
		{name: "official openrouter chat", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenRouterChat, BaseURL: "https://openrouter.ai/api/v1", CatalogInputModalities: all},
			want: map[string]bool{"voice.mp3": true, "voice.m4a": true, "clip.mov": true}},
		{name: "openrouter relay follows catalog", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenRouterChat, BaseURL: "https://relay.example.com/v1", CatalogInputModalities: all},
			want: map[string]bool{"voice.mp3": true, "voice.m4a": true, "clip.mov": true}},
		{name: "chat relay follows catalog", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://relay.example.com/v1", CatalogInputModalities: all},
			want: map[string]bool{"voice.mp3": true, "voice.m4a": false, "clip.mov": false}},
		{name: "relay with declaration", route: channel.ResolvedRoute{Protocol: llm.AdapterOpenAIChatCompletions, BaseURL: "https://relay.example.com/v1", ModelCapabilitiesJSON: `{"inputModalities":["audio"]}`},
			want: map[string]bool{"voice.mp3": true, "voice.m4a": false, "clip.mov": false}},
		{name: "model without audio", route: channel.ResolvedRoute{Protocol: llm.AdapterGoogleGenerateContent, CatalogInputModalities: []string{"text", "video"}},
			want: map[string]bool{"voice.mp3": false, "voice.m4a": false, "clip.mov": true}},
	} {
		t.Run(test.name, func(t *testing.T) {
			route := test.route
			policy := resolveNativeInputPolicy(&route)
			for _, att := range []AttachmentInput{mp3, m4a, mov} {
				if got := policy.accepts(att); got != test.want[att.FileID] {
					t.Fatalf("%s accepted = %v, want %v", att.FileID, got, test.want[att.FileID])
				}
			}
		})
	}
}

func TestResponsesInlineAudioLimitRespectsRoute(t *testing.T) {
	route := channel.ResolvedRoute{Protocol: llm.AdapterOpenAIResponses, BaseURL: "https://api.openai.com/v1",
		ModelCapabilitiesJSON: `{"inputModalities":["audio"]}`}
	voice := nativeMedia("voice.mp3", "audio/mpeg", 39_321_582)
	official := resolveNativeInputPolicy(&route)
	if len(selectNativeInputs([]AttachmentInput{voice}, official)) != 1 {
		t.Fatal("last complete Base64 quartet should fit the 50 MiB URL")
	}
	voice.FileSize++
	files := []AttachmentInput{voice}
	reasons, issues := previewRouteAttachmentMetadata(files, official, false, false)
	_, rejected := selectNativeInputsWithRejections(files, official)
	if reasons[voice.FileID] != "budget_exceeded" || len(issues) != 1 || issues[0].Dimension != "attachmentSingleBytes" ||
		!errors.Is(rejected[voice.FileID], llm.ErrInputTooLarge) {
		t.Fatalf("preview and send must reject an oversized URL: %v %v %v", reasons, issues, rejected)
	}
	route.BaseURL = "https://relay.example.com/v1"
	if len(selectNativeInputs(files, resolveNativeInputPolicy(&route))) != 1 {
		t.Fatal("compatible endpoints use their own budgets")
	}
}

// 音视频与 PDF 共用总预算；助手生成的视频不回传。
func TestSelectNativeInputsSharesBudgetWithMedia(t *testing.T) {
	policy := nativeInputPolicy{PDF: true, AudioMIMEs: geminiNativeAudioMIMEs, VideoMIMEs: geminiNativeVideoMIMEs}
	generated := nativeMedia("generated.mp4", "video/mp4", 1024)
	generated.Current, generated.MessageRole = false, "assistant"
	attachments := []AttachmentInput{
		nativeMedia("old.mp4", "video/mp4", 6*1024*1024),
		generated,
		nativePDF("report", 4*1024*1024, 10, false),
		nativeMedia("voice.mp3", "audio/mpeg", 5*1024*1024),
	}
	selected, rejected := selectNativeInputsWithRejections(attachments, policy)
	err := validateRequiredNativeInputs(attachments, nativeInputs{Policy: policy, Rejected: rejected})
	if detail := llm.InputLimitDetails(err); len(selected) != 0 || detail == nil || detail.Dimension != "nativeBytes" || detail.Actual != 15*1024*1024 {
		t.Fatalf("all user media must be budgeted together; assistant output is excluded: selected=%#v, err=%v", selected, err)
	}
}

// Gemini 原生发送音频；本轮或历史音频不支持时拒绝发送。
func TestBuildMessageRoutePromptSendsNativeAudioPerRoute(t *testing.T) {
	store := objectstorage.NewLocal(t.TempDir())
	if _, err := store.Put(t.Context(), "files/voice.mp3", bytes.NewReader([]byte("ID3 audio")), objectstorage.PutOptions{ContentType: "audio/mpeg"}); err != nil {
		t.Fatalf("put audio: %v", err)
	}
	service := &Service{storeProvider: &conversationTestStoreProvider{store: store}}
	voice := nativeMedia("voice.mp3", "audio/mpeg", int64(len("ID3 audio")))
	input := messageRoutePromptInput{
		DomainMessages:    []model.Message{{Role: "user", Content: "转写这段录音"}},
		ConversationFiles: []AttachmentInput{voice},
	}

	native, err := service.buildMessageRoutePrompt(t.Context(), &channel.ResolvedRoute{
		Protocol: llm.AdapterGoogleGenerateContent, CatalogInputModalities: []string{"text", "audio"},
	}, input)
	if err != nil {
		t.Fatalf("build native prompt: %v", err)
	}
	parts := native.Messages[len(native.Messages)-1].Parts
	if len(parts) != 3 || parts[1].Kind != llm.ContentPartAudio || parts[1].MimeType != "audio/mp3" || string(parts[1].Data) != "ID3 audio" {
		t.Fatalf("expected file note, native audio, then question, got %#v", parts)
	}
	if !strings.Contains(parts[0].Text, `<document source="voice.mp3" access="native">`) {
		t.Fatalf("expected a native note, got %q", parts[0].Text)
	}

	unsupported := &channel.ResolvedRoute{
		Protocol: llm.AdapterAnthropicMessages, CatalogInputModalities: []string{"text", "audio"},
	}
	if _, err := service.buildMessageRoutePrompt(t.Context(), unsupported, input); !errors.Is(err, ErrFileUnsupportedByModel) {
		t.Fatalf("current unreadable audio must stop generation, got %v", err)
	}
	input.ConversationFiles[0].Current = false
	input.DomainMessages[0].Attachments = `[{"file_id":"voice.mp3"}]`
	_, err = service.buildMessageRoutePrompt(t.Context(), unsupported, input)
	if detail := AttachmentInputErrorDetails(err); !errors.Is(err, ErrFileUnsupportedByModel) || detail == nil || detail.Scope != "history" {
		t.Fatalf("historical unreadable audio must stop generation, got %v (%#v)", err, detail)
	}
}
