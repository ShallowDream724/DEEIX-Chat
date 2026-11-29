package speech

import "encoding/hex"

// ValidFishVoiceID validates the public voice-model ID used as reference_id.
func ValidFishVoiceID(id string) bool {
	if len(id) != 32 {
		return false
	}
	var decoded [16]byte
	_, err := hex.Decode(decoded[:], []byte(id))
	return err == nil
}
