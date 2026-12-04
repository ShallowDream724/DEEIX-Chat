package speech

import (
	"encoding/json"
	"time"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
)

// storedRecord matches existing speech cache files, including records that
// must survive a restart to protect accepted paid requests.
type storedRecord struct {
	UpstreamRequestID string              `json:"upstream_request_id,omitempty"`
	UpstreamUsage     *storedTokenUsage   `json:"upstream_usage,omitempty"`
	ID                string              `json:"id"`
	OperationID       string              `json:"operation_id"`
	UserID            uint                `json:"user_id"`
	Provider          string              `json:"provider"`
	Operation         string              `json:"operation"`
	Status            string              `json:"status"`
	ContentType       string              `json:"content_type,omitempty"`
	Text              string              `json:"text,omitempty"`
	DurationMS        int64               `json:"duration_ms,omitempty"`
	Units             int64               `json:"units"`
	Bytes             int64               `json:"bytes"`
	CreatedAt         time.Time           `json:"created_at"`
	Error             string              `json:"error,omitempty"`
	Ticket            storedBillingTicket `json:"billing_ticket"`
	ReferenceID       string              `json:"reference_id,omitempty"`
	Fingerprint       string              `json:"fingerprint,omitempty"`
}

type storedBillingTicket struct {
	Reference string          `json:"reference"`
	Snapshot  json.RawMessage `json:"snapshot"`
}

type storedTokenUsage struct {
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	TotalTokens      int64 `json:"total_tokens"`
}

func decodeStoredRecord(data []byte) (domain.Record, error) {
	var r storedRecord
	err := json.Unmarshal(data, &r)
	return domain.Record{
		UpstreamRequestID: r.UpstreamRequestID,
		UpstreamUsage:     (*domain.TokenUsage)(r.UpstreamUsage),
		ID:                r.ID,
		OperationID:       r.OperationID,
		UserID:            r.UserID,
		Provider:          r.Provider,
		Operation:         r.Operation,
		Status:            r.Status,
		ContentType:       r.ContentType,
		Text:              r.Text,
		DurationMS:        r.DurationMS,
		Units:             r.Units,
		Bytes:             r.Bytes,
		CreatedAt:         r.CreatedAt,
		Error:             r.Error,
		Ticket:            domain.BillingTicket{Reference: r.Ticket.Reference, Snapshot: r.Ticket.Snapshot},
		ReferenceID:       r.ReferenceID,
		Fingerprint:       r.Fingerprint,
	}, err
}

func encodeStoredRecord(r domain.Record) ([]byte, error) {
	return json.Marshal(storedRecord{
		UpstreamRequestID: r.UpstreamRequestID,
		UpstreamUsage:     (*storedTokenUsage)(r.UpstreamUsage),
		ID:                r.ID,
		OperationID:       r.OperationID,
		UserID:            r.UserID,
		Provider:          r.Provider,
		Operation:         r.Operation,
		Status:            r.Status,
		ContentType:       r.ContentType,
		Text:              r.Text,
		DurationMS:        r.DurationMS,
		Units:             r.Units,
		Bytes:             r.Bytes,
		CreatedAt:         r.CreatedAt,
		Error:             r.Error,
		Ticket:            storedBillingTicket{Reference: r.Ticket.Reference, Snapshot: r.Ticket.Snapshot},
		ReferenceID:       r.ReferenceID,
		Fingerprint:       r.Fingerprint,
	})
}
