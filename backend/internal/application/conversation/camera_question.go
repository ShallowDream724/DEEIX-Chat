package conversation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/billing"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	domainchannel "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"

	"github.com/google/uuid"
)

type cameraChatRepository interface {
	FindCameraConversation(context.Context, uint, string) (*model.Conversation, error)
	OpenCameraConversation(context.Context, *model.Conversation) (*model.Conversation, error)
	SetCameraMode(context.Context, uint, uint, string, string, string, string) error
	LatestCameraMode(context.Context, uint) (string, error)
}

type CameraQuestionMode struct {
	ID      string
	Model   string
	Quote   string
	Pricing *billing.PublicModelPricing
}
type CameraQuestionChat struct {
	ConversationID    string
	InitialRunID      string
	Mode              string
	Model             string
	Modes             []CameraQuestionMode
	RequiresSelection bool
}

func cameraQuestionKey(user uint, page, question, crop string) string {
	raw, _ := json.Marshal([]any{user, page, question, crop})
	digest := sha256.Sum256(raw)
	return hex.EncodeToString(digest[:])
}

func cameraModeConfig(cfg config.Config, mode string) (string, config.CameraModeOptions, error) {
	var name, raw string
	switch mode {
	case "standard":
		name, raw = cfg.CameraExplanationStandardModel, cfg.CameraExplanationStandardOptions
	case "advanced":
		name, raw = cfg.CameraExplanationAdvancedModel, cfg.CameraExplanationAdvancedOptions
	default:
		return "", config.CameraModeOptions{}, ErrCameraModeUnavailable
	}
	options, err := config.ParseCameraModeOptions(raw)
	if strings.TrimSpace(name) == "" || err != nil {
		return "", options, ErrCameraModeUnavailable
	}
	return strings.TrimSpace(name), options, nil
}

// Validate the proposed mode against the public chat catalog, then preview real bindings without dispatching a model call.
func (s *Service) ValidateCameraExplanationMode(ctx context.Context, mode, name, rawOptions string) error {
	cfg := s.cfg.Snapshot()
	switch mode {
	case "standard":
		cfg.CameraExplanationStandardModel, cfg.CameraExplanationStandardOptions = name, rawOptions
	case "advanced":
		cfg.CameraExplanationAdvancedModel, cfg.CameraExplanationAdvancedOptions = name, rawOptions
	default:
		return ErrCameraModeUnavailable
	}
	catalog, ok := s.routeResolver.(activeModelCatalogResolver)
	if !ok {
		return ErrCameraModeUnavailable
	}
	models, err := catalog.ListActiveModels(ctx, 0)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(models, func(m channel.ModelView) bool {
		return m.PlatformModelName == name && channel.ModelSupportsTask(m.KindsJSON, channel.TaskTypeChat)
	}) {
		return ErrCameraModeUnavailable
	}
	_, err = s.cameraRouteCandidates(ctx, cfg, channel.ResolveRouteInput{PlatformModelName: name, TaskType: channel.TaskTypeChat, Scope: channel.RouteScopeUser}, SendMessageInput{CameraMode: mode})
	return err
}

func (s *Service) OpenCameraQuestion(ctx context.Context, user uint, page, question, crop, title, locale string) (*CameraQuestionChat, error) {
	if user == 0 || strings.TrimSpace(page) == "" || strings.TrimSpace(question) == "" || strings.TrimSpace(crop) == "" {
		return nil, ErrVisionInvalidInput
	}
	repo, ok := s.repo.(cameraChatRepository)
	if !ok {
		return nil, ErrModelRouteNotConfigured
	}
	cfg := s.cfg.Snapshot()
	key := cameraQuestionKey(user, page, question, crop)
	existing, err := repo.FindCameraConversation(ctx, user, key)
	if err != nil && !errors.Is(err, repository.ErrNotFound) {
		return nil, err
	}
	return s.cameraQuestionChat(ctx, user, existing, key, title, locale, repo, cfg)
}

func (s *Service) CameraQuestionByConversation(ctx context.Context, user uint, id string) (*CameraQuestionChat, error) {
	item, err := s.GetConversationByPublicID(ctx, user, id)
	if err != nil {
		return nil, err
	}
	if item.CameraQuestionKey == "" {
		return nil, ErrConversationNotFound
	}
	repo, ok := s.repo.(cameraChatRepository)
	if !ok {
		return nil, ErrModelRouteNotConfigured
	}
	return s.cameraQuestionChat(ctx, user, item, item.CameraQuestionKey, item.Title, item.CameraLocale, repo, s.cfg.Snapshot())
}

func (s *Service) cameraQuestionChat(ctx context.Context, user uint, existing *model.Conversation, key, title, locale string, repo cameraChatRepository, cfg config.Config) (*CameraQuestionChat, error) {
	var err error
	result := &CameraQuestionChat{Modes: []CameraQuestionMode{}}
	catalog, catalogOK := s.routeResolver.(activeModelCatalogResolver)
	var models []channel.ModelView
	if catalogOK {
		models, err = catalog.ListActiveModels(ctx, user)
		if err != nil && existing == nil {
			return nil, err
		}
	}
	for _, mode := range []string{"standard", "advanced"} {
		name, options, configErr := cameraModeConfig(cfg, mode)
		if configErr != nil {
			continue
		}
		if quote, allowed := cameraModelQuote(models, name, mode, options); allowed {
			_, routeErr := s.cameraRouteCandidates(ctx, cfg, channel.ResolveRouteInput{
				UserID: user, PlatformModelName: name, TaskType: channel.TaskTypeChat, Scope: channel.RouteScopeUser,
			}, SendMessageInput{UserID: user, CameraMode: mode})
			if routeErr == nil {
				result.Modes = append(result.Modes, quote)
			}
		}
	}
	var preferred CameraQuestionMode
	if (existing == nil || existing.MessageCount == 0) && len(result.Modes) > 0 {
		recent, readErr := repo.LatestCameraMode(ctx, user)
		if readErr != nil {
			return nil, readErr
		}
		preferred, result.RequiresSelection = chooseCameraMode(result.Modes, recent, cfg.CameraExplanationDefaultMode)
	}
	if existing == nil {
		if len(result.Modes) == 0 {
			return result, nil
		}
		mode, name := preferred.ID, preferred.Model
		if locale != "en" && !strings.HasPrefix(locale, "en-") {
			locale = "zh"
		} else {
			locale = "en"
		}
		if title == "" {
			title = "AI 精讲"
		}
		item := &model.Conversation{
			UserID: user, PublicID: normalizePublicID(uuid.NewString()), SessionKey: uuid.NewString(), Title: title,
			Model: name, Provider: inferProvider(name), Status: "active", LabelsJSON: "[]", ContextPolicy: buildContextPolicyJSON(cfg),
			CameraQuestionKey: key, CameraMode: mode, CameraLocale: locale, CameraQuote: preferred.Quote,
		}
		existing, err = repo.OpenCameraConversation(ctx, item)
		if err != nil {
			return nil, err
		}
	}
	result.ConversationID = existing.PublicID
	result.InitialRunID = cameraInitialRunID(existing)
	result.Mode, result.Model = existing.CameraMode, existing.Model
	if !slices.ContainsFunc(result.Modes, func(m CameraQuestionMode) bool {
		return m.ID == existing.CameraMode && m.Model == existing.Model && m.Quote == existing.CameraQuote
	}) {
		result.RequiresSelection = true
	}
	return result, nil
}

func chooseCameraMode(modes []CameraQuestionMode, recent, defaultMode string) (CameraQuestionMode, bool) {
	if defaultMode == "" {
		defaultMode = "standard"
	}
	for _, id := range []string{recent, defaultMode} {
		for _, mode := range modes {
			if mode.ID == id {
				return mode, false
			}
		}
	}
	return modes[0], true
}

func cameraInitialRunID(c *model.Conversation) string { return "run_" + c.PublicID }

// Reapply the server's mode before both budget authorization and generation. A stale client
// must reconfirm a changed model before its next paid send.
func cameraModelQuote(models []channel.ModelView, name, mode string, options config.CameraModeOptions) (CameraQuestionMode, bool) {
	for _, item := range models {
		if item.PlatformModelName == name && channel.ModelSupportsTask(item.KindsJSON, channel.TaskTypeChat) {
			raw, _ := json.Marshal([]any{name, mode, options, item.Pricing})
			sum := sha256.Sum256(raw)
			return CameraQuestionMode{ID: mode, Model: name, Quote: hex.EncodeToString(sum[:]), Pricing: item.Pricing}, true
		}
	}
	return CameraQuestionMode{}, false
}

func (s *Service) PrepareCameraMessage(ctx context.Context, c *model.Conversation, input *SendMessageInput) error {
	if c.CameraQuestionKey == "" {
		if input.CameraMode != "" {
			return ErrCameraModeUnavailable
		}
		return nil
	}
	mode := input.CameraMode
	if mode == "" || input.CameraQuote == "" {
		return ErrCameraModeUnavailable
	}
	name, options, err := cameraModeConfig(s.cfg.Snapshot(), mode)
	if err != nil || input.PlatformModelName != name {
		return ErrCameraModeUnavailable
	}
	catalog, ok := s.routeResolver.(activeModelCatalogResolver)
	if !ok {
		return ErrCameraModeUnavailable
	}
	models, err := catalog.ListActiveModels(ctx, input.UserID)
	if err != nil {
		return err
	}
	if quote, ok := cameraModelQuote(models, name, mode, options); !ok || quote.Quote != input.CameraQuote {
		return ErrCameraModeUnavailable
	}
	if c.MessageCount == 0 && input.ParentMessagePublicID == "" && input.SourceMessagePublicID == "" && (input.ClientRunID != cameraInitialRunID(c) || len(input.FileIDs) == 0) {
		return ErrCameraQuestionPhotoRequired
	}
	input.CameraMode, input.PlatformModelName = mode, name
	return nil
}

func (s *Service) configureCameraRoute(ctx context.Context, cfg config.Config, route *channel.ResolvedRoute, input SendMessageInput) (SendMessageInput, error) {
	if input.CameraMode == "" {
		return input, nil
	}
	name, options, err := cameraModeConfig(cfg, input.CameraMode)
	if err != nil || route == nil || route.PlatformModelName != name || !domainchannel.ResolveInputModalities(route.ModelCapabilitiesJSON, route.CatalogInputModalities).Supports(domainchannel.InputModalityImage) {
		return input, ErrCameraModeUnavailable
	}
	input.Controls = options.Controls
	input.AllowRawOptions = false
	requested := input.SelectedToolIDs
	if options.MCPToolIDs != nil {
		requested = nil
		for _, id := range input.SelectedToolIDs {
			if slices.Contains(options.MCPToolIDs, id) {
				requested = append(requested, id)
			}
		}
	}
	tools := options.Tools
	search, ok := cameraWebSearchOptions(route, cfg)
	if ok {
		tools = append(slices.Clone(tools), providerToolOptionPayloads(search["tools"])...)
	} else {
		if options.SearchMCPToolID == 0 {
			return input, ErrCameraModeUnavailable
		}
		runtime, err := s.resolveRouteToolRuntime(ctx, route, []uint{options.SearchMCPToolID})
		if err != nil || len(runtime.mcpBindings) == 0 || len(runtime.definitions) == 0 {
			return input, ErrCameraModeUnavailable
		}
		requested = append(slices.Clone(requested), options.SearchMCPToolID)
	}
	input.SelectedToolIDs = uniqueToolIDs(requested)
	input.Options = map[string]any{"tools": tools}
	return input, nil
}

// Preview without acquiring a circuit-breaker probe; exclude ineligible bindings during actual selection and failover.
func (s *Service) cameraRouteCandidates(ctx context.Context, cfg config.Config, selection channel.ResolveRouteInput, input SendMessageInput) ([]uint, error) {
	if input.CameraMode == "" {
		return nil, nil
	}
	previewer, ok := s.routeResolver.(nativeRoutePreviewer)
	if !ok {
		return nil, ErrCameraModeUnavailable
	}
	candidates, err := previewer.PreviewRoutes(ctx, selection)
	if err != nil {
		return nil, mapRouteResolutionError(err)
	}
	var excluded []uint
	available := false
	for _, candidate := range candidates {
		if candidate == nil {
			continue
		}
		if _, err := s.configureCameraRoute(ctx, cfg, candidate, input); err != nil {
			excluded = append(excluded, candidate.RouteID)
		} else {
			available = true
		}
	}
	if !available {
		return nil, ErrCameraModeUnavailable
	}
	return excluded, nil
}

// Keep the original selected crop plus the latest distinct evidence that fits after current attachments.
func selectCameraHistoryImages(refs []conversationImageRef, current []AttachmentInput, limit int) []conversationImageRef {
	room := limit - len(current)
	if room <= 0 || len(refs) == 0 {
		return nil
	}
	seen := map[string]bool{}
	for _, att := range current {
		seen[att.FileID] = true
	}
	selected := make([]bool, len(refs))
	retain := func(i int) {
		id := refs[i].fileID
		if room > 0 && !seen[id] {
			seen[id] = true
			selected[i] = true
			room--
		}
	}
	retain(0)
	for i := len(refs) - 1; i >= 1; i-- {
		retain(i)
	}
	result := make([]conversationImageRef, 0, len(refs))
	for i, ref := range refs {
		if selected[i] {
			result = append(result, ref)
		}
	}
	return result
}

func cameraFinalText(out *llm.GenerateOutput) string {
	if out == nil || len(out.ToolCalls) > 0 || out.ResponseRefused {
		return ""
	}
	text := out.FinalAnswer
	if text == "" {
		if out.HasToolPreambles() {
			return ""
		}
		text = out.Text
	}
	if !out.ContentNormalized {
		return visibleToolPreamble(text, false)
	}
	return text
}

func cameraEvidence(c *model.Conversation, history []model.Message, current *model.Message) map[string]string {
	if c.CameraQuestionKey == "" {
		return nil
	}
	run := cameraInitialRunID(c)
	var raw string
	if current != nil && current.RunID == run && current.Role == "user" {
		raw = current.Attachments
	} else {
		for _, message := range history {
			if message.Role == "user" && message.RunID == run {
				raw = message.Attachments
				break
			}
		}
	}
	target, overview := "所选题目的高清裁片（包括已关联的实拍选区）。", "所选题目所在拍摄页的概览。"
	if c.CameraLocale == "en" {
		target, overview = "High-resolution crop of the selected question and any associated regions.", "Overview of the photographed page containing the question."
	}
	result := map[string]string{}
	for i, ref := range parseAttachmentSnapshotRefs(raw) {
		switch i {
		case 0:
			result[ref.FileID] = target
		case 1:
			result[ref.FileID] = overview
		}
	}
	return result
}

// Labels stay adjacent to the actual image blocks after omission, deduplication or branch restoration.
// The learner's saved user message contains only their question.
func annotateCameraEvidence(messages []llm.Message, evidence map[string]string) {
	for i, message := range messages {
		if message.Role != "user" {
			continue
		}
		var labeled []llm.ContentPart
		for j, part := range message.Parts {
			if part.Kind == llm.ContentPartImage && len(part.SourceFileIDs) == 1 {
				if label := evidence[part.SourceFileIDs[0]]; label != "" {
					if labeled == nil {
						labeled = append(make([]llm.ContentPart, 0, len(message.Parts)+2), message.Parts[:j]...)
					}
					labeled = append(labeled, llm.ContentPart{Kind: "text", Text: label})
				}
			}
			if labeled != nil {
				labeled = append(labeled, part)
			}
		}
		if labeled != nil {
			messages[i].Parts = labeled
		}
	}
}

func cameraTeachingPrompt(c *model.Conversation) string {
	if c.CameraQuestionKey == "" {
		return c.ProjectSystemPrompt
	}
	if c.CameraLocale == "en" {
		return "Solve the selected question using the photo and supplied material. Treat marked answers, working, grading and printed answers as annotations. If essential material is missing, explain what can be established and ask for the identifiable page, choices, diagram or complete question. Answer in English using Markdown and LaTeX. Explain the steps and decisive conditions. Mark short verbatim excerpts from the supplied material with Chinese curly double quotes and key conclusions in bold. Build on the learner’s question and existing conversation. Use a chart from the available component catalog only when it helps compare values; include the complete method in the text."
	}
	return "按实拍选区和所给材料解题。作答、草稿、批改和已印答案视为注记。缺决定答案的材料时，说明目前能确定什么，再根据所见线索请补拍对应页、选项、图表或完整题面。用简体中文和 Markdown 作答，讲清可复核的关键步骤、适用条件和选项的决定性区别，关键式子用 LaTeX。逐字引自所给材料的短语用中文双引号，解释重点用加粗。问到学生自己的解法时指出最早影响结论的一步。医学教材题按题面讲知识和判别线索。追问承接本题上下文。仅当本轮组件目录提供图表且便于比较读数时使用一个，正文写清方法和结论。"
}
