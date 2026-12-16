package conversation

import (
	"sort"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

// Only the scope of a turn-local retrieval is durable. Do not copy recalled
// documents, user memories or live UI state into future transcript messages.
// A change of access, memory version, snapshot or component state invalidates
// a dependent native step even if the visible question has not changed.
type nativeDynamicContext struct {
	Scope string
}

func replaySourceScope(files []model.FileObject, memoryVersion string, input userContextInput) nativeDynamicContext {
	versions := make([]string, len(files))
	for i, file := range files {
		versions[i] = file.FileID + "/" + file.SHA256
	}
	sort.Strings(versions)
	return nativeDynamicContext{Scope: contextObservationHash([]any{versions, memoryVersion, input.Snapshot, input.UIStates})}
}

func replayDynamicContext(messages []llm.Message, scope nativeDynamicContext) *nativeDynamicContext {
	i := lastUserMessageIndex(messages)
	if i < 0 {
		return nil
	}
	for _, p := range messages[i].Parts {
		if p.Dynamic {
			return &scope
		}
	}
	return nil
}
