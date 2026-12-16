package llm

import (
	"strings"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

type responsesTextPosition struct {
	itemID       string
	outputIndex  int64
	contentIndex int64
}

type responsesStreamText struct {
	completedReplayItems map[int64]map[string]any
	replayItemCount      int64
	parts                map[responsesTextPosition]string
	foldedItems          map[string]bool
	nextOutputIndex      int64
	commentary           *responsesTextPosition
	finalItems           map[string]bool
}

func responsesOutputIndex(event map[string]any) int64 {
	if _, ok := event["output_index"]; ok {
		return toInt64(event["output_index"])
	}
	return -1
}

func (s *responsesStreamText) isFolded(itemID string, outputIndex int64) bool {
	return s.foldedItems[itemID] || (outputIndex >= 0 && outputIndex < s.nextOutputIndex)
}

func (s *responsesStreamText) emitText(result *portllm.GenerateOutput, parsed map[string]any, text string, done bool, onEvent func(portllm.GenerateStreamEvent) error) error {
	position := responsesTextPosition{getString(parsed["item_id"]), responsesOutputIndex(parsed), toInt64(parsed["content_index"])}
	return s.emitPart(result, position, text, done, onEvent)
}

func (s *responsesStreamText) emitPart(result *portllm.GenerateOutput, position responsesTextPosition, text string, snapshot bool, onEvent func(portllm.GenerateStreamEvent) error) error {
	if text == "" || s.isFolded(position.itemID, position.outputIndex) {
		return nil
	}
	previous := s.parts[position]
	if snapshot {
		var ok bool
		text, ok = strings.CutPrefix(text, previous)
		if !ok || text == "" {
			return nil
		}
	}
	if s.parts == nil {
		s.parts = make(map[responsesTextPosition]string)
	}
	s.parts[position] = previous + text
	result.Text += text
	isFinal := position.itemID != "" && s.finalItems[position.itemID] && !result.ResponseRefused
	if isFinal {
		result.FinalAnswer += text
	}
	if onEvent != nil {
		return onEvent(portllm.GenerateStreamEvent{Delta: text, ResponseID: result.ResponseID, FinalAnswer: isFinal})
	}
	return nil
}

func (s *responsesStreamText) observeMessage(result *portllm.GenerateOutput, item map[string]any, index int64, done bool, onEvent func(portllm.GenerateStreamEvent) error) error {
	if getString(item["type"]) != "message" {
		return nil
	}
	position := responsesTextPosition{itemID: getString(item["id"]), outputIndex: index}
	if s.isFolded(position.itemID, index) {
		return nil
	}
	if s.commentary != nil && *s.commentary != position {
		if err := s.emitCommentary(result, onEvent); err != nil {
			return err
		}
	}
	if getString(item["phase"]) == "commentary" {
		s.commentary = &position
	}
	if getString(item["phase"]) == "final_answer" && position.itemID != "" {
		if s.finalItems == nil {
			s.finalItems = make(map[string]bool)
		}
		s.finalItems[position.itemID] = true
	}
	if !done {
		return nil
	}
	for contentIndex, raw := range asSlice(item["content"]) {
		if getString(asMap(raw)["type"]) == "refusal" {
			result.ResponseRefused = true
		}
		position.contentIndex = int64(contentIndex)
		if err := s.emitPart(result, position, responsesMessagePartText(raw), true, onEvent); err != nil {
			return err
		}
	}
	if s.commentary != nil {
		return s.emitCommentary(result, onEvent)
	}
	return nil
}

func (s *responsesStreamText) emitCommentary(result *portllm.GenerateOutput, onEvent func(portllm.GenerateStreamEvent) error) error {
	text := s.fold(result, "", s.commentary.outputIndex+1)
	if text != "" && onEvent != nil {
		return onEvent(portllm.GenerateStreamEvent{ToolPreamble: text, ResponseID: result.ResponseID})
	}
	return nil
}

func (s *responsesStreamText) emitServerTool(result *portllm.GenerateOutput, call portllm.ToolCall, index int64, onEvent func(portllm.GenerateStreamEvent) error) error {
	toolCount := len(result.ServerToolCalls)
	call = appendResponsesServerToolCall(result, call)
	var preamble string
	if len(result.ServerToolCalls) > toolCount {
		preamble = s.fold(result, call.ToolCallID, index+1)
	}
	if onEvent != nil {
		return onEvent(portllm.GenerateStreamEvent{ToolPreamble: preamble, ServerToolCall: &call, ResponseID: result.ResponseID})
	}
	return nil
}

func (s *responsesStreamText) fold(result *portllm.GenerateOutput, toolID string, nextIndex int64) string {
	if s.foldedItems == nil {
		s.foldedItems = make(map[string]bool)
	}
	for part := range s.parts {
		if part.itemID != "" {
			s.foldedItems[part.itemID] = true
		}
	}
	if s.commentary != nil && s.commentary.itemID != "" {
		s.foldedItems[s.commentary.itemID] = true
	}
	s.parts = nil
	s.commentary = nil
	s.nextOutputIndex = max(s.nextOutputIndex, nextIndex)
	return foldNativeToolPreamble(result, toolID)
}
