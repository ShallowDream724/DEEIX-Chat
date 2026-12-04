package speech

import (
	"context"
	"errors"
	"io"
	"time"
)

var (
	ErrUnavailable             = errors.New("speech provider unavailable")
	ErrInvalid                 = errors.New("invalid speech request")
	ErrForbidden               = errors.New("speech access denied")
	ErrNotFound                = errors.New("speech resource not found")
	ErrLimited                 = errors.New("speech capacity exceeded")
	ErrUncertain               = errors.New("speech upstream outcome uncertain")
	ErrConflict                = errors.New("speech request identity conflict")
	ErrBackpressure            = errors.New("speech audio buffer full")
	ErrExpired                 = errors.New("speech audio expired")
	ErrRejected                = errors.New("speech request rejected before audio was returned")
	ErrProviderChanged         = errors.New("administrator selected a different speech input provider")
	ErrTTSConfigurationChanged = errors.New("reply speech configuration changed")
	ErrDurationLimit           = errors.New("speech recording exceeds its duration and encoding tail allowance")
)

type Voice struct {
	ID          string
	Name        string
	Description string
	Languages   []string
}
type VoiceCatalog interface {
	SearchVoices(context.Context, string) ([]Voice, error)
}

const MaxVoiceQueryRunes = 80

type Capability struct {
	ID                    string
	Name                  string
	Model                 string
	ConfigurationVersion  string
	Streaming             bool
	SupportsProviderReady bool
	Formats               []string
	SampleRate            int
	// AndroidTransport is explicit for WeType and Doubao: "direct" for free
	// input, "relay" for metered input. Other providers omit it.
	AndroidTransport      string
	MaxDurationMS         int64
	MaxBytes              int64
	Voices                []Voice
	DefaultVoice          string
	SupportsVoiceSearch   bool
	Speeds                []Voice
	DefaultSpeed          string
	SupportsStyle         bool
	DefaultStyle          string
	MaxStyleCharacters    int64
	MaxWeightedCharacters int64
	MaxTextBytes          int64
}
type Transcript struct {
	UpstreamRequestID string
	SessionID         string
	Text              string
	DurationMS        int64
	Sequence          int64
	Final             bool
}
type Event struct {
	Type      string
	SessionID string
	Sequence  int64
	Text      string
	Final     bool
	Code      string
	Message   string
}
type Audio struct {
	Bytes      []byte
	Format     string
	DurationMS int64
}
type StreamRequest struct {
	UserID     uint
	SessionID  string
	Format     string
	SampleRate int
	OnReady    func() error
}
type Synthesis struct {
	Text   string
	Voice  string
	Format string
	Speed  string
	Style  string
}

// SynthesisMetadataSource is optionally implemented by the audio reader. The
// final metadata is available after consuming the stream, including on failure.
type SynthesisMetadataSource interface {
	Metadata() SynthesisMetadata
}

type SynthesisMetadata struct {
	RequestID string
	Usage     *TokenUsage
}

type TokenUsage struct {
	PromptTokens     int64
	CompletionTokens int64
	TotalTokens      int64
}

type Provider interface {
	ASRCapability() *Capability
	TTSCapability() *Capability
	Transcribe(context.Context, Audio) (Transcript, error)
	Stream(context.Context, StreamRequest, <-chan []byte, func(Event) error) (Transcript, error)
	Synthesize(context.Context, Synthesis) (io.ReadCloser, string, error)
}

// Access is reserved before an upstream request. Units are milliseconds for ASR
// and weighted characters for TTS; they never represent language-model tokens.
type Access struct {
	UserID      uint
	OperationID string
	Operation   string
	Provider    string
	Units       int64
}
type BillingTicket struct {
	Reference string
	Snapshot  []byte
}
type Usage struct {
	Access
	Ticket            BillingTicket
	ActualUnits       int64
	Status            string
	UpstreamRequestID string
}
type Authorizer interface {
	Authorize(context.Context, Access) (BillingTicket, error)
}
type Meter interface {
	Record(context.Context, Usage) error
}
type Record struct {
	UpstreamRequestID string
	UpstreamUsage     *TokenUsage
	ID                string
	OperationID       string
	UserID            uint
	Provider          string
	Operation         string
	Status            string
	ContentType       string
	Text              string
	DurationMS        int64
	Units             int64
	Bytes             int64
	CreatedAt         time.Time
	Error             string
	Ticket            BillingTicket
	ReferenceID       string
	Fingerprint       string
}

// Store persists accepted/uncertain states as well as complete results, so a
// process restart cannot silently resubmit an accepted paid synthesis.
type Store interface {
	Get(context.Context, string) (Record, error)
	Put(context.Context, Record) error
	CreateAudio(context.Context, string) (io.WriteCloser, error)
	OpenAudio(context.Context, string) (io.ReadCloser, error)
	DeleteAudio(context.Context, string) error
}
