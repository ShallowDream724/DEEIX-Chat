package conversation

import (
	"cmp"
	"slices"
	"strings"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/background"
)

const messageTraceTypeAssistantText = "assistant_text"

// streamedToolPreambles identifies drafts already staged when the provider's
// snapshot arrives. Repeated commentary without a tool ID is counted by text.
type streamedToolPreambles struct {
	tools      map[string]bool
	commentary map[string]int
}

func (p *streamedToolPreambles) stage(recorder *messageTraceRecorder, event llm.GenerateStreamEvent) {
	if strings.TrimSpace(event.ToolPreamble) == "" {
		return
	}
	recorder.stageToolPreamble(visibleToolPreamble(event.ToolPreamble, event.ContentNormalized))
	if event.ServerToolCall != nil && event.ServerToolCall.ToolCallID != "" {
		if p.tools == nil {
			p.tools = make(map[string]bool)
		}
		p.tools[event.ServerToolCall.ToolCallID] = true
		return
	}
	if p.commentary == nil {
		p.commentary = make(map[string]int)
	}
	p.commentary[event.ToolPreamble]++
}

func (p *streamedToolPreambles) alreadyStaged(order []llm.ProcessItemReference, index int) bool {
	if p == nil {
		return false
	}
	if index+1 < len(order) && p.tools[order[index+1].ToolCallID] {
		delete(p.tools, order[index+1].ToolCallID)
		return true
	}
	text := order[index].AssistantText
	if p.commentary[text] > 0 {
		p.commentary[text]--
		return true
	}
	return false
}

// Reserve a sequence number before the tool round. Stream clients already
// receive this text as deltas. The trace publishes it only after the reply
// succeeds and clears the output moderation barrier.
func (r *messageTraceRecorder) stageToolPreamble(markdown string) {
	if !r.enabled() || r.cameraPublicOnly || strings.TrimSpace(markdown) == "" {
		return
	}
	r.completeTools()
	draft := r.newTraceDraft(messageTraceTypeAssistantText, messageTraceTypeAssistantText, "", 0, messageTraceTypeAssistantText, "", "")
	draft.contentMarkdown = markdown
	r.toolPreambles = append(r.toolPreambles, draft)
}

func (r *messageTraceRecorder) toolPreambleText() string {
	if r == nil {
		return ""
	}
	var text strings.Builder
	for _, draft := range r.toolPreambles {
		if text.Len() > 0 {
			text.WriteString("\n\n")
		}
		text.WriteString(draft.contentMarkdown)
	}
	return text.String()
}

func (r *messageTraceRecorder) publishToolPreambles(message *model.Message) {
	if !r.enabled() || message.Status != "success" || len(r.toolPreambles) == 0 {
		return
	}
	for _, draft := range r.toolPreambles {
		r.completeDraft(draft)
	}
	r.toolPreambles = nil
	slices.SortFunc(r.events, func(a, b model.MessageTraceEvent) int { return cmp.Compare(a.Seq, b.Seq) })
	r.attachToMessage(message)
	ctx, cancel := background.WithTimeout(r.ctx, tracePersistenceDrainTimeout)
	defer cancel()
	r.waitForPendingPersistence(ctx)
}
