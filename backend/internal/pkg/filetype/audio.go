package filetype

import (
	"bytes"
	"encoding/binary"
	"math/bits"
	"strings"
)

// NormalizeAudioMIME keeps upload policies and inline audio URLs on the same
// media types. Protocols that use a short format name translate it separately.
func NormalizeAudioMIME(raw string) string {
	value, _, _ := strings.Cut(raw, ";")
	value = strings.ToLower(strings.TrimSpace(value))
	switch value {
	case "audio/mp3", "audio/x-mp3", "audio/mpeg3", "audio/x-mpeg-3":
		return "audio/mpeg"
	case "audio/wave", "audio/x-wav", "audio/vnd.wave":
		return "audio/wav"
	case "audio/m4a", "audio/x-m4a":
		return "audio/mp4"
	case "audio/x-aiff":
		return "audio/aiff"
	case "audio/x-flac":
		return "audio/flac"
	default:
		return value
	}
}

// AudioContainerMIME refines formats that net/http can report as video even
// for audio-only recordings. Never classify a mixed WebM by its first track.
func AudioContainerMIME(header []byte) string {
	if len(header) >= 16 && string(header[4:12]) == "ftypM4A " {
		if size := binary.BigEndian.Uint32(header); size >= 16 && size%4 == 0 && uint64(size) <= uint64(len(header)) {
			return "audio/mp4"
		}
	}
	if !bytes.HasPrefix(header, []byte("\x1a\x45\xdf\xa3")) {
		return ""
	}
	_, doc, rest := webmElement(header)
	if string(webmChild(doc, 0x4282)) != "webm" { // DocType
		return ""
	}
	segment := webmChild(rest, 0x18538067)
	tracks := webmChild(segment, 0x1654ae6b)
	audio := false
	for len(tracks) > 0 {
		id, entry, next := webmElement(tracks)
		tracks = next
		if id == 0 {
			return ""
		}
		if id != 0xae { // TrackEntry
			continue
		}
		kind := webmChild(entry, 0x83) // TrackType
		if len(kind) != 1 || kind[0] != 2 {
			return ""
		}
		audio = true
	}
	if audio {
		return "audio/webm"
	}
	return ""
}

func webmChild(data []byte, target uint32) []byte {
	for len(data) > 0 {
		id, value, next := webmElement(data)
		if id == target {
			return value
		}
		data = next
	}
	return nil
}

// Read a single EBML element from the bounded upload header. Only the outer
// Segment may extend past it (including a streaming, unknown-size Segment).
func webmElement(data []byte) (uint32, []byte, []byte) {
	if len(data) < 2 {
		return 0, nil, nil
	}
	n := bits.LeadingZeros8(data[0]) + 1
	if n > 4 || n >= len(data) {
		return 0, nil, nil
	}
	var id uint32
	for _, b := range data[:n] {
		id = id<<8 | uint32(b)
	}
	data = data[n:]
	n = bits.LeadingZeros8(data[0]) + 1
	if n > 8 || n > len(data) {
		return 0, nil, nil
	}
	size := uint64(data[0] & (0xff >> n))
	for _, b := range data[1:n] {
		size = size<<8 | uint64(b)
	}
	data = data[n:]
	if size > uint64(len(data)) || size == 1<<(7*n)-1 {
		if id != 0x18538067 {
			return 0, nil, nil
		}
		return id, data, nil
	}
	return id, data[:size], data[size:]
}
