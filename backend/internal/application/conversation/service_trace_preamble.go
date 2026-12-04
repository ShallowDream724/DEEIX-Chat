package conversation

import (
	"cmp"
	"slices"
	"strings"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/background"
)

const messageTraceTypeAssistantText = "assistant_text"

// Reserve a sequence number before the tool round. Stream clients already
// receive this text as deltas. The trace publishes it only after the reply
// succeeds and clears the output moderation barrier.
func (r *messageTraceRecorder) stageToolPreamble(markdown string) {
	if !r.enabled() || strings.TrimSpace(markdown) == "" {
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
