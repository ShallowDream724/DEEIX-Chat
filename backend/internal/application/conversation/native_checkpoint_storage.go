package conversation

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/pkg/secretbox"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/background"
	"go.uber.org/zap"
)

const (
	replayManifestPrefix   = repository.AssistantReplayManifestPrefix
	maxReplayManifestBytes = repository.MaxAssistantReplayManifestBytes
	replayReadPageSize     = 256
)

type nativeCheckpointStorage struct {
	Steps       int
	PlainBytes  int
	CipherBytes int
	disabled    bool
}

type nativeReplayManifest struct {
	Binding  channel.RouteBinding
	Endpoint string
	Model    string
	Prefix   string
	nativeCheckpointStorage
}

func isNativeCheckpointState(state string) bool {
	return strings.HasPrefix(state, checkpointPrefix) || strings.HasPrefix(state, replayManifestPrefix)
}

func nativeManifestBinding(m model.Message) string {
	return fmt.Sprintf("chat.replay.2/manifest/%d/%d/%d/%s", m.UserID, m.ConversationID, m.ID, m.RunID)
}

func nativeStepBinding(m model.Message, index int) string {
	return fmt.Sprintf("chat.replay.2/step/%d/%d/%d/%d/%s", m.UserID, m.ConversationID, m.ID, index, m.RunID)
}

func (cp *nativeCheckpoint) sealNext(cfg config.Config, m model.Message) (string, *repository.AssistantReplayAppend, nativeCheckpointStorage) {
	if cp == nil || cp.stored.disabled || cp.Prefix == "" || m.ID == 0 || m.UserID == 0 || m.ConversationID == 0 || m.RunID == "" {
		return "", nil, nativeCheckpointStorage{}
	}
	index := cp.stored.Steps
	if len(cp.Steps) != index+1 || index >= repository.MaxAssistantReplayStepCount {
		return "", nil, nativeCheckpointStorage{}
	}
	step := cp.Steps[index]
	if index == 0 {
		step.Dynamic = cp.Dynamic
	}
	payload, err := json.Marshal(step)
	if err != nil || cp.stored.PlainBytes+len(payload) > maxCheckpointBytes {
		return "", nil, nativeCheckpointStorage{}
	}
	keys, err := cfg.Keyring()
	if err != nil {
		return "", nil, nativeCheckpointStorage{}
	}
	ciphertext, err := keys.EncryptStringBound(string(payload), nativeStepBinding(m, index))
	if err != nil || cp.stored.CipherBytes+len(ciphertext) > repository.MaxAssistantReplayCipherBytes {
		return "", nil, nativeCheckpointStorage{}
	}
	stored := nativeCheckpointStorage{Steps: index + 1, PlainBytes: cp.stored.PlainBytes + len(payload), CipherBytes: cp.stored.CipherBytes + len(ciphertext)}
	manifest := nativeReplayManifest{Binding: cp.Binding, Endpoint: cp.Endpoint, Model: cp.Model, Prefix: cp.Prefix, nativeCheckpointStorage: stored}
	encoded, err := json.Marshal(manifest)
	if err != nil {
		return "", nil, nativeCheckpointStorage{}
	}
	sealed, err := keys.EncryptStringBound(string(encoded), nativeManifestBinding(m))
	if err != nil || len(replayManifestPrefix)+len(sealed)+2 > maxReplayManifestBytes {
		return "", nil, nativeCheckpointStorage{}
	}
	return replayManifestPrefix + sealed + `"}`, &repository.AssistantReplayAppend{
		UserID: m.UserID, ConversationID: m.ConversationID, MessageID: m.ID, RunID: m.RunID,
		PreviousManifest: m.ProviderStateJSON, StepIndex: index, Ciphertext: ciphertext,
	}, stored
}

func readNativeManifest(keys *secretbox.Keyring, m model.Message) *nativeReplayManifest {
	if m.Role != "assistant" || m.EditedAt != nil || m.RunID == "" ||
		(m.Status != "success" && !canContinueAssistant(m)) || len(m.ProviderStateJSON) > maxReplayManifestBytes {
		return nil
	}
	sealed, ok := strings.CutPrefix(m.ProviderStateJSON, replayManifestPrefix)
	if !ok {
		return nil
	}
	sealed, ok = strings.CutSuffix(sealed, `"}`)
	if !ok {
		return nil
	}
	data, err := keys.DecryptStringBound(sealed, nativeManifestBinding(m))
	if err != nil {
		return nil
	}
	var manifest nativeReplayManifest
	if json.Unmarshal([]byte(data), &manifest) != nil || manifest.Prefix == "" ||
		manifest.Steps <= 0 || manifest.Steps > repository.MaxAssistantReplayStepCount ||
		manifest.PlainBytes <= 0 || manifest.PlainBytes > maxCheckpointBytes ||
		manifest.CipherBytes <= 0 || manifest.CipherBytes > repository.MaxAssistantReplayCipherBytes {
		return nil
	}
	return &manifest
}

func readNativeBinding(cfg config.Config, m model.Message) *channel.RouteBinding {
	if strings.HasPrefix(m.ProviderStateJSON, replayManifestPrefix) {
		keys, err := cfg.Keyring()
		if err != nil {
			return nil
		}
		if manifest := readNativeManifest(keys, m); manifest != nil {
			return &manifest.Binding
		}
	} else if cp := readNativeCheckpoint(cfg, m); cp != nil {
		return &cp.Binding
	}
	return nil
}

type checkpointWriter interface {
	SaveAssistantCheckpoint(context.Context, repository.AssistantReplayAppend, string) error
	ClearAssistantCheckpoint(context.Context, model.Message) error
}

// Persist a paired step before the next call. Only acknowledge a manifest after commit.
func (s *Service) saveNativeStep(ctx context.Context, m *model.Message, cfg config.Config, cp *nativeCheckpoint) {
	writer, ok := s.repo.(checkpointWriter)
	if !ok {
		if cp != nil {
			cp.stored.disabled = true
		}
		return
	}
	state, step, stored := cp.sealNext(cfg, *m)
	if step == nil && m.ProviderStateJSON == "" {
		if cp != nil {
			cp.stored.disabled = true
		}
		return
	}
	saveCtx, cancel := background.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if step != nil {
		if err := writer.SaveAssistantCheckpoint(saveCtx, *step, state); err == nil {
			m.ProviderStateJSON, cp.stored = state, stored
			return
		} else if s.logger != nil {
			s.logger.Warn("chat_checkpoint_write_failed", zap.Uint("message_id", m.ID), zap.Error(err))
		}
	}
	if cp != nil {
		cp.stored.disabled = true
	}
	if err := writer.ClearAssistantCheckpoint(saveCtx, *m); err != nil && s.logger != nil {
		s.logger.Warn("chat_checkpoint_clear_failed", zap.Uint("message_id", m.ID), zap.Error(err))
	}
	m.ProviderStateJSON = ""
}

type checkpointReader interface {
	ListAssistantReplaySteps(context.Context, uint, uint, []uint, int) ([]repository.AssistantReplayStep, error)
}

type nativeReplayCandidate struct {
	message  model.Message
	manifest *nativeReplayManifest
}

// Read only complete turns whose authenticated sizes fit the replay budget.
// Step rows are fetched in batches and decrypted with their exact owner and index.
func (s *Service) loadNativeCheckpoints(ctx context.Context, cfg config.Config, messages []model.Message) map[uint]*nativeCheckpoint {
	keys, err := cfg.Keyring()
	if err != nil {
		return nil
	}
	reader, _ := s.repo.(checkpointReader)
	checkpoints := make(map[uint]*nativeCheckpoint)
	var candidates []nativeReplayCandidate
	budget := maxReplayHistoryBytes
	for i := len(messages) - 1; i >= 0 && budget > 0; i-- {
		m := messages[i]
		if m.Status != "success" && !isContinuedAssistant(messages, i) {
			continue
		}
		if strings.HasPrefix(m.ProviderStateJSON, checkpointPrefix) {
			size := len(m.ProviderStateJSON)
			if size <= budget {
				budget -= size
				if cp := readNativeCheckpoint(cfg, m); cp != nil {
					checkpoints[m.ID] = cp
				}
			}
			continue
		}
		if reader == nil || !strings.HasPrefix(m.ProviderStateJSON, replayManifestPrefix) {
			continue
		}
		manifest := readNativeManifest(keys, m)
		if manifest != nil && manifest.CipherBytes+len(m.ProviderStateJSON) <= budget {
			budget -= manifest.CipherBytes + len(m.ProviderStateJSON)
			candidates = append(candidates, nativeReplayCandidate{message: m, manifest: manifest})
		}
	}
	for len(candidates) > 0 {
		owner := candidates[0].message
		end, limit := 0, 0
		ids := make([]uint, 0, min(len(candidates), replayReadPageSize))
		for end < len(candidates) && end < replayReadPageSize {
			item := candidates[end]
			if item.message.UserID != owner.UserID || item.message.ConversationID != owner.ConversationID {
				break
			}
			ids = append(ids, item.message.ID)
			limit += item.manifest.CipherBytes
			end++
		}
		rows, err := reader.ListAssistantReplaySteps(ctx, owner.UserID, owner.ConversationID, ids, limit)
		byMessage := make(map[uint][]repository.AssistantReplayStep, len(ids))
		if err == nil {
			for _, row := range rows {
				byMessage[row.MessageID] = append(byMessage[row.MessageID], row)
			}
			for _, item := range candidates[:end] {
				if cp := item.open(keys, byMessage[item.message.ID]); cp != nil {
					checkpoints[item.message.ID] = cp
				}
			}
		}
		candidates = candidates[end:]
	}
	return checkpoints
}

func (item nativeReplayCandidate) open(keys *secretbox.Keyring, rows []repository.AssistantReplayStep) *nativeCheckpoint {
	manifest := item.manifest
	if len(rows) != manifest.Steps {
		return nil
	}
	cp := &nativeCheckpoint{Binding: manifest.Binding, Endpoint: manifest.Endpoint, Model: manifest.Model, Prefix: manifest.Prefix,
		Steps: make([]nativeStep, 0, len(rows))}
	var plainBytes, cipherBytes int
	for i, row := range rows {
		cipherBytes += len(row.Ciphertext)
		if row.StepIndex != i || cipherBytes > manifest.CipherBytes {
			return nil
		}
		data, err := keys.DecryptStringBound(row.Ciphertext, nativeStepBinding(item.message, i))
		plainBytes += len(data)
		if err != nil || plainBytes > manifest.PlainBytes {
			return nil
		}
		var step nativeStep
		if json.Unmarshal([]byte(data), &step) != nil {
			return nil
		}
		cp.Steps = append(cp.Steps, step)
	}
	if cipherBytes != manifest.CipherBytes || plainBytes != manifest.PlainBytes {
		return nil
	}
	return cp
}
