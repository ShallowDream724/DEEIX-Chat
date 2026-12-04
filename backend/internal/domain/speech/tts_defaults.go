package speech

const (
	DefaultDeepSeekTTSVoice   = "stella"
	DefaultMiMoTTSVoice       = "冰糖"
	DefaultMiMoTTSSpeed       = "fast"
	DefaultMiMoTTSStyle       = "自然、明亮、轻盈地朗读，亲切有活力。专业术语吐字清楚，保持自然流畅。忠实朗读原文，不增删内容。中文用普通话，英文按英文发音。"
	MaxMiMoTTSStyleCharacters = 500
	DefaultFishAudioTTSVoice  = "default"
	DefaultFishAudioTTSSpeed  = "normal"
)

func DeepSeekTTSVoices() []Voice {
	return []Voice{{ID: DefaultDeepSeekTTSVoice, Name: "海星"}, {ID: "tide", Name: "暗潮"}}
}

func MiMoTTSVoices() []Voice {
	return []Voice{
		{ID: DefaultMiMoTTSVoice, Name: "冰糖"}, {ID: "茉莉", Name: "茉莉"}, {ID: "苏打", Name: "苏打"}, {ID: "白桦", Name: "白桦"},
		{ID: "Mia", Name: "Mia"}, {ID: "Chloe", Name: "Chloe"}, {ID: "Milo", Name: "Milo"}, {ID: "Dean", Name: "Dean"},
	}
}

func TTSSpeeds() []Voice {
	return []Voice{{ID: "slow", Name: "较慢"}, {ID: "normal", Name: "标准"}, {ID: "fast", Name: "较快"}}
}

// FishTTSSpeeds adds the outer steps only Fish Audio's numeric prosody speed can express.
func FishTTSSpeeds() []Voice {
	return []Voice{{ID: "x-slow", Name: "超慢"}, {ID: "slow", Name: "较慢"}, {ID: "normal", Name: "标准"}, {ID: "fast", Name: "较快"}, {ID: "x-fast", Name: "超快"}}
}
