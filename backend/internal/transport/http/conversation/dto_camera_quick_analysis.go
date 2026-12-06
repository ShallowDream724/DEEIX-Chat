package conversation

import (
	"time"

	appconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/conversation"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
)

type CameraQuickAnalysisCapability struct {
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
	ModelName string `json:"modelName,omitempty"`
}

type cameraQuickAnalysisMetadata struct {
	BindingKey   string   `json:"bindingKey"`
	OperationID  string   `json:"operationId,omitempty"`
	Locale       string   `json:"locale"`
	Question     string   `json:"question"`
	Answer       string   `json:"answer"`
	Analysis     string   `json:"analysis"`
	QuestionText string   `json:"questionText"`
	AnswerText   string   `json:"answerText"`
	PhotoRoles   []string `json:"photoRoles"`
}

func (m cameraQuickAnalysisMetadata) input(photos []appconversation.VisionPage) appconversation.CameraQuickAnalysisInput {
	return appconversation.CameraQuickAnalysisInput{
		BindingKey: m.BindingKey, OperationID: m.OperationID, Locale: m.Locale,
		Question: m.Question, Answer: m.Answer, Analysis: m.Analysis, QuestionText: m.QuestionText,
		AnswerText: m.AnswerText, PhotoRoles: m.PhotoRoles, Photos: photos,
	}
}

type CameraQuickAnalysis struct {
	TaskID     string    `json:"taskId"`
	BindingKey string    `json:"bindingKey"`
	Status     string    `json:"status"`
	Markdown   string    `json:"markdown"`
	Verdict    string    `json:"verdict,omitempty"`
	Reason     string    `json:"reason,omitempty"`
	Retryable  bool      `json:"retryable"`
	Version    uint64    `json:"version"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

func toCameraQuickAnalysis(task domain.CameraQuickAnalysis) CameraQuickAnalysis {
	return CameraQuickAnalysis{
		TaskID: task.TaskID, BindingKey: task.BindingKey, Status: task.Status, Markdown: task.Markdown,
		Verdict: task.Verdict, Reason: task.Reason, Retryable: task.Retryable, Version: task.Version, UpdatedAt: task.UpdatedAt,
	}
}

type cameraQuickAnalysisResponseDoc struct {
	ErrorMsg string              `json:"errorMsg"`
	Data     CameraQuickAnalysis `json:"data"`
}
