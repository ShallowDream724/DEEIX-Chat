package conversation

import (
	"strings"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/pkg/textutil"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

// interruptedServerTools reconciles the callbacks and partial output of one
// upstream call. Separate calls may reuse provider-generated identifiers.
type interruptedServerTools []llm.ToolCall

func (tools *interruptedServerTools) observe(call llm.ToolCall) {
	// Anthropic also emits live local function arguments through the trace
	// event. Only executed local calls belong in storage, via the tool loop.
	if strings.EqualFold(strings.TrimSpace(call.ToolType), "function") {
		return
	}
	call.ToolCallID = strings.TrimSpace(call.ToolCallID)
	call.ProviderItemID = strings.TrimSpace(call.ProviderItemID)
	key := serverToolTraceKey(call.ToolCallID, call.ToolType, call.ToolName)
	if key == "" && call.ProviderItemID == "" {
		return
	}
	// A missing status on an interrupted stream cannot confirm completion.
	switch strings.ToLower(strings.TrimSpace(call.Status)) {
	case "completed", "success":
		call.Status = "success"
	case "failed", "error":
		call.Status = "error"
	default:
		call.Status = "incomplete"
		call.OutputJSON = ""
		call.ErrorJSON = ""
	}
	for i, prior := range *tools {
		if !sameInterruptedServerTool(prior, call) {
			continue
		}
		call.ToolCallID = textutil.FirstNonEmpty(call.ToolCallID, prior.ToolCallID)
		call.ProviderItemID = textutil.FirstNonEmpty(call.ProviderItemID, prior.ProviderItemID)
		call.ToolType = textutil.FirstNonEmpty(call.ToolType, prior.ToolType)
		call.ToolName = textutil.FirstNonEmpty(call.ToolName, prior.ToolName)
		call.ArgumentsJSON = textutil.FirstNonEmpty(call.ArgumentsJSON, prior.ArgumentsJSON)
		if call.Status == prior.Status {
			call.OutputJSON = textutil.FirstNonEmpty(call.OutputJSON, prior.OutputJSON)
			call.ErrorJSON = textutil.FirstNonEmpty(call.ErrorJSON, prior.ErrorJSON)
		} else if prior.Status == "error" || call.Status == "incomplete" {
			call.ArgumentsJSON = textutil.FirstNonEmpty(prior.ArgumentsJSON, call.ArgumentsJSON)
			call.Status = prior.Status
			call.OutputJSON = prior.OutputJSON
			call.ErrorJSON = prior.ErrorJSON
		}
		(*tools)[i] = call
		return
	}
	*tools = append(*tools, call)
}

func sameInterruptedServerTool(prior, current llm.ToolCall) bool {
	if prior.ToolCallID != "" && (prior.ToolCallID == current.ToolCallID || prior.ToolCallID == current.ProviderItemID) ||
		prior.ProviderItemID != "" && (prior.ProviderItemID == current.ProviderItemID || prior.ProviderItemID == current.ToolCallID) {
		return true
	}
	if (prior.ToolCallID != "" || prior.ProviderItemID != "") && (current.ToolCallID != "" || current.ProviderItemID != "") {
		return false
	}
	priorKind := serverToolTraceKey("", prior.ToolType, prior.ToolName)
	return priorKind != "" && priorKind == serverToolTraceKey("", current.ToolType, current.ToolName)
}

func (tools *interruptedServerTools) rows(output *llm.GenerateOutput, runID string) []model.ToolCall {
	if output != nil {
		for _, call := range output.ServerToolCalls {
			tools.observe(call)
		}
	}
	for i := range *tools {
		call := &(*tools)[i]
		call.ToolCallID = textutil.FirstNonEmpty(call.ToolCallID, call.ProviderItemID)
	}
	return upstreamServerToolCallRows(&llm.GenerateOutput{ServerToolCalls: *tools}, runID)
}
