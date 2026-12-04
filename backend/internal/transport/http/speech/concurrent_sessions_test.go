package speech

import (
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	infra "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/speech"
	"github.com/gin-gonic/gin"
	"golang.org/x/net/websocket"
)

// Echo the audio marker together with the identity received by the provider.
// This catches crossed input streams as well as finals sent to the wrong socket.
type markedStreamProvider struct{ streamProvider }

func (markedStreamProvider) Stream(ctx context.Context, req domain.StreamRequest, audio <-chan []byte, emit func(domain.Event) error) (domain.Transcript, error) {
	var text string
	for {
		select {
		case <-ctx.Done():
			return domain.Transcript{}, ctx.Err()
		case frame, ok := <-audio:
			if !ok {
				return domain.Transcript{Text: text}, nil
			}
			if len(frame) != 2 {
				return domain.Transcript{}, domain.ErrInvalid
			}
			text = fmt.Sprintf("user %d frame %d", req.UserID, frame[1])
			if err := emit(domain.Event{Type: "transcript", Text: text}); err != nil {
				return domain.Transcript{}, err
			}
		}
	}
}

func TestConcurrentSpeechSocketsDeliverEachUsersOwnAudioAndFinal(t *testing.T) {
	for _, channel := range []string{"wetype", "doubao-ime"} {
		t.Run(channel, func(t *testing.T) {
			store, err := infra.NewFileStore(t.TempDir(), 1<<20, time.Hour)
			if err != nil {
				t.Fatal(err)
			}
			service := app.NewService(t.Context(), func() app.Config { return app.Config{SelectedInputProvider: channel} },
				map[string]domain.Provider{channel: markedStreamProvider{}}, testBilling{}, testBilling{}, store)
			t.Cleanup(func() { _ = service.Close() })
			router := gin.New()
			NewModule(NewHandler(service)).RegisterRoutes(router.Group("/unused"), router.Group(app.APIBasePath))
			server := httptest.NewServer(router)
			t.Cleanup(server.Close)
			type client struct {
				socket *websocket.Conn
				id     string
				want   string
			}
			var clients []client
			for user := 1; user <= 5; user++ {
				session, err := service.CreateSession(t.Context(), uint(user), app.SessionInput{Provider: channel, Format: "opus", DraftID: "same-draft"})
				if err != nil {
					t.Fatal(err)
				}
				socket, err := websocket.Dial("ws"+strings.TrimPrefix(server.URL, "http")+session.WSURL, "", server.URL)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = socket.Close() })
				_ = socket.SetDeadline(time.Now().Add(5 * time.Second))
				var event streamEvent
				if err := websocket.JSON.Receive(socket, &event); err != nil || event.Type != "ready" || event.SessionID != session.ID {
					t.Fatalf("ready for user %d: %+v, %v", user, event, err)
				}
				clients = append(clients, client{socket, session.ID, fmt.Sprintf("user %d frame %d", user, 20+user)})
			}
			// All five sessions are live before the first packet. Finish in reverse order.
			for i, client := range clients {
				if err := websocket.Message.Send(client.socket, []byte{0x98, byte(21 + i)}); err != nil {
					t.Fatal(err)
				}
			}
			for i := len(clients) - 1; i >= 0; i-- {
				client := clients[i]
				if err := websocket.JSON.Send(client.socket, map[string]string{"type": "finish"}); err != nil {
					t.Fatal(err)
				}
				for _, kind := range []string{"transcript", "final"} {
					var event streamEvent
					if err := websocket.JSON.Receive(client.socket, &event); err != nil || event.Type != kind || event.SessionID != client.id || event.Text != client.want {
						t.Fatalf("user %d expected %s %q; got %+v, %v", i+1, kind, client.want, event, err)
					}
				}
			}
		})
	}
}
