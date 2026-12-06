package conversation

import appconversation "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/conversation"

type VisionCapabilities struct {
	Enabled            bool `json:"enabled"`
	SuggestionsEnabled bool `json:"suggestionsEnabled"`
	QuestionsEnabled   bool `json:"questionsEnabled"`
	// 移动端云盘题库开关，独立于相机图像分析及模型配置。
	QuestionBankEnabled bool                          `json:"questionBankEnabled"`
	MaxPages            int                           `json:"maxPages"`
	MaxPageBytes        int                           `json:"maxPageBytes"`
	MaxTotalBytes       int                           `json:"maxTotalBytes"`
	CameraQuickAnalysis CameraQuickAnalysisCapability `json:"cameraQuickAnalysis"`
}

type VisionSuggestion struct {
	Label  string `json:"label"`
	Prompt string `json:"prompt"`
}

type VisionRegion struct {
	PageID string `json:"pageId"`
	Kind   string `json:"kind"`
	// Box is top, left, bottom, right in integer thousandths of its own page.
	Box []int `json:"box"`
}

type VisionQuestion struct {
	ID                string         `json:"id"`
	Label             string         `json:"label"`
	PrintedLabel      string         `json:"printedLabel"`
	ContinuesPrevious bool           `json:"continuesPrevious"`
	Regions           []VisionRegion `json:"regions"`
}

type VisionInspection struct {
	Suggestions []VisionSuggestion `json:"suggestions"`
	Questions   []VisionQuestion   `json:"questions"`
}

type VisionCapabilitiesResponseDoc struct {
	ErrorMsg string             `json:"errorMsg"`
	Data     VisionCapabilities `json:"data"`
}

type VisionInspectResponseDoc struct {
	ErrorMsg string           `json:"errorMsg"`
	Data     VisionInspection `json:"data"`
}

func toVisionInspection(result *appconversation.VisionInspection) VisionInspection {
	response := VisionInspection{
		Suggestions: make([]VisionSuggestion, len(result.Suggestions)),
		Questions:   make([]VisionQuestion, len(result.Questions)),
	}
	for i, suggestion := range result.Suggestions {
		response.Suggestions[i] = VisionSuggestion(suggestion)
	}
	for i, question := range result.Questions {
		regions := make([]VisionRegion, len(question.Regions))
		for j, region := range question.Regions {
			regions[j] = VisionRegion(region)
		}
		response.Questions[i] = VisionQuestion{
			ID:                question.ID,
			Label:             question.Label,
			PrintedLabel:      question.PrintedLabel,
			ContinuesPrevious: question.ContinuesPrevious,
			Regions:           regions,
		}
	}
	return response
}
