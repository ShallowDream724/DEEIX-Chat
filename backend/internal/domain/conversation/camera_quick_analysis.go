package conversation

import "time"

type CameraQuickAnalysis struct {
	UserID             uint
	TaskID             string
	BindingKey         string
	BindingDigest      string
	InputDigest        string
	OperationID        string
	Status             string
	Markdown           string
	Verdict            string
	Reason             string
	Retryable          bool
	Version            uint64
	UpdatedAt          time.Time
	CreatedAt          time.Time
	StopRequested      bool
	Dispatched         bool
	UpstreamResponseID string
	AuthorizationJSON  string
	ObservedUsageJSON  string
}

func (c CameraQuickAnalysis) Active() bool {
	return c.Status == "queued" || c.Status == "running"
}
