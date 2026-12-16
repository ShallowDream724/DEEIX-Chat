package llm

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"strings"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

type nativeProviderReplay struct {
	Adapter string           `json:"adapter"`
	Entries []map[string]any `json:"entries"`
}

func decodeNativeProviderJSON(raw []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return errors.New("unexpected data after the provider JSON value")
	}
	return nil
}

func encodeNativeProviderReplay(adapter string, entries []map[string]any) json.RawMessage {
	if len(entries) == 0 {
		return nil
	}
	raw, err := json.Marshal(nativeProviderReplay{Adapter: adapter, Entries: entries})
	if err != nil || len(raw) > maxUpstreamBodyBytes {
		return nil
	}
	return raw
}

type nativeProviderMessage struct {
	portllm.Message
	entries []map[string]any
}

// resolveNativeProviderMessages accepts a replayed model step only with all of
// its corresponding local tool results. It emits the results in call order.
// Source, history and tool-declaration checks belong to the conversation service.
func resolveNativeProviderMessages(messages []portllm.Message, adapter string,
	inspect func([]map[string]any) ([]portllm.ToolCall, bool),
) []nativeProviderMessage {
	return resolveNativeProviderMessagesWithCalls(messages, adapter, func(entries []map[string]any, _ []portllm.ToolCall) ([]portllm.ToolCall, bool) {
		return inspect(entries)
	})
}

func resolveNativeProviderMessagesWithCalls(messages []portllm.Message, adapter string,
	inspect func([]map[string]any, []portllm.ToolCall) ([]portllm.ToolCall, bool),
) []nativeProviderMessage {
	resolved := make([]nativeProviderMessage, 0, len(messages))
	for index := 0; index < len(messages); index++ {
		message := messages[index]
		if message.Role != "assistant" || len(message.NativeReplay) == 0 {
			resolved = append(resolved, nativeProviderMessage{Message: message})
			continue
		}
		var toolMessage portllm.Message
		if index+1 < len(messages) && messages[index+1].Role == "tool" {
			index++
			toolMessage = messages[index]
		}
		var replay nativeProviderReplay
		if decodeNativeProviderJSON(message.NativeReplay, &replay) == nil && replay.Adapter == adapter {
			if calls, ok := inspect(replay.Entries, message.ToolCalls); ok {
				if ordered, ok := orderNativeProviderResults(calls, toolMessage.ToolResults); ok {
					resolved = append(resolved, nativeProviderMessage{Message: message, entries: replay.Entries})
					if len(ordered) > 0 {
						toolMessage.ToolResults = ordered
						resolved = append(resolved, nativeProviderMessage{Message: toolMessage})
					}
					continue
				}
			}
		}
		message.ToolCalls = nil
		message.ProviderStateJSON = ""
		if strings.TrimSpace(message.Content) != "" || len(message.Parts) > 0 {
			resolved = append(resolved, nativeProviderMessage{Message: message})
		}
	}
	return resolved
}

func orderNativeProviderResults(calls []portllm.ToolCall, results []portllm.ToolResult) ([]portllm.ToolResult, bool) {
	if len(calls) != len(results) {
		return nil, false
	}
	byID := make(map[string]portllm.ToolResult, len(results))
	for _, result := range results {
		if result.ToolCallID == "" {
			continue
		}
		if _, duplicate := byID[result.ToolCallID]; duplicate {
			return nil, false
		}
		byID[result.ToolCallID] = result
	}
	ordered := make([]portllm.ToolResult, 0, len(results))
	for index, call := range calls {
		result := results[index]
		if call.ToolCallID != "" {
			var found bool
			result, found = byID[call.ToolCallID]
			if !found {
				return nil, false
			}
			delete(byID, call.ToolCallID)
		}
		if call.ToolName == "" || call.ToolName != result.ToolName || call.ToolCallID != result.ToolCallID {
			return nil, false
		}
		if strings.TrimSpace(result.OutputJSON) == "" && strings.TrimSpace(result.Error) == "" {
			return nil, false
		}
		ordered = append(ordered, result)
	}
	return ordered, true
}

func nativeReplayObjects(raw any) []map[string]any {
	items := asSlice(raw)
	objects := make([]map[string]any, 0, len(items))
	for _, item := range items {
		objects = append(objects, asMap(item))
	}
	return objects
}

type nativeReplayStreamEntry struct {
	object map[string]any
	args   strings.Builder
	closed bool
}

// Both block protocols delimit ordered, indexed objects with start and stop
// events. A skipped or unclosed object invalidates the entire replay step.
type nativeReplayStream struct {
	entries map[int]*nativeReplayStreamEntry
	invalid bool
}

func (s *nativeReplayStream) start(index int, raw any) {
	object := asMap(raw)
	if len(object) == 0 || s.entries[index] != nil {
		s.invalid = true
		return
	}
	if s.entries == nil {
		s.entries = make(map[int]*nativeReplayStreamEntry)
	}
	s.entries[index] = &nativeReplayStreamEntry{object: cloneMap(object)}
}

func (s *nativeReplayStream) active(index int) *nativeReplayStreamEntry {
	entry := s.entries[index]
	if entry == nil || entry.closed {
		s.invalid = true
		return nil
	}
	return entry
}

func (s *nativeReplayStream) ordered() []map[string]any {
	if s.invalid {
		return nil
	}
	entries := make([]map[string]any, len(s.entries))
	for index := range entries {
		entry := s.entries[index]
		if entry == nil || !entry.closed {
			return nil
		}
		entries[index] = entry.object
	}
	return entries
}

func nativeReplayIndex(raw any) (int, bool) {
	index, err := strconv.Atoi(getString(raw))
	return index, err == nil && index >= 0
}

func (entry *nativeReplayStreamEntry) stop(argsField string) bool {
	entry.closed = true
	if entry.args.Len() == 0 {
		return true
	}
	var args map[string]any
	if err := decodeNativeProviderJSON([]byte(entry.args.String()), &args); err != nil || args == nil {
		return false
	}
	entry.object[argsField] = args
	return true
}
