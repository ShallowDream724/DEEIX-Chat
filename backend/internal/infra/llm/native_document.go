package llm

import (
	"encoding/base64"
	"strings"

	portllm "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
)

// 原生文件内容块（portllm.ContentPartDocument / Audio / Video）在各协议中的公共字段。
// 只有会话层原生输入策略允许的协议会收到它们，通常 base64 内嵌在请求体中；
// DeepSeek Files 准备步骤会给内容块填入 ProviderFileID，三个对话协议改用文件引用：
//   - PDF：Anthropic document、Gemini inlineData、OpenAI Responses input_file、Chat Completions file；
//   - 音频：Gemini inlineData、OpenAI Responses input_audio.audio_url、Chat Completions input_audio（OpenAI、OpenRouter）；
//   - 视频：Gemini inlineData、OpenRouter Chat Completions video_url。

const defaultNativeDocumentMIME = "application/pdf"

func nativeDocumentMIME(part portllm.ContentPart) string {
	if mime := strings.TrimSpace(part.MimeType); mime != "" {
		return mime
	}
	return defaultNativeDocumentMIME
}

// nativeDocumentFileName 返回 OpenAI 文件内容块要求的文件名；缺失时按 MIME 给出占位名。
func nativeDocumentFileName(part portllm.ContentPart) string {
	if name := strings.TrimSpace(part.FileName); name != "" {
		return name
	}
	return "document.pdf"
}

func nativeDocumentDataURL(part portllm.ContentPart) string {
	return nativeDataURL(nativeDocumentMIME(part), part.Data)
}

// Write directly into the final URL to avoid a second full-size Base64 string.
func nativeDataURL(mime string, data []byte) string {
	var url strings.Builder
	url.Grow(len("data:;base64,") + len(mime) + base64.StdEncoding.EncodedLen(len(data)))
	url.WriteString("data:")
	url.WriteString(mime)
	url.WriteString(";base64,")
	encoder := base64.NewEncoder(base64.StdEncoding, &url)
	// strings.Builder writes cannot fail.
	_, _ = encoder.Write(data)
	_ = encoder.Close()
	return url.String()
}

// nativeAudioFormat 返回 input_audio 的格式名（MIME 子类型，如 audio/mp3 → mp3），缺失时按 wav 处理。
func nativeAudioFormat(part portllm.ContentPart) string {
	mime := strings.ToLower(strings.TrimSpace(part.MimeType))
	if format := strings.TrimPrefix(mime, "audio/"); format != "" && format != mime {
		return format
	}
	return "wav"
}
