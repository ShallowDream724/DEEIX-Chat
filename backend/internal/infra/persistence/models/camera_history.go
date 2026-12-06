package models

// The account file owns the photograph; a history revision stores just its reference and result snapshot.
type CameraHistoryPage struct {
	BaseModel
	UserID        uint   `gorm:"not null;uniqueIndex:idx_cam_history_owner_page,priority:1;index:idx_cam_history_owner"`
	PageID        string `gorm:"size:64;not null;uniqueIndex:idx_cam_history_owner_page,priority:2"`
	FileID        string `gorm:"size:64;not null;index:idx_cam_history_file"`
	CaptureMode   string `gorm:"size:8;not null"`
	QuestionCount int    `gorm:"not null"`
	Revision      int64  `gorm:"not null"`
	Preview       string `gorm:"type:text;not null;default:''"`
	Snapshot      string `gorm:"type:text;not null"`
}

func (CameraHistoryPage) TableName() string { return "chat_camera_history_pages" }
