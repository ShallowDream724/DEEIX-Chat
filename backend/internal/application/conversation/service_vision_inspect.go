package conversation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/background"
)

const (
	VisionMaxPages      = 6
	VisionMaxPageBytes  = 4 << 20
	VisionMaxTotalBytes = 16 << 20
	visionServiceCode   = "vision_inspect"
)

var (
	visionPageID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
	visionLocale = regexp.MustCompile(`^[a-zA-Z]{2,8}(-[a-zA-Z0-9]{1,8})*$`)
)

type VisionCapabilities struct {
	Enabled             bool
	SuggestionsEnabled  bool
	QuestionsEnabled    bool
	QuestionBankEnabled bool
	MaxPages            int
	MaxPageBytes        int
	MaxTotalBytes       int
}

func visionCapabilities(cfg config.Config) VisionCapabilities {
	enabled := cfg.VisionInspectEnabled && strings.TrimSpace(cfg.VisionInspectModel) != "" && (cfg.VisionSuggestionsEnabled || cfg.VisionQuestionsEnabled)
	return VisionCapabilities{
		Enabled:             enabled,
		SuggestionsEnabled:  enabled && cfg.VisionSuggestionsEnabled,
		QuestionsEnabled:    enabled && cfg.VisionQuestionsEnabled,
		QuestionBankEnabled: cfg.VisionQuestionBankEnabled,
		MaxPages:            VisionMaxPages,
		MaxPageBytes:        VisionMaxPageBytes,
		MaxTotalBytes:       VisionMaxTotalBytes,
	}
}

func (s *Service) VisionCapabilities() VisionCapabilities {
	return visionCapabilities(s.cfg.Snapshot())
}

type VisionPage struct {
	ID   string
	MIME string
	Data []byte
}

type VisionSuggestion struct {
	Label  string
	Prompt string
}

type VisionRegion struct {
	PageID string
	Kind   string
	// Box is top, left, bottom, right in integer thousandths of its own page.
	Box []int
}

type VisionQuestion struct {
	ID                string
	Label             string
	PrintedLabel      string
	ContinuesPrevious bool
	Regions           []VisionRegion
}

type VisionInspection struct {
	Suggestions []VisionSuggestion
	Questions   []VisionQuestion
}

const visionQuestionsPrompt = `Locate each worksheet question in reading order. Box the whole stem including its number, its choices, and each figure separately. Keep every line, caption and diagram inside its own box. Group pieces by question, including continuations across pages. Copy the printed number or leave it empty. Set continuesPrevious only for a fragment visibly continuing from an earlier page outside the set. Do not solve. Return only {"questions":[{"label":"第9题","printedLabel":"9","regions":[{"pageId":"1","kind":"stem","box":[10,25,60,900]}]}]}. kind is stem, option or figure. Each box is [top,left,bottom,right] in integers 0–1000 relative to its page. Use an empty questions array if there are no questions.`

const visionSuggestionsPrompt = `Suggest up to three distinct things a person might want to do with these photos. Ground each action in visible content. Write a short action label and a ready-to-send user request for it, in the requested language. Do not perform the action or answer the image. Return only JSON {"suggestions":[{"label":"…","prompt":"…"}]}. Return an empty list if no meaningful action is apparent.`

func (s *Service) InspectVision(ctx context.Context, userID uint, requestID, mode, locale string, pages []VisionPage) (*VisionInspection, error) {
	cfg := s.cfg.Snapshot()
	caps := visionCapabilities(cfg)
	var prompt string
	switch mode {
	case "questions":
		if !caps.QuestionsEnabled {
			return nil, ErrVisionDisabled
		}
		prompt = visionQuestionsPrompt
	case "suggestions":
		if !caps.SuggestionsEnabled {
			return nil, ErrVisionDisabled
		}
		prompt = visionSuggestionsPrompt
	default:
		return nil, ErrVisionInvalidInput
	}
	if locale == "" {
		locale = "zh-CN"
	}
	if len(pages) == 0 || len(pages) > VisionMaxPages || len(locale) > 35 || !visionLocale.MatchString(locale) {
		return nil, ErrVisionInvalidInput
	}
	pageIDs := make(map[string]bool, len(pages))
	// Keep capture IDs on the server. Short page references save output tokens on
	// dense worksheets and avoid asking the model to copy client UUIDs verbatim.
	pageRefs := make(map[string]string, len(pages))
	parts := []llm.ContentPart{{Kind: "text", Text: "Display language: " + locale + ". Pages follow in order."}}
	total := 0
	for index, page := range pages {
		if !visionPageID.MatchString(page.ID) || pageIDs[page.ID] || len(page.Data) == 0 {
			return nil, ErrVisionInvalidInput
		}
		pageIDs[page.ID] = true
		total += len(page.Data)
		if len(page.Data) > VisionMaxPageBytes || total > VisionMaxTotalBytes {
			return nil, ErrFileTooLarge
		}
		ref := strconv.Itoa(index + 1)
		pageRefs[ref] = page.ID
		parts = append(parts, llm.ContentPart{Kind: "text", Text: "Page ID: " + ref}, llm.ContentPart{Kind: "image", MimeType: page.MIME, Data: page.Data})
	}
	if s.routeResolver == nil {
		return nil, ErrModelRouteNotConfigured
	}
	route, err := s.routeResolver.ResolveRoute(ctx, channel.ResolveRouteInput{
		PlatformModelName: cfg.VisionInspectModel, TaskType: channel.TaskTypeChat, Scope: channel.RouteScopeInternal, UserID: userID, RequestID: requestID,
	})
	if err != nil || route == nil {
		return nil, ErrModelRouteNotConfigured
	}
	if resolveNativeInputPolicy(route, cfg.InputLimitsJSON).ImageUnsupported {
		return nil, ErrFileUnsupportedByModel
	}
	input := buildTextTaskGenerateInput(route, cfg, []llm.Message{{Role: "system", Content: prompt}, {Role: "user", Parts: parts}})
	input.Ephemeral, input.DisableTools = true, true
	input.UserID, input.RequestID = userID, requestID
	routeConfig := routeConfigFromResolved(route, llm.DefaultEndpointForAdapter(route.Protocol), cfg.PublicWebBaseURL, cfg.AppName, cfg)
	if err = llm.ValidateInputMedia(llm.EffectiveInputMediaLimits(routeConfig), input); err != nil {
		return nil, err
	}
	auth, err := s.authorizeBasicServiceUsage(ctx, userID, route.PlatformModelName, visionServiceCode)
	if err != nil {
		return nil, err
	}
	started := time.Now()
	out, err := s.llmClient.Generate(ctx, routeConfig, input)
	if err != nil || out == nil {
		cleanupCtx, cancel := background.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if out == nil && err == nil {
			err = llm.MarkRequestAccepted(ErrUpstreamEmptyResponse)
		}
		if conversationMetadataRequestResultUnknown(err) {
			err = s.markUsageAuthorizationForReconciliation(cleanupCtx, auth, "basic_generation_result_unknown", err)
		} else {
			err = errors.Join(err, s.releaseBasicServiceUsageAuthorization(cleanupCtx, auth))
		}
		return nil, wrapUpstreamRequestError(err)
	}
	err = s.recordBasicServiceUsage(ctx, basicServiceUsageInput{
		Authorization: auth, UserID: userID, ServiceCode: visionServiceCode, ServiceName: "相机图像分析",
		PlatformModelName: route.PlatformModelName, RoutedBindingCode: route.BindingCode, ProviderProtocol: route.Protocol,
		UpstreamName: route.UpstreamName, UpstreamModelName: route.UpstreamModel, Usage: out.Usage,
		FallbackMessages: input.Messages, FallbackOutput: out.Text, LatencyMS: time.Since(started).Milliseconds(),
	})
	if err != nil {
		return nil, fmt.Errorf("settle camera analysis: %w", err)
	}
	return parseVisionResult(mode, out.Text, pageRefs)
}

func visionText(value string, limit int) string {
	value = strings.TrimSpace(value)
	if utf8.RuneCountInString(value) > limit || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return ""
	}
	return value
}

// A model may render a printed question number or page reference as a JSON
// number even when the example quotes it. Preserve the literal spelling.
func visionMarker(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	if _, err := strconv.ParseUint(string(raw), 10, 32); err == nil {
		return string(raw)
	}
	return ""
}

func parseVisionResult(mode, raw string, pages map[string]string) (*VisionInspection, error) {
	// Accept common prose/code-fence wrappers. Never spend a second inference on malformed output.
	start, end := strings.IndexByte(raw, '{'), strings.LastIndexByte(raw, '}')
	if start < 0 || end < start || end-start > 128<<10 {
		return nil, ErrVisionInvalidResult
	}
	var decoded struct {
		Suggestions []json.RawMessage `json:"suggestions"`
		Questions   []json.RawMessage `json:"questions"`
	}
	if err := json.Unmarshal([]byte(raw[start:end+1]), &decoded); err != nil {
		return nil, ErrVisionInvalidResult
	}
	result := &VisionInspection{Suggestions: []VisionSuggestion{}, Questions: []VisionQuestion{}}
	if mode == "suggestions" {
		if decoded.Suggestions == nil {
			return nil, ErrVisionInvalidResult
		}
		seen := map[string]bool{}
		for _, item := range decoded.Suggestions {
			var suggestion struct {
				Label  string `json:"label"`
				Prompt string `json:"prompt"`
			}
			if json.Unmarshal(item, &suggestion) != nil {
				continue
			}
			action := VisionSuggestion{Label: visionText(suggestion.Label, 40), Prompt: visionText(suggestion.Prompt, 300)}
			if action.Label == "" || action.Prompt == "" || seen[action.Label] {
				continue
			}
			seen[action.Label] = true
			result.Suggestions = append(result.Suggestions, action)
			if len(result.Suggestions) == 3 {
				break
			}
		}
		if len(decoded.Suggestions) > 0 && len(result.Suggestions) == 0 {
			return nil, ErrVisionInvalidResult
		}
		return result, nil
	}
	if decoded.Questions == nil {
		return nil, ErrVisionInvalidResult
	}
	for _, item := range decoded.Questions {
		var question struct {
			Label             string            `json:"label"`
			PrintedLabel      json.RawMessage   `json:"printedLabel"`
			ContinuesPrevious bool              `json:"continuesPrevious"`
			Regions           []json.RawMessage `json:"regions"`
		}
		if json.Unmarshal(item, &question) != nil {
			continue
		}
		q := VisionQuestion{
			Label:             visionText(question.Label, 48),
			PrintedLabel:      visionText(visionMarker(question.PrintedLabel), 24),
			ContinuesPrevious: question.ContinuesPrevious,
		}
		if q.Label == "" {
			q.Label = q.PrintedLabel
		}
		for _, item := range question.Regions {
			var region struct {
				PageID json.RawMessage `json:"pageId"`
				Kind   string          `json:"kind"`
				Box    []*int          `json:"box"`
			}
			if json.Unmarshal(item, &region) != nil {
				continue
			}
			b := region.Box
			pageID := pages[visionMarker(region.PageID)]
			if pageID == "" || (region.Kind != "stem" && region.Kind != "figure" && region.Kind != "option") || len(b) != 4 {
				continue
			}
			if b[0] == nil || b[1] == nil || b[2] == nil || b[3] == nil {
				continue
			}
			top, left, bottom, right := *b[0], *b[1], *b[2], *b[3]
			if top < 0 || left < 0 || bottom > 1000 || right > 1000 || bottom <= top || right <= left {
				continue
			}
			q.Regions = append(q.Regions, VisionRegion{PageID: pageID, Kind: region.Kind, Box: []int{top, left, bottom, right}})
			if len(q.Regions) == 64 {
				break
			}
		}
		if len(q.Regions) == 0 {
			continue
		}
		q.ID = "q" + strconv.Itoa(len(result.Questions)+1)
		result.Questions = append(result.Questions, q)
		if len(result.Questions) == 96 {
			break
		}
	}
	if len(decoded.Questions) > 0 && len(result.Questions) == 0 {
		return nil, ErrVisionInvalidResult
	}
	return result, nil
}
