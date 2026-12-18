package upload

import (
	"bytes"
	"context"
	"encoding/binary"
	"testing"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
)

func TestUploadWAVCanonicalizesDetectedSignatureBeforeAllowlist(t *testing.T) {
	audio := make([]byte, 44+640)
	copy(audio, "RIFF")
	binary.LittleEndian.PutUint32(audio[4:], uint32(len(audio)-8))
	copy(audio[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(audio[16:], 16)
	binary.LittleEndian.PutUint16(audio[20:], 1)
	binary.LittleEndian.PutUint16(audio[22:], 1)
	binary.LittleEndian.PutUint32(audio[24:], 16000)
	binary.LittleEndian.PutUint32(audio[28:], 32000)
	binary.LittleEndian.PutUint16(audio[32:], 2)
	binary.LittleEndian.PutUint16(audio[34:], 16)
	copy(audio[36:], "data")
	binary.LittleEndian.PutUint32(audio[40:], 640)
	for _, fileName := range []string{"voice.wav", "renamed.txt"} {
		t.Run(fileName, func(t *testing.T) {
			cfg := config.Config{MaxUploadFileBytes: 1 << 20, UserStorageQuotaBytes: 10 << 20, FileAllowedMIMETypes: "audio/wav"}
			service := NewServiceWithRuntime(config.NewRuntime(cfg), newUploadTestRepo(), nil, Hooks{}, ErrorSet{}, "test")
			service.SetObjectStoreProvider(uploadTestStoreProvider{store: newUploadTestStore()})
			result, err := service.UploadFile(context.Background(), UploadFileInput{UserID: 1, Purpose: "chat", FileName: fileName, MimeType: "audio/wave", DeclaredSize: int64(len(audio)), Reader: bytes.NewReader(audio)})
			if err != nil {
				t.Fatal(err)
			}
			if result.File.DetectedMIME != "audio/wav" || result.File.MimeType != "audio/wave" || result.File.FileCategory != fileCategoryAudio {
				t.Fatalf("unexpected WAV metadata: declared=%s detected=%s category=%s", result.File.MimeType, result.File.DetectedMIME, result.File.FileCategory)
			}
		})
	}
}

func TestWAVAllowlistAcceptsEquivalentMIMENames(t *testing.T) {
	for _, alias := range []string{"audio/wav", "audio/wave", "audio/x-wav", "audio/vnd.wave"} {
		cfg := config.Config{FileAllowedMIMETypes: alias}
		if !isAllowedMIME("audio/wav", cfg) || !isAllowedMIME(alias, config.Config{FileAllowedMIMETypes: "audio/wav"}) {
			t.Fatalf("WAV alias %q was rejected", alias)
		}
		if isAllowedMIME("audio/mpeg", cfg) {
			t.Fatalf("WAV allowlist admitted another audio format")
		}
	}
}

func TestAudioUploadDistinguishesContainerTracksAndAliases(t *testing.T) {
	// WebM header, streaming Segment, Tracks and one or two TrackEntry elements.
	const webm = "\x1a\x45\xdf\xa3\x87\x42\x82\x84webm\x18\x53\x80\x67\xff\x16\x54\xae\x6b"
	const audio = "\xae\x83\x83\x81\x02"
	const video = "\xae\x83\x83\x81\x01"
	for _, tc := range []struct{ name, data, want string }{
		{"voice.mp3", "ID3 audio", "audio/mpeg"},
		{"voice.m4a", "\x00\x00\x00\x14ftypM4A \x00\x00\x00\x00mp42", "audio/mp4"},
		{"renamed.m4a", "\x00\x00\x00\x14ftypisom\x00\x00\x00\x00mp42", "video/mp4"},
		{"voice.webm", webm + "\x85" + audio, "audio/webm"},
		{"mixed.webm", webm + "\x8a" + audio + video, "video/webm"},
		{"truncated.webm", webm + "\x8a" + audio, "video/webm"},
	} {
		if got := detectContentMIME([]byte(tc.data), "audio/mp3", tc.name); got != tc.want {
			t.Errorf("%s: detected %q, want %q", tc.name, got, tc.want)
		}
	}
	cfg := config.Config{FileAllowedMIMETypes: "audio/mp3"}
	if !isAllowedMIME("audio/mpeg", cfg) || isAllowedMIME("audio/mp4", cfg) {
		t.Fatal("MP3 aliases must match without allowing other formats")
	}
}
