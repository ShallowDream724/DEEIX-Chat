package repository

const (
	AssistantReplayV1Prefix         = `{"deeix_replay_v1":"`
	AssistantReplayManifestPrefix   = `{"deeix_replay_v2":"`
	MaxAssistantReplayManifestBytes = 4 << 10
	MaxAssistantReplayStepCount     = 32
	MaxAssistantReplayCipherBytes   = 12 << 20
	MaxAssistantReplayReadBytes     = 32 << 20
)

// AssistantReplayAppend is an opaque step committed together with its new manifest.
type AssistantReplayAppend struct {
	UserID, ConversationID, MessageID uint
	RunID                             string
	PreviousManifest                  string
	StepIndex                         int
	Ciphertext                        string
}

type AssistantReplayStep struct {
	MessageID  uint
	StepIndex  int
	Ciphertext string
}
