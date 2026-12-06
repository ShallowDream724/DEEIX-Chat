package conversation

import (
	"bytes"
	"context"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"sync"
	"time"

	appconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/response"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
	_ "golang.org/x/image/webp"
)

// Acquire before reading any photos to bound both multipart memory and paid concurrency.
type visionRequestLimiter struct {
	mu     sync.Mutex
	active int
	byUser map[uint]int
}

func (l *visionRequestLimiter) acquire(user uint) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.active >= 8 || l.byUser[user] >= 2 {
		return false
	}
	if l.byUser == nil {
		l.byUser = make(map[uint]int)
	}
	l.active++
	l.byUser[user]++
	return true
}

func (l *visionRequestLimiter) release(user uint) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.active--
	l.byUser[user]--
	if l.byUser[user] == 0 {
		delete(l.byUser, user)
	}
}

// GetVisionCapabilities godoc
// @Summary 获取相机图像分析能力、临时分析图大小上限和移动端云盘题库开关
// @Tags chat
// @Produce json
// @Security BearerAuth
// @Success 200 {object} VisionCapabilitiesResponseDoc
// @Failure 401 {object} ErrorDoc
// @Router /vision/capabilities [get]
func (h *Handler) GetVisionCapabilities(c *gin.Context) {
	caps := h.service.VisionCapabilities()
	quick := h.service.CameraQuickAnalysisCapability(c.Request.Context(), middleware.MustUserID(c))
	response.Success(c, VisionCapabilities{
		Enabled: caps.Enabled, SuggestionsEnabled: caps.SuggestionsEnabled, QuestionsEnabled: caps.QuestionsEnabled,
		QuestionBankEnabled: caps.QuestionBankEnabled, MaxPages: caps.MaxPages, MaxPageBytes: caps.MaxPageBytes,
		MaxTotalBytes: caps.MaxTotalBytes, CameraQuickAnalysis: CameraQuickAnalysisCapability(quick),
	})
}

// InspectVision godoc
// @Summary 推荐图片操作或定位试卷题目
// @Description pageIds 和 photos 按拍摄顺序分别重复提交，数量必须相等。每个框为页面千分位整数 [top,left,bottom,right]。分析图仅用于本次推理。
// @Tags chat
// @Accept multipart/form-data
// @Produce json
// @Security BearerAuth
// @Param mode formData string true "分析模式" Enums(suggestions,questions)
// @Param locale formData string false "界面语言"
// @Param pageIds formData []string true "本次拍摄的稳定页面标识" collectionFormat(multi)
// @Param photos formData file true "JPEG、PNG 或 WebP；多页重复该字段"
// @Success 200 {object} VisionInspectResponseDoc
// @Failure 400 {object} ErrorDoc
// @Failure 401 {object} ErrorDoc
// @Failure 403 {object} ErrorDoc
// @Failure 413 {object} ErrorDoc
// @Failure 429 {object} ErrorDoc
// @Failure 502 {object} ErrorDoc
// @Router /vision/inspect [post]
func (h *Handler) InspectVision(c *gin.Context) {
	if !h.service.VisionCapabilities().Enabled {
		response.ErrorFrom(c, http.StatusForbidden, appconversation.ErrVisionDisabled)
		return
	}
	user := middleware.MustUserID(c)
	if !h.visionRequests.acquire(user) {
		response.ErrorFrom(c, http.StatusTooManyRequests, appconversation.ErrVisionBusy)
		return
	}
	defer h.visionRequests.release(user)
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, appconversation.VisionMaxTotalBytes+(256<<10))
	mode, locale, pages, err := readVisionMultipart(c.Request)
	if err == nil {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 90*time.Second)
		defer cancel()
		var result *appconversation.VisionInspection
		result, err = h.service.InspectVisionWithKey(ctx, user, middleware.MustRequestID(c), mode, locale, pages, c.GetHeader("Idempotency-Key"))
		if err == nil {
			response.Success(c, toVisionInspection(result))
			return
		}
	}
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge) || errors.Is(err, appconversation.ErrFileTooLarge):
		response.ErrorFrom(c, http.StatusRequestEntityTooLarge, appconversation.ErrFileTooLarge)
	case errors.Is(err, appconversation.ErrVisionDisabled):
		response.ErrorFrom(c, http.StatusForbidden, err)
	case errors.Is(err, appconversation.ErrVisionInvalidInput):
		response.ErrorFrom(c, http.StatusBadRequest, err)
	case errors.Is(err, appconversation.ErrVisionBusy):
		response.ErrorFrom(c, http.StatusTooManyRequests, err)
	case errors.Is(err, appconversation.ErrVisionInvalidResult):
		response.ErrorFrom(c, http.StatusBadGateway, err)
	default:
		response.ErrorDescribed(c, describeSendMessageError(err))
	}
}

func readVisionMultipart(req *http.Request) (mode, locale string, pages []appconversation.VisionPage, err error) {
	reader, err := req.MultipartReader()
	if err != nil {
		return "", "", nil, appconversation.ErrVisionInvalidInput
	}
	var ids []string
	total := 0
	seen := make(map[string]bool)
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", "", nil, errors.Join(appconversation.ErrVisionInvalidInput, err)
		}
		name := part.FormName()
		switch name {
		case "mode", "locale", "pageIds":
			if part.FileName() != "" || (name != "pageIds" && seen[name]) || (name == "pageIds" && len(ids) >= appconversation.VisionMaxPages) {
				return "", "", nil, appconversation.ErrVisionInvalidInput
			}
			seen[name] = true
			data, err := io.ReadAll(io.LimitReader(part, 65))
			if err != nil {
				return "", "", nil, errors.Join(appconversation.ErrVisionInvalidInput, err)
			}
			if len(data) == 0 || len(data) > 64 {
				return "", "", nil, appconversation.ErrVisionInvalidInput
			}
			switch name {
			case "mode":
				mode = string(data)
			case "locale":
				locale = string(data)
			case "pageIds":
				ids = append(ids, string(data))
			}
		case "photos":
			if len(pages) >= appconversation.VisionMaxPages {
				return "", "", nil, appconversation.ErrVisionInvalidInput
			}
			limit := min(appconversation.VisionMaxPageBytes, appconversation.VisionMaxTotalBytes-total)
			data, err := io.ReadAll(io.LimitReader(part, int64(limit+1)))
			if err != nil {
				return "", "", nil, errors.Join(appconversation.ErrVisionInvalidInput, err)
			}
			if len(data) > limit {
				return "", "", nil, appconversation.ErrFileTooLarge
			}
			config, format, err := image.DecodeConfig(bytes.NewReader(data))
			if err != nil || (format != "jpeg" && format != "png" && format != "webp") || config.Height <= 0 || config.Width <= 0 || int64(config.Height)*int64(config.Width) > 32_000_000 {
				return "", "", nil, appconversation.ErrVisionInvalidInput
			}
			total += len(data)
			pages = append(pages, appconversation.VisionPage{MIME: "image/" + format, Data: data})
		default:
			return "", "", nil, appconversation.ErrVisionInvalidInput
		}
	}
	if len(pages) == 0 || len(pages) != len(ids) {
		return "", "", nil, appconversation.ErrVisionInvalidInput
	}
	for i := range pages {
		pages[i].ID = ids[i]
	}
	return mode, locale, pages, nil
}
