package models

import "time"

// Payload data is deliberately absent. Only the binding digest and public result survive the run.
type CameraQuickAnalysis struct {
	BaseModel
	UserID             uint   `gorm:"not null;uniqueIndex:idx_camera_quick_binding,priority:1"`
	TaskID             string `gorm:"size:36;not null;uniqueIndex"`
	BindingKey         string `gorm:"size:256;not null"`
	BindingDigest      string `gorm:"size:64;not null;uniqueIndex:idx_camera_quick_binding,priority:2"`
	InputDigest        string `gorm:"size:64;not null"`
	OperationID        string `gorm:"size:64;not null;uniqueIndex:idx_camera_quick_binding,priority:3"`
	Status             string `gorm:"size:16;not null"`
	Markdown           string `gorm:"type:text;not null;default:''"`
	Verdict            string `gorm:"size:16;not null;default:''"`
	Reason             string `gorm:"size:32;not null;default:''"`
	Retryable          bool   `gorm:"not null;default:false"`
	Version            uint64 `gorm:"not null;default:1"`
	StopRequested      bool   `gorm:"not null;default:false"`
	Dispatched         bool   `gorm:"not null;default:false"`
	UpstreamResponseID string `gorm:"size:256;not null;default:''"`
	AuthorizationJSON  string `gorm:"type:text;not null;default:''"`
	ObservedUsageJSON  string `gorm:"type:text;not null;default:''"`
	UsageRetryable     bool   `gorm:"not null;default:false;index"`
	// The timeout fences an abandoned executor without granting it a replacement send.
	ExpiresAt time.Time `gorm:"not null"`
}

func (CameraQuickAnalysis) TableName() string {
	return "chat_camera_quick_analyses"
}
