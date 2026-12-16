package conversation

import (
	"context"
	"strings"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"go.uber.org/zap"
)

// Only retained assistant turns with reusable provider data need a lookup.
// Resolve once per send, then match again for each route attempt.
func (s *Service) historyRunOrigins(ctx context.Context, userID, conversationID uint, messages []model.Message) map[string]model.Run {
	var ids []string
	for _, m := range messages {
		if m.Role == "assistant" && m.Status == "success" && m.RunID != "" && !isNativeCheckpointState(m.ProviderStateJSON) && (m.ProviderStateJSON != "" || m.ReasoningContent != "") {
			ids = append(ids, m.RunID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	runs, err := s.repo.ListConversationRunsByRunIDs(ctx, userID, conversationID, ids)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("history_run_origins_unavailable", zap.Uint("conversation_id", conversationID), zap.Error(err))
		}
		return nil
	}
	result := make(map[string]model.Run, len(runs))
	for _, run := range runs {
		result[run.RunID] = run
	}
	return result
}

func sameHistoryRoute(run model.Run, route *channel.ResolvedRoute) bool {
	if route == nil || run.ProviderProtocol == "" || run.ProviderProtocol != route.Protocol ||
		run.UpstreamModelName == "" || run.UpstreamModelName != route.UpstreamModel ||
		run.UpstreamID != route.UpstreamID || run.UpstreamModelID != route.UpstreamModelID {
		return false
	}
	if route.UpstreamID == 0 {
		// Personal routes have no platform upstream ID. Their public reference
		// includes the user's provider ID and distinguishes identical model names.
		return route.UntrustedEndpoint && strings.HasPrefix(route.PlatformModelName, "personal:") && run.PlatformModelName == route.PlatformModelName
	}
	return run.RoutedBindingCode == route.BindingCode
}

// An interrupted trace may contain partial or multiple reasoning segments.
// It cannot be replayed as one complete provider turn, even on the same route.
func historyForRoute(messages []model.Message, origins map[string]model.Run, route *channel.ResolvedRoute) []model.Message {
	var filtered []model.Message
	edited := false
	for i, m := range messages {
		edited = edited || m.EditedAt != nil
		if m.ProviderStateJSON == "" && m.ReasoningContent == "" {
			continue
		}
		if !edited && !isNativeCheckpointState(m.ProviderStateJSON) && m.Role == "assistant" && m.Status == "success" && sameHistoryRoute(origins[m.RunID], route) && !containsRemoteHandle([]byte(m.ProviderStateJSON)) {
			continue
		}
		if filtered == nil {
			filtered = append([]model.Message(nil), messages...)
		}
		filtered[i].ProviderStateJSON = ""
		filtered[i].ReasoningContent = ""
	}
	if filtered != nil {
		return filtered
	}
	return messages
}
