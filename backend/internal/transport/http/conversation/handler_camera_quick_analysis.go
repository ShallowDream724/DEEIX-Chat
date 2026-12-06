package conversation

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"net/http"
	"strconv"
	"time"

	appconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/conversation"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/apperr"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/response"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
)

const cameraQuickMetadataLimit = 128 << 10

// StartCameraQuickAnalysis godoc
// @Summary 发起或复用当前搜题候选的自动解析
// @Tags chat
// @Accept multipart/form-data
// @Produce json
// @Security BearerAuth
// @Param metadata formData string true "JSON 对象，包含候选资料、绑定标识和图序"
// @Param photos formData file true "实拍裁片及其他按图序排列的 JPEG、PNG 或 WebP，可重复提交此字段"
// @Success 200 {object} cameraQuickAnalysisResponseDoc
// @Failure 400 {object} ErrorDoc
// @Failure 409 {object} ErrorDoc
// @Router /vision/auto-explanations [post]
func (h *Handler) StartCameraQuickAnalysis(c *gin.Context) {
	userID := middleware.MustUserID(c)
	if !h.visionRequests.acquire(userID) {
		response.ErrorFrom(c, http.StatusTooManyRequests, apperr.New("vision.busy", "camera analysis is busy"))
		return
	}
	defer h.visionRequests.release(userID)
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, appconversation.VisionMaxTotalBytes+cameraQuickMetadataLimit+(256<<10))
	input, err := readCameraQuickMultipart(c.Request)
	if err != nil {
		cameraQuickError(c, err)
		return
	}
	task, err := h.service.StartCameraQuickAnalysis(c.Request.Context(), userID, middleware.MustRequestID(c), input)
	writeCameraQuickResponse(c, task, err)
}

// FindCameraQuickAnalysis godoc
// @Summary 按当前账号的候选绑定取回已有解析任务
// @Tags chat
// @Produce json
// @Security BearerAuth
// @Param bindingKey query string true "候选与选区版本的稳定标识"
// @Param operationId query string false "指定的重试标识"
// @Success 200 {object} cameraQuickAnalysisResponseDoc
// @Failure 404 {object} ErrorDoc
// @Router /vision/auto-explanations [get]
func (h *Handler) FindCameraQuickAnalysis(c *gin.Context) {
	task, err := h.service.FindCameraQuickAnalysis(c.Request.Context(), middleware.MustUserID(c), c.Query("bindingKey"), c.Query("operationId"))
	writeCameraQuickResponse(c, task, err)
}

// GetCameraQuickAnalysis godoc
// @Summary 读取自动解析任务及公开正文快照
// @Tags chat
// @Produce json
// @Security BearerAuth
// @Param taskID path string true "自动解析任务标识"
// @Success 200 {object} cameraQuickAnalysisResponseDoc
// @Failure 404 {object} ErrorDoc
// @Router /vision/auto-explanations/{taskID} [get]
func (h *Handler) GetCameraQuickAnalysis(c *gin.Context) {
	task, err := h.service.GetCameraQuickAnalysis(c.Request.Context(), middleware.MustUserID(c), c.Param("taskID"))
	writeCameraQuickResponse(c, task, err)
}

// StopCameraQuickAnalysis godoc
// @Summary 停止自动解析运行
// @Tags chat
// @Produce json
// @Security BearerAuth
// @Param taskID path string true "自动解析任务标识"
// @Success 200 {object} cameraQuickAnalysisResponseDoc
// @Failure 404 {object} ErrorDoc
// @Router /vision/auto-explanations/{taskID}/stop [post]
func (h *Handler) StopCameraQuickAnalysis(c *gin.Context) {
	task, err := h.service.StopCameraQuickAnalysis(c.Request.Context(), middleware.MustUserID(c), c.Param("taskID"))
	writeCameraQuickResponse(c, task, err)
}

func writeCameraQuickResponse(c *gin.Context, task domain.CameraQuickAnalysis, err error) {
	if err != nil {
		cameraQuickError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	response.Success(c, toCameraQuickAnalysis(task))
}

func cameraQuickError(c *gin.Context, err error) {
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge) || errors.Is(err, appconversation.ErrFileTooLarge):
		response.ErrorFrom(c, http.StatusRequestEntityTooLarge, appconversation.ErrFileTooLarge)
	case errors.Is(err, appconversation.ErrVisionInvalidInput):
		response.ErrorFrom(c, http.StatusBadRequest, appconversation.ErrVisionInvalidInput)
	case errors.Is(err, appconversation.ErrCameraQuickNotFound):
		response.ErrorFrom(c, http.StatusNotFound, err)
	case errors.Is(err, appconversation.ErrCameraQuickBindingConflict):
		response.ErrorFrom(c, http.StatusConflict, err)
	default:
		response.ErrorDescribed(c, describeSendMessageError(err))
	}
}

// ObserveCameraQuickAnalysis godoc
// @Summary 订阅自动解析的公开快照事件
// @Description snapshot 事件的数据为最新公开任务快照。after 是上次已处理的快照版本。
// @Tags chat
// @Produce text/event-stream
// @Security BearerAuth
// @Param taskID path string true "自动解析任务标识"
// @Param after query int false "已处理的快照版本"
// @Success 200 {string} string
// @Failure 404 {object} ErrorDoc
// @Router /vision/auto-explanations/{taskID}/events [get]
func (h *Handler) ObserveCameraQuickAnalysis(c *gin.Context) {
	ctx, userID, taskID := c.Request.Context(), middleware.MustUserID(c), c.Param("taskID")
	task, err := h.service.GetCameraQuickAnalysis(ctx, userID, taskID)
	if err != nil {
		cameraQuickError(c, err)
		return
	}
	last := uint64(0)
	if cursor := c.Query("after"); cursor != "" {
		last, err = strconv.ParseUint(cursor, 10, 64)
		if err != nil {
			cameraQuickError(c, appconversation.ErrVisionInvalidInput)
			return
		}
	}
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache, no-transform")
	c.Header("X-Accel-Buffering", "no")
	ticker := time.NewTicker(350 * time.Millisecond)
	heartbeat := time.NewTicker(10 * time.Second)
	timeout := time.NewTimer(100 * time.Second)
	defer ticker.Stop()
	defer heartbeat.Stop()
	defer timeout.Stop()
	for {
		if task.Version > last {
			data, err := json.Marshal(toCameraQuickAnalysis(task))
			if err != nil {
				return
			}
			if _, err := fmt.Fprintf(c.Writer, "id: %d\nevent: snapshot\ndata: %s\n\n", task.Version, data); err != nil {
				return
			}
			c.Writer.Flush()
			last = task.Version
		}
		if !task.Active() {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-timeout.C:
			return
		case <-heartbeat.C:
			if _, err := io.WriteString(c.Writer, ": heartbeat\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		case <-ticker.C:
			task, err = h.service.GetCameraQuickAnalysis(ctx, userID, taskID)
			if err != nil {
				return
			}
		}
	}
}

func readCameraQuickMultipart(req *http.Request) (appconversation.CameraQuickAnalysisInput, error) {
	var input appconversation.CameraQuickAnalysisInput
	var requestMetadata cameraQuickAnalysisMetadata
	reader, err := req.MultipartReader()
	if err != nil {
		return input, appconversation.ErrVisionInvalidInput
	}
	metadata := false
	total := 0
	var photos []appconversation.VisionPage
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return input, errors.Join(appconversation.ErrVisionInvalidInput, err)
		}
		switch part.FormName() {
		case "metadata":
			if metadata || part.FileName() != "" {
				return input, appconversation.ErrVisionInvalidInput
			}
			raw, err := io.ReadAll(io.LimitReader(part, cameraQuickMetadataLimit+1))
			if err != nil {
				return input, errors.Join(appconversation.ErrVisionInvalidInput, err)
			}
			if len(raw) > cameraQuickMetadataLimit || json.Unmarshal(raw, &requestMetadata) != nil {
				return input, appconversation.ErrVisionInvalidInput
			}
			metadata = true
		case "photos":
			if len(photos) >= appconversation.CameraQuickMaxPhotos {
				return input, appconversation.ErrVisionInvalidInput
			}
			limit := min(appconversation.VisionMaxPageBytes, appconversation.VisionMaxTotalBytes-total)
			data, err := io.ReadAll(io.LimitReader(part, int64(limit+1)))
			if err != nil {
				return input, errors.Join(appconversation.ErrVisionInvalidInput, err)
			}
			if len(data) > limit {
				return input, appconversation.ErrFileTooLarge
			}
			cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
			if err != nil || (format != "jpeg" && format != "png" && format != "webp") || cfg.Height <= 0 || cfg.Width <= 0 || int64(cfg.Width)*int64(cfg.Height) > 32_000_000 {
				return input, appconversation.ErrVisionInvalidInput
			}
			total += len(data)
			photos = append(photos, appconversation.VisionPage{MIME: "image/" + format, Data: data})
		default:
			return input, appconversation.ErrVisionInvalidInput
		}
	}
	if !metadata || len(photos) == 0 {
		return input, appconversation.ErrVisionInvalidInput
	}
	return requestMetadata.input(photos), nil
}
