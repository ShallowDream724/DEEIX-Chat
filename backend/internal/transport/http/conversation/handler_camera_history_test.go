package conversation

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/compact"
	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	repo "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/postgres/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestCameraHistoryHTTPRestoresCandidateWithoutInvokingAnyProvider(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&models.FileObject{}, &models.CameraHistoryPage{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&models.FileObject{FileID: "photo", UserID: 1, DetectedMIME: "image/jpeg", Status: "active"}).Error; err != nil {
		t.Fatal(err)
	}
	cfg := config.NewRuntime(config.Config{})
	service := app.NewServiceWithRuntime(app.Dependencies{Config: cfg, Repository: repo.NewRepo(db), CompactService: &compact.Service{}})
	t.Cleanup(service.Close)
	handler := NewHandler(service, nil, nil, cfg, nil)
	router := gin.New()
	userID := uint(1)
	router.Use(func(c *gin.Context) { c.Set(middleware.ContextKeyUserID, userID) })
	router.PUT("/history/:pageID", handler.saveCameraHistory)
	router.GET("/history/:pageID", handler.readCameraHistory)
	router.GET("/history", handler.listCameraHistory)
	router.DELETE("/history/:pageID", handler.deleteCameraHistory)
	request := func(method, path, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != status || !json.Valid(res.Body.Bytes()) {
			t.Fatalf("%s %s: %d %s", method, path, res.Code, res.Body.String())
		}
		return res.Body.String()
	}
	const write = `{"fileID":"photo","captureMode":"single","questionCount":1,"baseRevision":0,"preview":{"x":0.1,"y":0.2,"width":0.7,"height":0.3},"snapshot":{"version":1,"selectedProblem":"q","problems":[{"id":"q","candidate":2,"bank":{"kind":"answer","candidates":[{"questionAnswer":"cached answer"}]}}]}}`
	request("PUT", "/history/page", write, 200)
	request("PUT", "/history/page", write, 200)
	request("PUT", "/history/page", strings.Replace(write, "cached answer", "different", 1), 409)
	request("PUT", "/history/page", strings.Replace(write, "\"width\":0.7", "\"width\":2", 1), 400)
	if data := request("GET", "/history?mode=single", "", 200); strings.Contains(data, "cached answer") || !strings.Contains(data, "\"fileID\":\"photo\"") {
		t.Fatal("list should contain the thumbnail reference and omit candidate content")
	}
	userID = 2
	request("GET", "/history/page", "", 404)
	userID = 1
	if data := request("GET", "/history/page", "", 200); !strings.Contains(data, "cached answer") || !strings.Contains(data, "\"candidate\":2") {
		t.Fatal("lost saved candidate or its selection")
	}
	request("DELETE", "/history/page", "", 200)
	request("GET", "/history/page", "", 404)
	request("PUT", "/history/page", write, 409)
}
