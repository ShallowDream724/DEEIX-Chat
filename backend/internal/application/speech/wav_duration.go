package speech

import (
	"context"
	"encoding/binary"
	"io"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
)

func (s *Service) storedWAVDuration(ctx context.Context, record domain.Record) int64 {
	if record.ContentType != "audio/wav" {
		return 0
	}
	audio, err := s.store.OpenAudio(ctx, record.ID)
	if err != nil {
		return 0
	}
	defer audio.Close()
	return wavDurationMS(audio, record.Bytes)
}

// Read only the header. For streaming WAV the stored length fixes the unknown
// data chunk size, while a declared size excludes later RIFF chunks.
func wavDurationMS(audio io.Reader, storedBytes int64) int64 {
	limit := min(storedBytes, 64<<10)
	header := &io.LimitedReader{R: audio, N: limit}
	var riff [12]byte
	if _, err := io.ReadFull(header, riff[:]); err != nil || string(riff[:4]) != "RIFF" || string(riff[8:]) != "WAVE" {
		return 0
	}
	var byteRate, blockAlign int64
	var chunk [8]byte
	for {
		if _, err := io.ReadFull(header, chunk[:]); err != nil {
			return 0
		}
		size := int64(binary.LittleEndian.Uint32(chunk[4:]))
		remaining := storedBytes - (limit - header.N)
		switch string(chunk[:4]) {
		case "fmt ":
			var format [16]byte
			if size < int64(len(format)) {
				return 0
			}
			if _, err := io.ReadFull(header, format[:]); err != nil {
				return 0
			}
			byteRate = int64(binary.LittleEndian.Uint32(format[8:12]))
			blockAlign = int64(binary.LittleEndian.Uint16(format[12:14]))
			if blockAlign == 0 || byteRate != int64(binary.LittleEndian.Uint32(format[4:8]))*blockAlign {
				return 0
			}
			size -= int64(len(format))
		case "data":
			if size == 0xffffffff {
				size = remaining
			}
			if byteRate == 0 || size <= 0 || size > remaining || size%blockAlign != 0 {
				return 0
			}
			return (size*1000 + byteRate - 1) / byteRate
		}
		if _, err := io.CopyN(io.Discard, header, size+size%2); err != nil {
			return 0
		}
	}
}
