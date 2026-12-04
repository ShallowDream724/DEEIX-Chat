package speech

import (
	"bytes"
	"encoding/binary"
	"testing"
)

func durationTestChunk(name string, size uint32, data []byte) []byte {
	chunk := append([]byte(name), binary.LittleEndian.AppendUint32(nil, size)...)
	chunk = append(chunk, data...)
	if len(data)%2 != 0 {
		chunk = append(chunk, 0)
	}
	return chunk
}

func durationTestWAV(byteRate uint32, chunks ...[]byte) []byte {
	fmt := make([]byte, 16)
	binary.LittleEndian.PutUint16(fmt[0:], 1)
	binary.LittleEndian.PutUint16(fmt[2:], 1)
	binary.LittleEndian.PutUint32(fmt[4:], 24_000)
	binary.LittleEndian.PutUint32(fmt[8:], byteRate)
	binary.LittleEndian.PutUint16(fmt[12:], 2)
	binary.LittleEndian.PutUint16(fmt[14:], 16)
	data := append([]byte("WAVE"), durationTestChunk("fmt ", uint32(len(fmt)), fmt)...)
	for _, chunk := range chunks {
		data = append(data, chunk...)
	}
	return append(binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(data))), data...)
}

func TestWAVDurationMS(t *testing.T) {
	pcm := make([]byte, 72_000)
	data := durationTestChunk("data", uint32(len(pcm)), pcm)
	metadata := durationTestChunk("JUNK", 3, []byte{1, 2, 3})
	for _, tc := range []struct {
		name string
		wav  []byte
		want int64
	}{
		{"declared data after padded metadata", durationTestWAV(48_000, metadata, data, metadata), 1500},
		{"streaming data", durationTestWAV(48_000, metadata, durationTestChunk("data", 0xffffffff, pcm)), 1500},
		{"sub-millisecond data", durationTestWAV(48_000, durationTestChunk("data", 2, pcm[:2])), 1},
		{"invalid byte rate", durationTestWAV(0, data), 0},
		{"incomplete data", durationTestWAV(48_000, durationTestChunk("data", 12, pcm[:2])), 0},
		{"non-WAV", []byte("not WAV data"), 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := wavDurationMS(bytes.NewReader(tc.wav), int64(len(tc.wav))); got != tc.want {
				t.Errorf("duration = %d ms, want %d ms", got, tc.want)
			}
		})
	}
}
