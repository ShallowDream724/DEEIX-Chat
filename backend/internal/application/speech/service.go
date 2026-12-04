package speech

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	"github.com/google/uuid"
)

type Config struct {
	SelectedInputProvider  string
	SelectedTTSProvider    string
	AutoReadRepliesDefault bool
	CapabilitySigningKey   string
	MaxRecordingSeconds    int
	MaxConcurrentPerUser   int
	MaxConcurrent          int
	MaxAudioBytes          int64
	ChargeASR              bool
}

const APIBasePath = "/api/v1"

// AndroidTransportDirect tells an Android client to reach the provider itself.
const AndroidTransportDirect = "direct"

func androidInputTransport(provider string, chargeASR bool) string {
	if provider != "wetype" && provider != "doubao-ime" {
		return ""
	}
	if chargeASR {
		return "relay"
	}
	return AndroidTransportDirect
}

type Service struct {
	cfg       func() Config
	providers map[string]domain.Provider
	policy    domain.Authorizer
	meter     domain.Meter
	store     domain.Store
	mu        sync.Mutex
	synthMu   sync.Mutex
	active    map[uint]int
	total     int
	sessions  map[string]*session
	asrClaims map[string]struct{}
	jobs      map[string]*job
	ctx       context.Context
	cancel    context.CancelFunc
	closed    bool
	wg        sync.WaitGroup
	closeOnce sync.Once
	closeErr  error
}
type session struct {
	user               uint
	input              SessionInput
	expires            time.Time
	claimed            bool
	release            func()
	ticket             domain.BillingTicket
	wsTicket           string
	provider           domain.Provider
	readyAfterProvider bool
	maxDurationMS      int64
	maxBytes           int64
	timer              *time.Timer
	ctx                context.Context
	cancel             context.CancelFunc
}
type job struct {
	done    chan struct{}
	mu      sync.Mutex
	changed chan struct{}
}

func (j *job) progress() <-chan struct{} {
	if j == nil {
		return nil
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.changed
}

func (j *job) notifyProgress() {
	j.mu.Lock()
	defer j.mu.Unlock()
	close(j.changed)
	j.changed = make(chan struct{})
}

type SessionInput struct {
	Provider           string `json:"provider"`
	Format             string `json:"format"`
	SampleRate         int    `json:"sample_rate"`
	DraftID            string `json:"draft_id"`
	ReadyAfterProvider bool   `json:"ready_after_provider,omitempty"`
	ClientPlatform     string `json:"client_platform,omitempty"`
}
type Session struct {
	ID                 string    `json:"id"`
	WSURL              string    `json:"ws_url"`
	MaxDurationMS      int64     `json:"max_duration_ms"`
	MaxBytes           int64     `json:"max_bytes"`
	Provider           string    `json:"provider"`
	SessionToken       string    `json:"session_token,omitempty"`
	ExpiresAt          time.Time `json:"expires_at"`
	ReadyAfterProvider bool      `json:"ready_after_provider,omitempty"`
}
type TTSInput struct {
	// ConfigurationVersion 是语音能力接口返回的可选配置预检值。
	ConfigurationVersion string  `json:"configuration_version,omitempty"`
	Provider             string  `json:"provider,omitempty"`
	Text                 string  `json:"text"`
	Voice                string  `json:"voice,omitempty"`
	Format               string  `json:"format,omitempty"`
	Speed                string  `json:"speed,omitempty"`
	Style                *string `json:"style,omitempty"`
	RequestID            string  `json:"request_id"`
	Retry                bool    `json:"retry,omitempty"`
}
type TTSResult struct {
	ID         string `json:"id"`
	Status     string `json:"status"`
	MediaURL   string `json:"media_url"`
	CacheHit   bool   `json:"cache_hit"`
	AudioBytes int64  `json:"audio_bytes,omitempty"`
	DurationMS int64  `json:"duration_ms,omitempty"`
}
type Capabilities struct {
	AutoReadRepliesDefault bool                `json:"auto_read_replies_default"`
	SelectedInputProvider  string              `json:"selected_input_provider"`
	SelectedTTSProvider    string              `json:"selected_tts_provider"`
	ASR                    []domain.Capability `json:"asr"`
	TTS                    []domain.Capability `json:"tts"`
	MaxRecordingDurationMS int64               `json:"max_recording_duration_ms"`
} // @name SpeechCapabilities

func NewService(cfg func() Config, providers map[string]domain.Provider, policy domain.Authorizer, meter domain.Meter, store domain.Store) *Service {
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{cfg: cfg, providers: providers, policy: policy, meter: meter, store: store, active: map[uint]int{}, sessions: map[string]*session{}, asrClaims: map[string]struct{}{}, jobs: map[string]*job{}, ctx: ctx, cancel: cancel}
}
func (s *Service) Close() error {
	s.closeOnce.Do(func() {
		// Authorization may currently hold synthMu. Cancel its context before
		// waiting on that mutex, so shutdown can interrupt a blocked reserve.
		s.cancel()
		s.synthMu.Lock()
		s.mu.Lock()
		s.closed = true
		s.cancel()
		pending := map[string]*session{}
		for id, v := range s.sessions {
			if !v.claimed {
				pending[id] = v
				if v.timer != nil {
					v.timer.Stop()
				}
				delete(s.sessions, id)
			}
		}
		s.mu.Unlock()
		s.synthMu.Unlock()
		for id, v := range pending {
			v.release()
			_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: v.user, OperationID: id, Operation: "asr", Provider: v.input.Provider}, Ticket: v.ticket, Status: "cancelled"})
		}
		s.wg.Wait()
		if closer, ok := s.store.(io.Closer); ok {
			s.closeErr = closer.Close()
		}
	})
	return s.closeErr
}
func (s *Service) config() Config {
	c := Config{}
	if s.cfg != nil {
		c = s.cfg()
	}
	if c.MaxRecordingSeconds <= 0 {
		c.MaxRecordingSeconds = 120
	}
	if c.SelectedInputProvider == "" {
		c.SelectedInputProvider = "browser"
	}
	if c.SelectedTTSProvider == "" {
		c.SelectedTTSProvider = "deepseek"
	}
	if c.MaxConcurrentPerUser <= 0 {
		c.MaxConcurrentPerUser = 2
	}
	if c.MaxConcurrent <= 0 {
		c.MaxConcurrent = 32
	}
	if c.MaxAudioBytes <= 0 {
		c.MaxAudioBytes = 8 << 20
	}
	return c
}
func (s *Service) provider(id string) domain.Provider {
	p := s.providers[id]
	if snapshot, ok := p.(interface{ Snapshot() domain.Provider }); ok {
		return snapshot.Snapshot()
	}
	return p
}
func (s *Service) Capabilities() Capabilities {
	cfg := s.config()
	maximum := int64(cfg.MaxRecordingSeconds) * 1000
	c := Capabilities{SelectedInputProvider: cfg.SelectedInputProvider, SelectedTTSProvider: cfg.SelectedTTSProvider, AutoReadRepliesDefault: cfg.AutoReadRepliesDefault, ASR: []domain.Capability{}, TTS: []domain.Capability{}, MaxRecordingDurationMS: maximum}
	if cfg.SelectedInputProvider == "browser" {
		c.ASR = append(c.ASR, domain.Capability{ID: "browser", Name: "浏览器", Streaming: true, Formats: []string{}, MaxDurationMS: maximum})
	}
	if p := s.provider(cfg.SelectedInputProvider); p != nil {
		if a := p.ASRCapability(); a != nil {
			v := *a
			v.MaxDurationMS, v.MaxBytes = cfg.inputLimits(a)
			c.MaxRecordingDurationMS = v.MaxDurationMS
			v.AndroidTransport = androidInputTransport(v.ID, cfg.ChargeASR)
			c.ASR = append(c.ASR, v)
		}
	}
	if p := s.provider(cfg.SelectedTTSProvider); p != nil {
		if t := p.TTSCapability(); t != nil {
			v := *t
			v.ConfigurationVersion = ttsConfigurationVersion(cfg.CapabilitySigningKey, t, ttsConnectionIdentity(p))
			c.TTS = append(c.TTS, v)
		}
	}
	return c
}
func ttsConnectionIdentity(p domain.Provider) string {
	if scoped, ok := p.(interface{ CacheIdentity(string) string }); ok {
		return scoped.CacheIdentity("tts")
	}
	return ""
}

func ttsConfigurationVersion(key string, capability *domain.Capability, identity string) string {
	if key == "" || identity == "" {
		return ""
	}
	// Public cache version. Never expose a hash of provider credentials as a verifier.
	tag := hmac.New(sha256.New, []byte(key))
	_ = json.NewEncoder(tag).Encode([]string{"speech-capability-v2", capability.ID, identity, capability.DefaultVoice, capability.DefaultSpeed, capability.DefaultStyle})
	return hex.EncodeToString(tag.Sum(nil)[:16])
}

func (s *Service) SearchVoices(ctx context.Context, provider, query string) ([]domain.Voice, error) {
	query = strings.TrimSpace(query)
	if !utf8.ValidString(query) || utf8.RuneCountInString(query) > domain.MaxVoiceQueryRunes {
		return nil, domain.ErrInvalid
	}
	if provider != s.config().SelectedTTSProvider {
		return nil, domain.ErrTTSConfigurationChanged
	}
	p := s.provider(provider)
	catalog, ok := p.(domain.VoiceCatalog)
	if !ok {
		return nil, domain.ErrUnavailable
	}
	if cap := p.TTSCapability(); cap == nil || !cap.SupportsVoiceSearch {
		return nil, domain.ErrUnavailable
	}
	return catalog.SearchVoices(ctx, query)
}
func (cfg Config) inputLimits(capability *domain.Capability) (durationMS, bytes int64) {
	durationMS = int64(cfg.MaxRecordingSeconds) * 1000
	bytes = cfg.MaxAudioBytes
	if capability.MaxDurationMS > 0 {
		durationMS = min(durationMS, capability.MaxDurationMS)
	}
	if capability.MaxBytes > 0 {
		bytes = min(bytes, capability.MaxBytes)
	}
	return durationMS, bytes
}
func (s *Service) reserve(ctx context.Context, a domain.Access) (func(), domain.BillingTicket, error) {
	if s.policy == nil || s.meter == nil || s.store == nil {
		return nil, domain.BillingTicket{}, domain.ErrUnavailable
	}
	if a.UserID == 0 {
		return nil, domain.BillingTicket{}, domain.ErrForbidden
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, domain.BillingTicket{}, domain.ErrUnavailable
	}
	c := s.config()
	if s.active[a.UserID] >= c.MaxConcurrentPerUser || s.total >= c.MaxConcurrent {
		s.mu.Unlock()
		return nil, domain.BillingTicket{}, domain.ErrLimited
	}
	s.active[a.UserID]++
	s.total++
	s.wg.Add(1)
	s.mu.Unlock()
	var once sync.Once
	release := func() {
		once.Do(func() {
			s.mu.Lock()
			s.active[a.UserID]--
			if s.active[a.UserID] == 0 {
				delete(s.active, a.UserID)
			}
			s.total--
			s.mu.Unlock()
			s.wg.Done()
		})
	}
	authCtx, authCancel := context.WithCancel(ctx)
	stopAuth := context.AfterFunc(s.ctx, authCancel)
	defer func() { stopAuth(); authCancel() }()
	ticket, err := s.policy.Authorize(authCtx, a)
	if err != nil {
		release()
		return nil, domain.BillingTicket{}, err
	}
	return release, ticket, nil
}
func digest(parts ...string) string {
	h := sha256.New()
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}
func userKey(user uint) string { b, _ := json.Marshal(user); return string(b) }
func WeightedCharacters(text string) int64 {
	var n int64
	for _, r := range text {
		n++
		if unicode.Is(unicode.Han, r) {
			n++
		}
	}
	return n
}

func (s *Service) CreateSession(ctx context.Context, user uint, in SessionInput) (Session, error) {
	cfg := s.config()
	if in.Provider == "" {
		in.Provider = cfg.SelectedInputProvider
	}
	if in.Provider != cfg.SelectedInputProvider || in.Provider == "browser" {
		return Session{}, domain.ErrProviderChanged
	}
	// Billing can change after Android reads capabilities but before it opens
	// the relay. Reject before reserving usage or issuing an upload ticket.
	if in.ClientPlatform == "android" && androidInputTransport(in.Provider, cfg.ChargeASR) == AndroidTransportDirect {
		return Session{}, domain.ErrProviderChanged
	}
	p := s.provider(in.Provider)
	if p == nil {
		return Session{}, domain.ErrUnavailable
	}
	capability := p.ASRCapability()
	if capability == nil {
		return Session{}, domain.ErrUnavailable
	}
	streaming := capability.Streaming
	readyAfterProvider := streaming && in.ReadyAfterProvider && capability.SupportsProviderReady
	if in.Format == "" && !streaming {
		in.Format = "wav"
	}
	if in.SampleRate == 0 {
		in.SampleRate = 16000
	}
	validFormat := false
	for _, format := range capability.Formats {
		if in.Format == format {
			validFormat = true
		}
	}
	if !validFormat || (streaming && in.Format != "opus") || in.SampleRate != 16000 || strings.TrimSpace(in.DraftID) == "" || len(in.DraftID) > 256 {
		return Session{}, domain.ErrInvalid
	}
	id := uuid.NewString()
	max, maxBytes := cfg.inputLimits(capability)
	release, ticket, err := s.reserve(ctx, domain.Access{UserID: user, OperationID: id, Operation: "asr", Provider: in.Provider, Units: max})
	if err != nil {
		return Session{}, err
	}
	wsTicket := uuid.NewString() + uuid.NewString()
	lifetime := 30 * time.Second
	if !streaming {
		lifetime = time.Duration(max)*time.Millisecond + 2*time.Minute
	}
	sessionCtx, sessionCancel := context.WithCancel(s.ctx)
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		defer release()
		sessionCancel()
		_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: id, Operation: "asr", Provider: in.Provider}, Ticket: ticket, Status: "cancelled"})
		return Session{}, domain.ErrUnavailable
	}
	expiresAt := time.Now().Add(lifetime)
	s.sessions[id] = &session{user: user, input: in, expires: expiresAt, release: release, ticket: ticket, wsTicket: wsTicket, provider: p, readyAfterProvider: readyAfterProvider, maxDurationMS: max, maxBytes: maxBytes, ctx: sessionCtx, cancel: sessionCancel}
	s.mu.Unlock()
	timer := time.AfterFunc(lifetime, func() {
		s.mu.Lock()
		v := s.sessions[id]
		if v != nil && !v.claimed {
			delete(s.sessions, id)
		} else {
			v = nil
		}
		s.mu.Unlock()
		if v != nil {
			v.cancel()
			defer v.release()
			_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: id, Operation: "asr", Provider: in.Provider}, Ticket: v.ticket, Status: "cancelled"})
		}
	})
	s.mu.Lock()
	if v := s.sessions[id]; v != nil {
		v.timer = timer
	} else {
		timer.Stop()
	}
	s.mu.Unlock()
	result := Session{ID: id, Provider: in.Provider, MaxDurationMS: max, MaxBytes: maxBytes, ExpiresAt: expiresAt, ReadyAfterProvider: readyAfterProvider}
	if streaming {
		result.WSURL = APIBasePath + "/speech/asr/sessions/" + id + "/stream?ticket=" + wsTicket
	} else {
		result.SessionToken = wsTicket
	}
	return result, nil
}
func (s *Service) CancelSession(ctx context.Context, user uint, id string) error {
	s.mu.Lock()
	v := s.sessions[id]
	if v == nil || v.user != user {
		s.mu.Unlock()
		return domain.ErrNotFound
	}
	if v.claimed {
		v.cancel()
		s.mu.Unlock()
		return nil
	}
	delete(s.sessions, id)
	if v.timer != nil {
		v.timer.Stop()
	}
	s.mu.Unlock()
	v.cancel()
	defer v.release()
	return s.meter.Record(ctx, domain.Usage{Access: domain.Access{UserID: user, OperationID: id, Operation: "asr", Provider: v.input.Provider, Units: v.maxDurationMS}, Ticket: v.ticket, Status: "cancelled"})
}
func (s *Service) SessionUser(id, ticket string) (uint, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.sessions[id]
	if v == nil || !v.provider.ASRCapability().Streaming || v.claimed || time.Now().After(v.expires) || subtle.ConstantTimeCompare([]byte(ticket), []byte(v.wsTicket)) != 1 {
		return 0, domain.ErrNotFound
	}
	return v.user, nil
}

// Provider operations can wait up to 15 seconds for an upstream response.
// Leave time for that response and the next handoff before declaring a stall.
const streamProviderStallTimeout = 20 * time.Second

func (s *Service) Stream(ctx context.Context, user uint, id string, frames <-chan []byte, emit func(domain.Event) error) error {
	s.mu.Lock()
	v := s.sessions[id]
	if v == nil || !v.provider.ASRCapability().Streaming || v.user != user || v.claimed || time.Now().After(v.expires) {
		s.mu.Unlock()
		return domain.ErrNotFound
	}
	v.claimed = true
	if v.timer != nil {
		v.timer.Stop()
	}
	s.mu.Unlock()
	defer func() { v.cancel(); v.release(); s.mu.Lock(); delete(s.sessions, id); s.mu.Unlock() }()
	p := v.provider
	max := v.maxDurationMS
	deadlineCtx, stopDeadline := context.WithTimeout(ctx, time.Duration(max)*time.Millisecond+20*time.Second)
	defer stopDeadline()
	ctx, cancel := context.WithCancelCause(deadlineCtx)
	defer cancel(nil)
	stopSession := context.AfterFunc(v.ctx, func() { cancel(context.Cause(v.ctx)) })
	defer stopSession()
	providerAudio := make(chan []byte)
	guardCtx, stopGuard := context.WithCancel(ctx)
	defer stopGuard()
	guardDone := make(chan struct{})
	var duration, bytes int64
	var guardErr error
	go func() {
		defer close(guardDone)
		inputClosed := false
		defer func() {
			if !inputClosed {
				close(providerAudio)
			}
		}()
		var tailTimer *time.Timer
		var tailDeadline <-chan time.Time
		var stallTimer *time.Timer
		defer func() {
			if tailTimer != nil {
				tailTimer.Stop()
			}
			if stallTimer != nil {
				stallTimer.Stop()
			}
		}()
		for {
			select {
			case <-guardCtx.Done():
				return
			case <-tailDeadline:
				close(providerAudio)
				inputClosed = true
				tailDeadline = nil
			case f, ok := <-frames:
				if !ok {
					return
				}
				if !validOpus20ms(f) || bytes+int64(len(f)) > v.maxBytes {
					guardErr = domain.ErrInvalid
					cancel(guardErr)
					return
				}
				// Opus encoders can flush additional packets containing delayed
				// final samples (WebCodecs emits 6001 packets for 6000 inputs).
				// Permit a fixed 80ms encoding tail; it never increases billed
				// recording duration and cannot extend an input indefinitely.
				if inputClosed || duration+20 > max+80 {
					guardErr = domain.ErrDurationLimit
					cancel(guardErr)
					return
				}
				// Measure actual handoff to the provider. Each accepted frame
				// ends the stall interval, even if the socket queue stays full.
				select {
				case providerAudio <- f:
				case <-guardCtx.Done():
					return
				default:
					if stallTimer == nil {
						stallTimer = time.NewTimer(streamProviderStallTimeout)
					} else {
						stallTimer.Reset(streamProviderStallTimeout)
					}
					select {
					case providerAudio <- f:
						stallTimer.Stop()
					case <-guardCtx.Done():
						return
					case <-stallTimer.C:
						cancel(domain.ErrBackpressure)
						return
					}
				}
				duration += 20
				bytes += int64(len(f))
				atLimit, tailFull := duration >= max, duration >= max+80
				if atLimit && tailTimer == nil {
					// Give the client's encoder flush and finish control message a
					// bounded delivery window, then finish even if it never closes.
					tailTimer = time.NewTimer(time.Second)
					tailDeadline = tailTimer.C
				}
				if tailFull {
					close(providerAudio)
					inputClosed = true
					tailDeadline = nil
					tailTimer.Stop()
				}
			}
		}
	}()
	var seq int64
	var emitMu sync.Mutex
	lastPartial := ""
	send := func(e domain.Event) error {
		emitMu.Lock()
		defer emitMu.Unlock()
		if e.Type == "transcript" {
			if e.Text == "" || e.Text == lastPartial {
				return nil
			}
			lastPartial = e.Text
		}
		seq++
		e.SessionID = id
		e.Sequence = seq
		return emit(e)
	}
	request := domain.StreamRequest{UserID: user, SessionID: id, Format: v.input.Format, SampleRate: v.input.SampleRate}
	if v.readyAfterProvider {
		request.OnReady = func() error { return send(domain.Event{Type: "ready"}) }
	} else {
		_ = send(domain.Event{Type: "ready"})
	}
	result, err := p.Stream(ctx, request, providerAudio, send)
	stopGuard()
	<-guardDone
	if guardErr != nil {
		err = guardErr
	} else if cause := context.Cause(ctx); cause != nil && (err == nil || errors.Is(err, ctx.Err())) {
		// Preserve a concrete provider error even if the stream was cancelled.
		err = cause
	}
	actual := min(duration, max)
	status := "complete"
	if err != nil {
		status = "uncertain"
	}
	meterErr := s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: id, Operation: "asr", Provider: v.input.Provider, Units: max}, Ticket: v.ticket, ActualUnits: actual, Status: status})
	if err != nil {
		return err
	}
	if meterErr != nil {
		return meterErr
	}
	return send(domain.Event{Type: "final", Text: result.Text, Final: true})
}
func (s *Service) Transcribe(ctx context.Context, user uint, provider, requestID string, audio domain.Audio) (domain.Transcript, error) {
	return s.transcribe(ctx, user, provider, requestID, audio, nil, "")
}
func (s *Service) transcribe(ctx context.Context, user uint, provider, requestID string, audio domain.Audio, accepted *session, sessionID string) (domain.Transcript, error) {
	accounted := false
	defer func() {
		if accepted != nil && !accounted {
			_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: sessionID, Operation: "asr", Provider: provider, Units: accepted.maxDurationMS}, Ticket: accepted.ticket, Status: "cancelled"})
		}
	}()
	if s.store == nil {
		return domain.Transcript{}, domain.ErrUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	stop := context.AfterFunc(s.ctx, cancel)
	defer stop()
	if requestID == "" || len(requestID) > 128 || audio.DurationMS <= 0 || len(audio.Bytes) > 8<<20 {
		return domain.Transcript{}, domain.ErrInvalid
	}
	id := digest("asr", userKey(user), provider, requestID)
	audioHash := sha256.Sum256(audio.Bytes)
	fingerprint := hex.EncodeToString(audioHash[:])
	s.mu.Lock()
	existing, e := s.store.Get(ctx, id)
	if e == nil {
		s.mu.Unlock()
		accounted = true
		if accepted != nil && existing.OperationID != sessionID {
			_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: sessionID, Operation: "asr", Provider: provider, Units: accepted.maxDurationMS}, Ticket: accepted.ticket, Status: "cancelled"})
		}
		if existing.UserID != user {
			return domain.Transcript{}, domain.ErrForbidden
		}
		if existing.Fingerprint != fingerprint {
			return domain.Transcript{}, domain.ErrConflict
		}
		if existing.Status != "complete" {
			return domain.Transcript{}, domain.ErrUncertain
		}
		publicID := existing.OperationID
		if publicID == "" {
			publicID = id
		}
		return domain.Transcript{SessionID: publicID, Text: existing.Text, DurationMS: existing.DurationMS, Sequence: 1, Final: true}, nil
	}
	if !errors.Is(e, domain.ErrNotFound) {
		s.mu.Unlock()
		return domain.Transcript{}, e
	}
	// Claim before authorization: its budget reference is itself idempotent, so
	// a competing request must never reserve or cancel the working owner's ticket.
	if _, claimed := s.asrClaims[id]; claimed {
		s.mu.Unlock()
		return domain.Transcript{}, domain.ErrUncertain
	}
	if len(s.asrClaims) >= s.config().MaxConcurrent {
		s.mu.Unlock()
		return domain.Transcript{}, domain.ErrLimited
	}
	s.asrClaims[id] = struct{}{}
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.asrClaims, id); s.mu.Unlock() }()
	var p domain.Provider
	var maximum, maxBytes int64
	operationID := id
	var ticket domain.BillingTicket
	if accepted != nil {
		p = accepted.provider
		maximum = accepted.maxDurationMS
		maxBytes = accepted.maxBytes
		operationID = sessionID
		ticket = accepted.ticket
	} else {
		cfg := s.config()
		if provider != cfg.SelectedInputProvider || provider == "browser" {
			return domain.Transcript{}, domain.ErrProviderChanged
		}
		p = s.provider(provider)
		if p == nil {
			return domain.Transcript{}, domain.ErrUnavailable
		}
		capability := p.ASRCapability()
		if capability == nil || capability.Streaming {
			return domain.Transcript{}, domain.ErrUnavailable
		}
		maximum, maxBytes = cfg.inputLimits(capability)
	}
	if audio.DurationMS > maximum || int64(len(audio.Bytes)) > maxBytes || (accepted != nil && audio.Format != accepted.input.Format) {
		return domain.Transcript{}, domain.ErrInvalid
	}
	if accepted == nil {
		release, authorized, err := s.reserve(ctx, domain.Access{UserID: user, OperationID: operationID, Operation: "asr", Provider: provider, Units: audio.DurationMS})
		if err != nil {
			return domain.Transcript{}, err
		}
		defer release()
		ticket = authorized
	}
	r := domain.Record{ID: id, OperationID: operationID, Fingerprint: fingerprint, UserID: user, Provider: provider, Operation: "asr", Status: "pending", CreatedAt: time.Now(), Ticket: ticket}
	s.mu.Lock()
	err := s.store.Put(ctx, r)
	s.mu.Unlock()
	if err != nil {
		accounted = true
		_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: operationID, Operation: "asr", Provider: provider, Units: audio.DurationMS}, Ticket: ticket, Status: "cancelled"})
		return domain.Transcript{}, err
	}
	accounted = true
	result, err := p.Transcribe(ctx, audio)
	r.Status = "uncertain"
	if errors.Is(err, domain.ErrRejected) {
		r.Status = "cancelled"
	}
	if err == nil {
		r.Text = result.Text
		r.DurationMS = result.DurationMS
		r.UpstreamRequestID = result.UpstreamRequestID
		r.Status = "complete"
	}
	meterErr := s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: operationID, Operation: "asr", Provider: provider, Units: audio.DurationMS}, Ticket: r.Ticket, ActualUnits: result.DurationMS, Status: r.Status, UpstreamRequestID: result.UpstreamRequestID})
	if meterErr != nil {
		r.Status = "uncertain"
	}
	_ = s.store.Put(context.Background(), r)
	if err != nil {
		return domain.Transcript{}, err
	}
	if meterErr != nil {
		return domain.Transcript{}, meterErr
	}
	result.SessionID = operationID
	result.Sequence = 1
	result.Final = true
	return result, nil
}

func (s *Service) Synthesize(ctx context.Context, user uint, in TTSInput) (TTSResult, error) {
	cfg := s.config()
	if in.Provider == "" {
		in.Provider = cfg.SelectedTTSProvider
	}
	if in.Provider != cfg.SelectedTTSProvider {
		return TTSResult{}, domain.ErrTTSConfigurationChanged
	}
	p := s.provider(in.Provider)
	if p == nil {
		return TTSResult{}, domain.ErrUnavailable
	}
	capability := p.TTSCapability()
	if capability == nil {
		return TTSResult{}, domain.ErrUnavailable
	}
	identity := ttsConnectionIdentity(p)
	if in.ConfigurationVersion != "" && in.ConfigurationVersion != ttsConfigurationVersion(cfg.CapabilitySigningKey, capability, identity) {
		return TTSResult{}, domain.ErrTTSConfigurationChanged
	}
	synthesis, units, err := normalizeSynthesis(in, capability)
	if err != nil {
		return TTSResult{}, err
	}
	if s.store == nil {
		return TTSResult{}, domain.ErrUnavailable
	}
	cacheParts := []string{"tts-v2", userKey(user), in.Provider, synthesis.Text, synthesis.Voice, synthesis.Format, synthesis.Speed, synthesis.Style}
	if identity != "" {
		cacheParts = append(cacheParts, identity)
	}
	cacheKey := "cache-" + digest(cacheParts...)
	requestKey := "request-" + digest(userKey(user), in.RequestID)
	s.synthMu.Lock()
	defer s.synthMu.Unlock()
	if r, err := s.store.Get(ctx, requestKey); err == nil {
		if r.UserID != user {
			return TTSResult{}, domain.ErrForbidden
		}
		if r.Fingerprint != cacheKey {
			return TTSResult{}, domain.ErrConflict
		}
		return s.ttsResult(ctx, r, r.Status == "complete"), nil
	} else if !errors.Is(err, domain.ErrNotFound) {
		return TTSResult{}, err
	}
	if r, err := s.store.Get(ctx, cacheKey); err == nil {
		if r.Status == "complete" || r.Status == "pending" || (!in.Retry && r.Status == "uncertain") {
			if err = s.store.Put(ctx, domain.Record{ID: requestKey, ReferenceID: r.ID, CreatedAt: time.Now()}); err != nil {
				return TTSResult{}, err
			}
			return s.ttsResult(ctx, r, r.Status == "complete"), nil
		}
		s.mu.Lock()
		previous := s.jobs[r.ID]
		s.mu.Unlock()
		if previous != nil {
			select {
			case <-previous.done:
			case <-ctx.Done():
				return TTSResult{}, ctx.Err()
			}
		}
	} else if !errors.Is(err, domain.ErrNotFound) {
		return TTSResult{}, err
	}
	id := uuid.NewString()
	release, ticket, err := s.reserve(ctx, domain.Access{UserID: user, OperationID: id, Operation: "tts", Provider: in.Provider, Units: units})
	if err != nil {
		return TTSResult{}, err
	}
	r := domain.Record{ID: id, OperationID: id, Fingerprint: cacheKey, UserID: user, Provider: in.Provider, Operation: "tts", Status: "pending", Units: units, CreatedAt: time.Now(), Ticket: ticket}
	if err = s.store.Put(ctx, r); err != nil {
		release()
		_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: id, Operation: "tts", Provider: in.Provider, Units: units}, Ticket: ticket, Status: "cancelled"})
		return TTSResult{}, err
	}
	for _, key := range []string{cacheKey, requestKey} {
		if err = s.store.Put(ctx, domain.Record{ID: key, ReferenceID: id, CreatedAt: r.CreatedAt}); err != nil {
			r.Status = "cancelled"
			_ = s.store.Put(context.Background(), r)
			_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: user, OperationID: id, Operation: "tts", Provider: in.Provider, Units: units}, Ticket: ticket, Status: "cancelled"})
			release()
			return TTSResult{}, err
		}
	}
	j := &job{done: make(chan struct{}), changed: make(chan struct{})}
	s.mu.Lock()
	s.jobs[id] = j
	s.mu.Unlock()
	go s.generate(r, synthesis, p, j, release)
	return s.ttsResult(ctx, r, false), nil
}

func normalizeSynthesis(in TTSInput, capability *domain.Capability) (domain.Synthesis, int64, error) {
	result := domain.Synthesis{
		Text:   strings.TrimSpace(strings.ReplaceAll(in.Text, "\r\n", "\n")),
		Voice:  strings.TrimSpace(in.Voice),
		Format: strings.ToLower(strings.TrimSpace(in.Format)),
		Speed:  strings.ToLower(strings.TrimSpace(in.Speed)),
	}
	if result.Voice == "" {
		result.Voice = capability.DefaultVoice
		if result.Voice == "" && len(capability.Voices) > 0 {
			result.Voice = capability.Voices[0].ID
		}
	}
	if result.Format == "" {
		for _, format := range capability.Formats {
			if result.Format == "" || format == "wav" {
				result.Format = format
			}
		}
	}
	if result.Speed == "" {
		result.Speed = capability.DefaultSpeed
		if result.Speed == "" && len(capability.Speeds) > 0 {
			result.Speed = capability.Speeds[0].ID
		}
		result.Speed = strings.ToLower(strings.TrimSpace(result.Speed))
	}
	if capability.SupportsStyle {
		result.Style = capability.DefaultStyle
		if in.Style != nil {
			result.Style = *in.Style
		}
		result.Style = strings.TrimSpace(strings.ReplaceAll(result.Style, "\r\n", "\n"))
	} else if in.Style != nil {
		return domain.Synthesis{}, 0, domain.ErrInvalid
	}
	validVoice := result.Voice == "" && len(capability.Voices) == 0
	for _, voice := range capability.Voices {
		validVoice = validVoice || result.Voice == voice.ID
	}
	if capability.ID == "fish-audio" && capability.SupportsVoiceSearch && domain.ValidFishVoiceID(result.Voice) {
		result.Voice = strings.ToLower(result.Voice)
		validVoice = true
	}
	validFormat := false
	for _, format := range capability.Formats {
		validFormat = validFormat || result.Format == format
	}
	validSpeed := result.Speed == "" && len(capability.Speeds) == 0
	for _, speed := range capability.Speeds {
		validSpeed = validSpeed || result.Speed == speed.ID
	}
	maximumCharacters, maximumBytes := capability.MaxWeightedCharacters, capability.MaxTextBytes
	if maximumCharacters <= 0 {
		maximumCharacters = 10000
	}
	if maximumBytes <= 0 {
		maximumBytes = 64 << 10
	}
	units := WeightedCharacters(result.Text)
	if in.RequestID == "" || len(in.RequestID) > 128 || result.Text == "" || !utf8.ValidString(result.Text) || units > maximumCharacters || int64(len(result.Text)) > maximumBytes || !validVoice || !validFormat || !validSpeed || !utf8.ValidString(result.Style) || (capability.MaxStyleCharacters > 0 && int64(utf8.RuneCountInString(result.Style)) > capability.MaxStyleCharacters) {
		return domain.Synthesis{}, 0, domain.ErrInvalid
	}
	// Preserve DeepSeek's existing serialized request byte limit.
	if in.Provider == "deepseek" {
		payload, _ := json.Marshal(struct {
			Text           string `json:"text"`
			Voice          string `json:"voice_id"`
			Format         string `json:"format"`
			FilterMarkdown bool   `json:"filter_markdown"`
		}{result.Text, result.Voice, result.Format, true})
		if int64(len(payload)) > maximumBytes {
			return domain.Synthesis{}, 0, domain.ErrInvalid
		}
	}
	return result, units, nil
}

func (s *Service) ttsResult(ctx context.Context, r domain.Record, hit bool) TTSResult {
	result := TTSResult{ID: r.ID, Status: r.Status, MediaURL: APIBasePath + "/speech/tts/" + r.ID + "/audio", CacheHit: hit}
	if r.Status == "complete" {
		result.AudioBytes = r.Bytes
		if r.ContentType == "audio/wav" {
			result.DurationMS = r.DurationMS
			if result.DurationMS == 0 {
				result.DurationMS = s.storedWAVDuration(ctx, r)
			}
		}
	}
	return result
}
func (s *Service) generate(r domain.Record, in domain.Synthesis, p domain.Provider, j *job, release func()) {
	defer close(j.done)
	defer func() { s.mu.Lock(); delete(s.jobs, r.ID); s.mu.Unlock() }()
	defer release()
	ctx, cancel := context.WithTimeout(s.ctx, 30*time.Minute)
	defer cancel()
	w, storageErr := s.store.CreateAudio(ctx, r.ID)
	if storageErr != nil {
		r.Status = "cancelled"
		r.Error = "storage_unavailable"
		_ = s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: r.UserID, OperationID: r.ID, Operation: "tts", Provider: r.Provider, Units: r.Units}, Ticket: r.Ticket, Status: "cancelled"})
		_ = s.store.Put(context.Background(), r)
		return
	}
	body, ct, err := p.Synthesize(ctx, in)
	if err == nil && body == nil {
		err = io.ErrUnexpectedEOF
	}
	if body != nil {
		var closeOnce sync.Once
		closeBody := func() { closeOnce.Do(func() { _ = body.Close() }) }
		stopClose := context.AfterFunc(ctx, closeBody)
		defer func() { stopClose(); closeBody() }()
	}
	if err == nil {
		r.ContentType = ct
		err = s.store.Put(ctx, r)
		if err == nil {
			{
				buf := make([]byte, 32<<10)
				for {
					if ctx.Err() != nil {
						err = ctx.Err()
						break
					}
					n, e := body.Read(buf)
					if n > 0 {
						maximum := int64(86400044)
						if in.Format == "pcm" {
							maximum = 86400000
						}
						if r.Bytes+int64(n) > maximum {
							err = domain.ErrInvalid
							break
						}
						wn, we := w.Write(buf[:n])
						if we == nil && wn != n {
							we = io.ErrShortWrite
						}
						r.Bytes += int64(wn)
						j.notifyProgress()
						if we != nil {
							err = we
							break
						}
					}
					if e != nil {
						if e != io.EOF {
							err = e
						}
						break
					}
				}
				if r.Bytes == 0 && err == nil {
					err = io.ErrUnexpectedEOF
				}
			}
		}
	}
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	if source, ok := body.(domain.SynthesisMetadataSource); ok {
		metadata := source.Metadata()
		r.UpstreamRequestID = metadata.RequestID
		if metadata.Usage != nil {
			usage := *metadata.Usage
			r.UpstreamUsage = &usage
		}
	}
	if closeErr := w.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		r.DurationMS = s.storedWAVDuration(ctx, r)
	}
	r.Status = "complete"
	if err != nil {
		r.Status = "uncertain"
		if errors.Is(err, domain.ErrRejected) {
			r.Status = "cancelled"
		}
		r.Error = "synthesis_failed"
		_ = s.store.DeleteAudio(context.Background(), r.ID)
	}
	if e := s.meter.Record(context.Background(), domain.Usage{Access: domain.Access{UserID: r.UserID, OperationID: r.ID, Operation: "tts", Provider: r.Provider, Units: r.Units}, Ticket: r.Ticket, ActualUnits: r.Units, Status: r.Status, UpstreamRequestID: r.UpstreamRequestID}); e != nil {
		r.Status = "uncertain"
		r.Error = "settlement_failed"
		_ = s.store.DeleteAudio(context.Background(), r.ID)
	}
	_ = s.store.Put(context.Background(), r)
}
func (s *Service) GetTTS(ctx context.Context, user uint, id string) (TTSResult, error) {
	r, err := s.store.Get(ctx, id)
	if err != nil {
		return TTSResult{}, err
	}
	if r.UserID != user || r.Operation != "tts" {
		return TTSResult{}, domain.ErrNotFound
	}
	return s.ttsResult(ctx, r, r.Status == "complete"), nil
}

// Audio streams a growing file with bounded memory. A failed generation ends
// playback and never exposes its partial bytes as a reusable successful result.
func (s *Service) Audio(ctx context.Context, user uint, id string, w io.Writer, onStart func(string)) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(s.ctx, cancel)
	defer stop()
	r, err := s.store.Get(ctx, id)
	if err != nil {
		return err
	}
	if r.UserID != user || r.Operation != "tts" {
		return domain.ErrNotFound
	}
	if r.Status == "expired" {
		return domain.ErrExpired
	}
	s.mu.Lock()
	j := s.jobs[id]
	s.mu.Unlock()
	if r.Status != "complete" && j == nil {
		// Completion may have raced the first metadata read and removed its
		// in-memory job. Re-read the persisted terminal state before rejecting.
		r, err = s.store.Get(ctx, id)
		if err != nil {
			return err
		}
		if r.Status == "expired" {
			return domain.ErrExpired
		}
		if r.Status != "complete" {
			return domain.ErrUncertain
		}
	}
	var f io.ReadCloser
	for {
		changed := j.progress()
		r, err = s.store.Get(ctx, id)
		if err != nil {
			return err
		}
		if r.ContentType == "" && j != nil {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-j.done:
				r, err = s.store.Get(ctx, id)
				if err != nil {
					return err
				}
				if r.Status != "complete" {
					return domain.ErrUncertain
				}
			case <-changed:
			}
			continue
		}
		f, err = s.store.OpenAudio(ctx, id)
		if err == nil {
			break
		}
		if errors.Is(err, domain.ErrExpired) {
			return domain.ErrExpired
		}
		if j == nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-j.done:
			r, err = s.store.Get(ctx, id)
			if err != nil {
				return err
			}
			if r.Status != "complete" {
				return domain.ErrUncertain
			}
		case <-changed:
		}
	}
	defer f.Close()
	r, _ = s.store.Get(ctx, id)
	onStart(r.ContentType)
	buf := make([]byte, 32<<10)
	for {
		changed := j.progress()
		n, e := f.Read(buf)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if n > 0 {
			if _, err = w.Write(buf[:n]); err != nil {
				return err
			}
			if fl, ok := w.(interface{ Flush() }); ok {
				fl.Flush()
			}
		}
		if e != nil && e != io.EOF {
			return e
		}
		if e == io.EOF {
			if j == nil {
				return nil
			}
			select {
			case <-j.done:
				r, err = s.store.Get(ctx, id)
				if err != nil {
					return err
				}
				if r.Status != "complete" {
					return domain.ErrUncertain
				}
				j = nil
				continue
			case <-ctx.Done():
				return ctx.Err()
			case <-changed:
			}
		}
	}
}
