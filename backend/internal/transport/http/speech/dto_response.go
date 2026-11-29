package speech

import (
	app "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/speech"
	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
)

type SpeechCapabilitiesResponseDoc struct {
	ErrorMsg string           `json:"errorMsg"`
	Data     app.Capabilities `json:"data"`
}

type SynthesizeSpeechResponseDoc struct {
	ErrorMsg string        `json:"errorMsg"`
	Data     app.TTSResult `json:"data"`
}

type SpeechVoiceList struct {
	Voices []domain.Voice `json:"voices"`
}

type SpeechVoiceListResponseDoc struct {
	ErrorMsg string          `json:"errorMsg"`
	Data     SpeechVoiceList `json:"data"`
}
