package conversation

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/conversation"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/response"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
)

func cameraHistoryResponse(c *gin.Context, value any, err error) {
	switch {
	case err == nil:
		response.Success(c, value)
	case errors.Is(err, app.ErrInvalidCameraHistory):
		response.ErrorFrom(c, http.StatusBadRequest, err)
	case errors.Is(err, app.ErrCameraHistoryMissing), errors.Is(err, app.ErrFileNotFound):
		response.ErrorFrom(c, http.StatusNotFound, err)
	case errors.Is(err, app.ErrCameraHistoryConflict):
		response.ErrorFrom(c, http.StatusConflict, err)
	default:
		response.InternalError(c, err)
	}
}

type CameraHistoryPreview struct {
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Width    float64 `json:"width"`
	Height   float64 `json:"height"`
	Rotation int     `json:"rotation"`
}

type CameraHistoryWrite struct {
	FileID        string                `json:"fileID"`
	CaptureMode   string                `json:"captureMode"`
	QuestionCount int                   `json:"questionCount"`
	BaseRevision  int64                 `json:"baseRevision"`
	Preview       *CameraHistoryPreview `json:"preview,omitempty"`
	Snapshot      json.RawMessage       `json:"snapshot" swaggertype:"object"`
}

type CameraHistoryPage struct {
	PageID        string                `json:"pageID"`
	FileID        string                `json:"fileID"`
	CaptureMode   string                `json:"captureMode"`
	QuestionCount int                   `json:"questionCount"`
	Revision      int64                 `json:"revision"`
	CreatedAt     time.Time             `json:"createdAt"`
	Preview       *CameraHistoryPreview `json:"preview,omitempty"`
	Snapshot      json.RawMessage       `json:"snapshot,omitempty" swaggertype:"object"`
}

func toCameraHistoryPage(p *domain.CameraHistoryPage) *CameraHistoryPage {
	if p == nil {
		return nil
	}
	return &CameraHistoryPage{PageID: p.PageID, FileID: p.FileID, CaptureMode: p.CaptureMode,
		QuestionCount: p.QuestionCount, Revision: p.Revision, CreatedAt: p.CreatedAt,
		Preview: (*CameraHistoryPreview)(p.Preview), Snapshot: p.Snapshot}
}

type CameraHistoryList struct {
	Items      []*CameraHistoryPage `json:"items"`
	NextCursor string               `json:"nextCursor,omitempty"`
}

type CameraHistoryResponseDoc struct {
	ErrorMsg string            `json:"errorMsg"`
	Data     CameraHistoryPage `json:"data"`
}

type CameraHistoryListResponseDoc struct {
	ErrorMsg string            `json:"errorMsg"`
	Data     CameraHistoryList `json:"data"`
}

// @Summary 保存搜题历史、选框及已查看的题库结果
// @Tags chat
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param pageID path string true "页面 ID"
// @Param body body CameraHistoryWrite true "首次保存的 baseRevision 为 0"
// @Success 200 {object} CameraHistoryResponseDoc
// @Failure 400,401,404,409 {object} ErrorDoc
// @Router /vision/history/{pageID} [put]
func (h *Handler) saveCameraHistory(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, app.MaxCameraSnapshotBytes+4096)
	var req CameraHistoryWrite
	if err := c.ShouldBindJSON(&req); err != nil {
		response.InvalidRequestBody(c, err)
		return
	}
	value, err := h.service.SaveCameraHistory(c.Request.Context(), middleware.MustUserID(c), c.Param("pageID"),
		app.CameraHistoryWrite{FileID: req.FileID, CaptureMode: req.CaptureMode, QuestionCount: req.QuestionCount,
			BaseRevision: req.BaseRevision, Preview: (*domain.CameraHistoryPreview)(req.Preview), Snapshot: req.Snapshot})
	cameraHistoryResponse(c, toCameraHistoryPage(value), err)
}

// @Summary 恢复已保存的题目与候选
// @Tags chat
// @Produce json
// @Security BearerAuth
// @Param pageID path string true "页面 ID"
// @Success 200 {object} CameraHistoryResponseDoc
// @Failure 400,401,404 {object} ErrorDoc
// @Router /vision/history/{pageID} [get]
func (h *Handler) readCameraHistory(c *gin.Context) {
	value, err := h.service.ReadCameraHistory(c.Request.Context(), middleware.MustUserID(c), c.Param("pageID"))
	cameraHistoryResponse(c, toCameraHistoryPage(value), err)
}

// @Summary 分页读取自己的搜题历史
// @Tags chat
// @Produce json
// @Security BearerAuth
// @Param mode query string false "拍摄模式" Enums(single,page)
// @Param before query string false "上一页返回的 nextCursor"
// @Success 200 {object} CameraHistoryListResponseDoc
// @Failure 400,401 {object} ErrorDoc
// @Router /vision/history [get]
func (h *Handler) listCameraHistory(c *gin.Context) {
	value, err := h.service.ListCameraHistory(c.Request.Context(), middleware.MustUserID(c), c.Query("mode"), c.Query("before"))
	items := make([]*CameraHistoryPage, len(value.Items))
	for i := range value.Items {
		items[i] = toCameraHistoryPage(&value.Items[i])
	}
	cameraHistoryResponse(c, CameraHistoryList{Items: items, NextCursor: value.NextCursor}, err)
}

// @Summary 删除一页搜题历史
// @Tags chat
// @Produce json
// @Security BearerAuth
// @Param pageID path string true "页面 ID"
// @Success 200 {object} ErrorDoc
// @Failure 400,401 {object} ErrorDoc
// @Router /vision/history/{pageID} [delete]
func (h *Handler) deleteCameraHistory(c *gin.Context) {
	err := h.service.DeleteCameraHistory(c.Request.Context(), middleware.MustUserID(c), c.Param("pageID"))
	cameraHistoryResponse(c, nil, err)
}
