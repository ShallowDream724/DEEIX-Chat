package conversation

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	infrallm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/objectstorage"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/security"
)

func TestResponsesExplicitAudioReachesUpstream(t *testing.T) {
	data := []byte("ID3 audio")
	store := objectstorage.NewLocal(t.TempDir())
	voice := nativeMedia("voice.mp3", "audio/mpeg", int64(len(data)))
	if _, err := store.Put(t.Context(), voice.StoragePath, bytes.NewReader(data), objectstorage.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Model string
			Input []struct {
				Role    string
				Content []struct {
					Type     string
					AudioURL string `json:"audio_url"`
				}
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		var audio []string
		for _, item := range request.Input {
			for _, part := range item.Content {
				if item.Role == "user" && part.Type == "input_audio" {
					audio = append(audio, part.AudioURL)
				}
			}
		}
		if !strings.HasSuffix(r.URL.Path, "/responses") || request.Model != "custom-alias" || len(audio) != 1 ||
			audio[0] != "data:audio/mpeg;base64,"+base64.StdEncoding.EncodeToString(data) {
			t.Errorf("unexpected Responses input: %#v", request)
		}
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"upstream rejected audio"}}`))
	}))
	defer server.Close()
	route := &channel.ResolvedRoute{
		Protocol: llm.AdapterOpenAIResponses, BaseURL: server.URL, UpstreamModel: "custom-alias",
		ModelCapabilitiesJSON: `{"inputModalities":["text","audio"]}`, CatalogInputModalities: []string{"text"},
	}
	file := model.FileObject{FileID: voice.FileID, FileName: voice.FileName, FileCategory: "audio",
		MimeType: "audio/mp3", DetectedMIME: voice.DetectedMIME, StoragePath: voice.StoragePath, SizeBytes: voice.FileSize}
	service := &Service{cfg: config.NewRuntime(config.Config{}), repo: nativeReadinessRepo{owner: 1, files: []model.FileObject{file}},
		routeResolver: &nativeReadinessRoutes{routes: []*channel.ResolvedRoute{route}}, storeProvider: &conversationTestStoreProvider{store: store}}
	ready, err := service.GetNativeReadiness(t.Context(), NativeReadinessInput{UserID: 1, Model: "astra", FileIDs: []string{voice.FileID}})
	if err != nil || len(ready.Files) != 1 || !ready.Files[0].Eligible || len(ready.Issues) != 0 {
		t.Fatalf("explicit audio must pass readiness: %#v, %v", ready, err)
	}
	plan, err := service.buildMessageRoutePrompt(t.Context(), route, messageRoutePromptInput{
		UserContent: "转写这段录音", ConversationFiles: []AttachmentInput{voice},
	})
	if err != nil {
		t.Fatal(err)
	}
	client := infrallm.NewClient(security.OutboundPolicy{})
	defer client.CloseIdleConnections()
	_, err = client.Generate(t.Context(), llm.RouteConfig{Protocol: route.Protocol, BaseURL: route.BaseURL, UpstreamModel: route.UpstreamModel}, llm.GenerateInput{Messages: plan.Messages})
	var upstream *llm.UpstreamError
	if !errors.As(err, &upstream) || upstream.StatusCode != http.StatusBadRequest || upstream.Message != "upstream rejected audio" {
		t.Fatalf("expected the provider's rejection, got %v", err)
	}
}
