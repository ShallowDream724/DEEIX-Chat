package conversation

import (
	"encoding/json"
	"time"
)

type CameraHistoryPreview struct {
	X        float64
	Y        float64
	Width    float64
	Height   float64
	Rotation int
}

type CameraHistoryPage struct {
	ID            uint
	PageID        string
	FileID        string
	CaptureMode   string
	QuestionCount int
	Revision      int64
	CreatedAt     time.Time
	Preview       *CameraHistoryPreview
	Snapshot      json.RawMessage
}
