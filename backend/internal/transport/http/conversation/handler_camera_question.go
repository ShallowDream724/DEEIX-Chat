package conversation

import (
	appconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/response"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/modelpricing"
	"github.com/gin-gonic/gin"
)

// GetCameraQuestion reads the live modes and quote for a saved question chat.
// @Summary 读取本题精讲模型和报价
// @Tags chat
// @Produce json
// @Security BearerAuth
// @Param id path string true "正式会话 public_id"
// @Success 200 {object} CameraQuestionResponseDoc
// @Failure 404 {object} ErrorDoc
// @Router /conversations/{id}/camera-question [get]
func (h *Handler) GetCameraQuestion(c *gin.Context) {
	item, err := h.service.CameraQuestionByConversation(c.Request.Context(), middleware.MustUserID(c), c.Param("id"))
	if err != nil {
		handleSendMessageError(c, err)
		return
	}
	response.Success(c, cameraQuestionResponse(item))
}

type CameraQuestionRequest struct {
	PageID      string `json:"pageID" binding:"required,max=128"`
	QuestionID  string `json:"questionID" binding:"required,max=256"`
	CropVersion string `json:"cropVersion" binding:"required,max=32768"`
	Title       string `json:"title" binding:"max=200"`
	Locale      string `json:"locale" binding:"max=16"`
}

type CameraQuestionMode struct {
	ID      string                                   `json:"id"`
	Model   string                                   `json:"model"`
	Quote   string                                   `json:"quote"`
	Pricing *modelpricing.PublicModelPricingResponse `json:"pricing,omitempty"`
}
type CameraQuestionChat struct {
	ConversationID    string               `json:"conversationID"`
	InitialRunID      string               `json:"initialRunID"`
	Mode              string               `json:"mode"`
	Model             string               `json:"model"`
	Modes             []CameraQuestionMode `json:"modes"`
	RequiresSelection bool                 `json:"requiresSelection"`
}

func cameraQuestionResponse(item *appconversation.CameraQuestionChat) CameraQuestionChat {
	modes := make([]CameraQuestionMode, 0, len(item.Modes))
	for _, m := range item.Modes {
		modes = append(modes, CameraQuestionMode{ID: m.ID, Model: m.Model, Quote: m.Quote, Pricing: modelpricing.ToPublicModelPricingResponse(m.Pricing)})
	}
	return CameraQuestionChat{ConversationID: item.ConversationID, InitialRunID: item.InitialRunID, Mode: item.Mode, Model: item.Model, RequiresSelection: item.RequiresSelection, Modes: modes}
}

type CameraQuestionResponseDoc struct {
	ErrorMsg string             `json:"errorMsg"`
	Data     CameraQuestionChat `json:"data"`
}

// OpenCameraQuestion opens the persistent chat for this account and question revision.
// @Summary 打开本题 AI 精讲
// @Tags chat
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param body body CameraQuestionRequest true "拍摄页和所选题目版本"
// @Success 200 {object} CameraQuestionResponseDoc
// @Failure 400 {object} ErrorDoc
// @Router /conversations/camera-question [post]
func (h *Handler) OpenCameraQuestion(c *gin.Context) {
	var req CameraQuestionRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.InvalidRequestBody(c, err)
		return
	}
	item, err := h.service.OpenCameraQuestion(c.Request.Context(), middleware.MustUserID(c), req.PageID, req.QuestionID, req.CropVersion, req.Title, req.Locale)
	if err != nil {
		handleSendMessageError(c, err)
		return
	}
	response.Success(c, cameraQuestionResponse(item))
}
