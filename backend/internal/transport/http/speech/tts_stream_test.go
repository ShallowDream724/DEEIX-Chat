package speech

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	infra "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/speech"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/response"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/transport/http/middleware"
	"github.com/gin-gonic/gin"
	"golang.org/x/net/websocket"
)

const ttsPath = app.APIBasePath + "/speech/tts"

var firstPCM = []byte{1, 2, 3, 4}

func testWAV() []byte {
	wav := make([]byte, 44, 44+len(firstPCM))
	copy(wav, "RIFF")
	binary.LittleEndian.PutUint32(wav[4:], 0xffffffff)
	copy(wav[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(wav[16:], 16)
	binary.LittleEndian.PutUint16(wav[20:], 1)
	binary.LittleEndian.PutUint16(wav[22:], 1)
	binary.LittleEndian.PutUint32(wav[24:], 24_000)
	binary.LittleEndian.PutUint32(wav[28:], 48_000)
	binary.LittleEndian.PutUint16(wav[32:], 2)
	binary.LittleEndian.PutUint16(wav[34:], 16)
	copy(wav[36:], "data")
	binary.LittleEndian.PutUint32(wav[40:], 0xffffffff)
	return append(wav, firstPCM...)
}

type pacedTTSProvider struct {
	ttsProvider
	firstDelay time.Duration
	finish     <-chan struct{}
	requests   atomic.Int32
}

func (p *pacedTTSProvider) Synthesize(ctx context.Context, _ domain.Synthesis) (io.ReadCloser, string, error) {
	p.requests.Add(1)
	reader, writer := io.Pipe()
	go func() {
		defer writer.Close()
		select {
		case <-ctx.Done():
			return
		case <-time.After(p.firstDelay):
		}
		if _, err := writer.Write(testWAV()); err != nil || p.finish == nil {
			return
		}
		select {
		case <-ctx.Done():
		case <-p.finish:
			_, _ = writer.Write(firstPCM)
		}
	}()
	return reader, "audio/wav", nil
}

func setupTTSTransport(t *testing.T, provider domain.Provider) (*app.Service, *gin.Engine, <-chan domain.Usage) {
	t.Helper()
	store, err := infra.NewFileStore(t.TempDir(), 1<<20, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	billing := recordingTestBilling{usages: make(chan domain.Usage, 64)}
	service := app.NewService(t.Context(), func() app.Config {
		return app.Config{SelectedTTSProvider: "deepseek"}
	}, map[string]domain.Provider{"deepseek": provider}, billing, billing, store)
	t.Cleanup(func() { _ = service.Close() })
	router := gin.New()
	router.Use(middleware.CORS("http://localhost"))
	auth := router.Group(app.APIBasePath, func(c *gin.Context) {
		switch c.GetHeader("Authorization") {
		case "Bearer reader":
			c.Set(middleware.ContextKeyUserID, uint(1))
		case "Bearer other":
			c.Set(middleware.ContextKeyUserID, uint(2))
		default:
			response.ErrorWithCode(c, http.StatusUnauthorized, response.CodeAuthInvalidToken)
			c.Abort()
		}
	})
	NewModule(NewHandler(service)).RegisterRoutes(auth, router.Group(app.APIBasePath))
	return service, router, billing.usages
}

func speechRequest(t *testing.T, client *http.Client, url, method, authorization, requestID, accept string) *http.Response {
	t.Helper()
	var body io.Reader
	if method == http.MethodPost {
		payload, err := json.Marshal(TTSInput{Text: "测试 " + requestID, Provider: "deepseek", Format: "wav", RequestID: requestID})
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(t.Context(), method, url, body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+authorization)
	req.Header.Set("Accept", accept)
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func speechMetadata(t *testing.T, res *http.Response) TTSResult {
	t.Helper()
	defer res.Body.Close()
	var envelope struct{ Data TTSResult }
	if res.StatusCode != 200 {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("metadata HTTP %d: %s", res.StatusCode, body)
	}
	if err := json.NewDecoder(res.Body).Decode(&envelope); err != nil || envelope.Data.ID == "" {
		t.Fatalf("invalid metadata: %+v (%v)", envelope, err)
	}
	return envelope.Data
}

func readFirstPCM(t *testing.T, res *http.Response) {
	t.Helper()
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "audio/wav" {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("audio HTTP %d: %s", res.StatusCode, body)
	}
	data := make([]byte, 46)
	if _, err := io.ReadFull(res.Body, data); err != nil || !bytes.Equal(data[44:], firstPCM[:2]) {
		t.Fatalf("missing first PCM: %v (%v)", data[44:], err)
	}
}

func TestTTSNegotiatedWAVKeepsCacheAndBilling(t *testing.T) {
	finish := make(chan struct{})
	provider := &pacedTTSProvider{finish: finish}
	_, router, usages := setupTTSTransport(t, provider)
	server := httptest.NewServer(router)
	defer server.Close()
	client := server.Client()
	client.Timeout = 3 * time.Second
	res := speechRequest(t, client, server.URL+ttsPath, http.MethodPost, "reader", "request-a", "audio/wav")
	defer res.Body.Close()
	id := res.Header.Get(synthesisIDHeader)
	if id == "" || !slices.Contains(res.Header.Values("Access-Control-Expose-Headers"), synthesisIDHeader) {
		t.Fatalf("missing synthesis ID header: %v", res.Header)
	}
	readFirstPCM(t, res)
	other := speechRequest(t, client, server.URL+ttsPath+"/"+id+"/audio", http.MethodGet, "other", "", "")
	other.Body.Close()
	if other.StatusCode != http.StatusNotFound {
		t.Fatalf("different user got %d", other.StatusCode)
	}
	status := func() TTSResult {
		return speechMetadata(t, speechRequest(t, client, server.URL+ttsPath+"/"+id, http.MethodGet, "reader", "", ""))
	}
	if got := status(); got.Status != "pending" || got.DurationMS != 0 {
		t.Fatalf("first PCM waited for completion: %+v", got)
	}
	// A second reader attaches before the producer writes the tail. Both must be
	// woken when bytes arrive even though they share a synthesis and cache record.
	second := speechRequest(t, client, server.URL+ttsPath+"/"+id+"/audio", http.MethodGet, "reader", "", "")
	defer second.Body.Close()
	readFirstPCM(t, second)
	close(finish)
	for _, stream := range []*http.Response{res, second} {
		tail, err := io.ReadAll(stream.Body)
		if err != nil || !bytes.Equal(tail, append(append([]byte{}, firstPCM[2:]...), firstPCM...)) {
			t.Fatalf("incomplete stream tail %v: %v", tail, err)
		}
	}
	if got := status(); got.Status != "complete" || got.AudioBytes != 52 || got.DurationMS != 1 {
		t.Fatalf("invalid final metadata: %+v", got)
	}
	replay := speechMetadata(t, speechRequest(t, client, server.URL+ttsPath, http.MethodPost, "reader", "request-a", "audio/wav"))
	if replay.ID != id || !replay.CacheHit || provider.requests.Load() != 1 {
		t.Fatalf("replay synthesized again: %+v", replay)
	}
	if replay.DurationMS != 1 {
		t.Fatalf("cached duration missing: %+v", replay)
	}
	select {
	case usage := <-usages:
		if usage.Status != "complete" || usage.ActualUnits != 14 {
			t.Fatalf("wrong settlement: %+v", usage)
		}
	default:
		t.Fatal("missing settlement")
	}
	if len(usages) != 0 {
		t.Fatal("settled more than once")
	}
}

// The socket endpoint below exists only inside the latency harness. It uses the
// same authorization, synthesis and growing audio path as HTTP, with a mock
// ticket and no production protocol or routes.
type socketAudioWriter struct{ socket *websocket.Conn }

func (w socketAudioWriter) Write(data []byte) (int, error) {
	if err := websocket.Message.Send(w.socket, data); err != nil {
		return 0, err
	}
	return len(data), nil
}

func TestTTSFirstPCMLatency(t *testing.T) {
	if testing.Short() {
		t.Skip("runs the transport comparison over loopback with injected RTT")
	}
	service, router, _ := setupTTSTransport(t, &pacedTTSProvider{firstDelay: 60 * time.Millisecond})
	router.POST("/latency-ticket", func(c *gin.Context) { c.String(http.StatusOK, "stub-ticket") })
	router.GET("/latency-socket", func(c *gin.Context) {
		if c.Query("ticket") != "stub-ticket" {
			c.Status(http.StatusForbidden)
			return
		}
		websocket.Handler(func(socket *websocket.Conn) {
			var input TTSInput
			if websocket.JSON.Receive(socket, &input) != nil {
				return
			}
			job, err := service.Synthesize(c.Request.Context(), 1, app.TTSInput(input))
			if err == nil {
				_ = service.Audio(c.Request.Context(), 1, job.ID, socketAudioWriter{socket}, func(string) {})
			}
		}).ServeHTTP(c.Writer, c.Request)
	})
	server := httptest.NewServer(router)
	defer server.Close()
	client := server.Client()
	client.Timeout = 4 * time.Second
	for _, rtt := range []time.Duration{80 * time.Millisecond, 200 * time.Millisecond} {
		half := rtt / 2
		httpCall := func(id, method, path, accept string) *http.Response {
			time.Sleep(half)
			response := speechRequest(t, client, server.URL+path, method, "reader", id, accept)
			time.Sleep(half)
			return response
		}
		dial := func() *websocket.Conn {
			res := httpCall("ticket", http.MethodPost, "/latency-ticket", "")
			ticket, err := io.ReadAll(res.Body)
			res.Body.Close()
			if err != nil || res.StatusCode != 200 {
				t.Fatalf("ticket failed: %v", err)
			}
			time.Sleep(half)
			conn, err := websocket.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/latency-socket?ticket="+string(ticket), "", "http://localhost")
			if err != nil {
				t.Fatal(err)
			}
			time.Sleep(half)
			return conn
		}
		readSocket := func(conn *websocket.Conn, id string) {
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(4 * time.Second))
			time.Sleep(half)
			if err := websocket.JSON.Send(conn, TTSInput{Text: id, Provider: "deepseek", Format: "wav", RequestID: id}); err != nil {
				t.Fatal(err)
			}
			var data []byte
			if err := websocket.Message.Receive(conn, &data); err != nil || len(data) < 46 || !bytes.Equal(data[44:46], firstPCM[:2]) {
				t.Fatalf("missing socket PCM: %d (%v)", len(data), err)
			}
			time.Sleep(half)
		}
		for _, name := range []string{"POST+GET", "streaming POST", "warm WS", "cold WS"} {
			var samples []time.Duration
			for iteration := range 5 {
				id := fmt.Sprintf("%v-%s-%d", rtt, name, iteration)
				var warm *websocket.Conn
				if name == "warm WS" {
					warm = dial()
				}
				start := time.Now()
				switch name {
				case "POST+GET":
					result := speechMetadata(t, httpCall(id, http.MethodPost, ttsPath, "application/json"))
					res := httpCall(id, http.MethodGet, result.MediaURL, "")
					readFirstPCM(t, res)
					res.Body.Close()
				case "streaming POST":
					res := httpCall(id, http.MethodPost, ttsPath, "audio/wav")
					readFirstPCM(t, res)
					res.Body.Close()
				case "warm WS":
					readSocket(warm, id)
				case "cold WS":
					readSocket(dial(), id)
				}
				samples = append(samples, time.Since(start))
			}
			slices.Sort(samples)
			t.Logf("RTT %v, %s: median %v (%v–%v, n=%d)", rtt, name, samples[len(samples)/2].Round(time.Millisecond), samples[0].Round(time.Millisecond), samples[len(samples)-1].Round(time.Millisecond), len(samples))
		}
	}
}
