package conversation

import (
	"context"
	"encoding/json"
	"strings"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
)

func canContinueAssistant(m model.Message) bool {
	return m.Role == "assistant" && (m.Status == "interrupted" || m.Status == "canceled")
}

// Only an explicit child on this branch opts a stopped reply back into history.
func isContinuedAssistant(path []model.Message, i int) bool {
	if i < 0 || i+1 >= len(path) || !canContinueAssistant(path[i]) {
		return false
	}
	child := path[i+1]
	return child.Role == "user" && child.BranchReason == "continue" &&
		child.ParentMessageID != nil && *child.ParentMessageID == path[i].ID
}

type messageContinuation struct {
	targets             map[uint]string // assistant ID -> run ID
	calls               []model.ToolCall
	lookupCompletedTool continuationToolLookup
}

// Follow consecutive "continue" edges only. A retry of a continuation reuses
// its user node, so it sees the original work but never its sibling's calls.
func (s *Service) loadContinuation(ctx context.Context, path []model.Message) (messageContinuation, error) {
	var result messageContinuation
	if len(path) == 0 || path[len(path)-1].Role != "user" || path[len(path)-1].BranchReason != "continue" {
		return result, nil
	}
	user := path[len(path)-1]
	if !isContinuedAssistant(path, len(path)-2) {
		return result, ErrInvalidMessageBranch
	}
	targets := make(map[uint]string)
	var ids []uint
	for i := len(path) - 2; isContinuedAssistant(path, i); i -= 2 {
		item := path[i]
		targets[item.ID] = item.RunID
		ids = append(ids, item.ID)
		if i == 0 || item.ParentMessageID == nil || *item.ParentMessageID != path[i-1].ID {
			break
		}
	}
	result.targets = targets
	ownsCall := func(call model.ToolCall) bool {
		run := targets[call.MessageID]
		return run != "" && run == call.RunID
	}
	// Summaries cover transcript text. They do not contain the execution log.
	scope := repository.HistoricalMessageScope{ConversationID: user.ConversationID, UserID: user.UserID, LeafMessageID: user.ID}
	result.lookupCompletedTool = func(ctx context.Context, serverID uint, toolName, canonicalInput string) (*model.ToolCall, error) {
		call, err := s.repo.FindCompletedContinuationToolCall(ctx, scope, ids, serverID, toolName, canonicalInput)
		if err != nil || call == nil || !ownsCall(*call) {
			return nil, err
		}
		return call, nil
	}
	calls, err := s.repo.ListContinuationToolCalls(ctx, scope, ids)
	if err != nil {
		return messageContinuation{}, err
	}
	for _, call := range calls {
		if ownsCall(call) {
			result.calls = append(result.calls, call)
		}
	}
	return result, nil
}

func (c messageContinuation) withoutRepeatedArtifacts(items []model.ContextArtifact) []model.ContextArtifact {
	filtered := make([]model.ContextArtifact, 0, len(items))
	for _, item := range items {
		if _, resumed := c.targets[item.MessageID]; resumed && item.SourceType == "tool_call" {
			continue
		}
		filtered = append(filtered, item)
	}
	return filtered
}

func completedToolCall(row model.ToolCall) bool {
	switch row.Status {
	case "completed", "success", "reused":
		return true
	}
	return false
}

// Some native adapters return a full signed call as "output". Keep actual
// result data separate from the provider's executable envelope. A local MCP
// result is already the tool's payload and can have arbitrary business keys.
func portableToolOutput(row model.ToolCall) string {
	value := strings.TrimSpace(row.OutputJSON)
	if value == "" || row.OutputOmitted || !completedToolCall(row) {
		return ""
	}
	if row.MCPServerID == 0 && toolContextArtifactKind(row) == model.ContextArtifactNativeTool {
		value = nativeResultData(value)
	}
	return modelToolOutputForModel(value)
}

func nativeResultData(value string) string {
	if !strings.HasPrefix(value, "{") && !strings.HasPrefix(value, "[") {
		return value
	}
	var data any
	decoder := json.NewDecoder(strings.NewReader(value))
	decoder.UseNumber()
	if decoder.Decode(&data) != nil || decoder.InputOffset() != int64(len(value)) {
		return ""
	}
	data, changed := projectNativeResult(data)
	if data == nil {
		return ""
	}
	if !changed {
		return value
	}
	encoded, err := json.Marshal(data)
	if err != nil || string(encoded) == "{}" || string(encoded) == "[]" {
		return ""
	}
	return string(encoded)
}

func projectNativeResult(data any) (any, bool) {
	changed := false
	switch item := data.(type) {
	case map[string]any:
		// Native adapters can put whole calls in output, including signed web
		// operations. The action describes a request and can only supply data
		// from its explicit result fields.
		kind, _ := item["type"].(string)
		action, _ := item["action"].(map[string]any)
		if kind != "" && (strings.HasSuffix(kind, "_call") || strings.HasPrefix(kind, "deepseek_") ||
			kind == "server_tool_use" || kind == "web_fetch_result" ||
			action != nil && (kind == "web_search" || kind == "web_fetch" || item["id"] != nil) ||
			item["signature"] != nil && item["id"] != nil) {
			result := make(map[string]any)
			for _, key := range []string{"output", "outputs", "result", "results", "search_results", "sources", "citations", "content", "data", "text"} {
				if v := item[key]; v != nil {
					result[key] = v
				} else if v := action[key]; v != nil {
					result[key] = v
				}
			}
			if len(result) == 0 {
				return nil, true
			}
			item, changed = result, true
		}
		if _, hasArguments := item["arguments"]; hasArguments {
			delete(item, "name")
			delete(item, "tool_name")
		}
		for key, child := range item {
			switch key {
			case "arguments", "signature", "thought_signature", "encrypted_content", "reasoning_content", "call_id", "tool_call_id", "tool_use_id", "container_id", "item_id", "file_id", "response_id":
				delete(item, key)
				changed = true
			default:
				result, projected := projectNativeResult(child)
				if projected && result == nil {
					delete(item, key)
				} else if projected {
					item[key] = result
				}
				changed = changed || projected
			}
		}
		if changed && len(item) == 0 {
			return nil, true
		}
		return item, changed
	case []any:
		result := item[:0]
		for _, child := range item {
			value, projected := projectNativeResult(child)
			if !projected || value != nil {
				result = append(result, value)
			}
			changed = changed || projected
		}
		if changed && len(result) == 0 {
			return nil, true
		}
		return result, changed
	}
	return data, changed
}

// Only an exact match with the currently enabled MCP server can reuse a result.
func (c messageContinuation) toolLedger() *toolExecutionLedger {
	ledger := newToolExecutionLedger()
	ledger.lookupCompletedTool = c.lookupCompletedTool
	return ledger
}

// After attachment placement an interrupted tool-only assistant may have no
// portable content. Remove it before merging users for alternating-role APIs.
func dropEmptyAssistantTurns(history []llm.Message) []llm.Message {
	result := history[:0]
	for _, m := range history {
		if m.Role == "assistant" && strings.TrimSpace(m.Content) == "" && len(m.Parts) == 0 &&
			m.ProviderStateJSON == "" && m.ReasoningContent == "" && len(m.ToolCalls) == 0 && len(m.ToolResults) == 0 &&
			m.ReplaySourceID == 0 && len(m.NativeReplay) == 0 {
			continue
		}
		result = append(result, m)
	}
	return result
}
