package conversation

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/html"
)

var (
	cameraAnswerPrefix     = regexp.MustCompile(`(?i)^\s*(?:参考答案|正确答案|答案|答|answers?)\s*[:：.．]?\s*`)
	cameraAnalysisPrefix   = regexp.MustCompile(`(?i)^\s*(?:试题分析|答案解析|解析|分析|详解|explanation|analysis)\s*[:：.．]?\s*`)
	cameraRationale        = regexp.MustCompile(`(?i)因为|由于|所以|可得|从而|因此|得出|推导|由此|根据|解[：:]|推理|\b(?:because|therefore|hence|since|thus|implies|step\s+[0-9]+)\b`)
	cameraChoiceConclusion = regexp.MustCompile(`(?i)^(?:(?:故|所以|因此)?选(?:择)?|应选|(?:therefore|thus)?(?:choose|option))?([a-h](?:[、,，/][a-h])*)[。.!！]?$\s*`)
)

func cameraQuickCandidateEligible(input CameraQuickAnalysisInput) bool {
	for _, value := range []string{input.Question, input.Answer, input.Analysis, input.QuestionText, input.AnswerText} {
		if len(value) > 24<<10 || !utf8.ValidString(value) {
			return false
		}
	}
	question, _ := cameraCandidateText(input.Question)
	answer, unknownAnswer := cameraCandidateText(input.Answer)
	analysis, unknownAnalysis := cameraCandidateText(input.Analysis)
	answer = strings.TrimSpace(cameraAnswerPrefix.ReplaceAllString(answer, ""))
	analysis = strings.TrimSpace(cameraAnalysisPrefix.ReplaceAllString(analysis, ""))
	if unknownAnswer || unknownAnalysis || (question == "" && !containsPhotoRole(input.PhotoRoles, "candidate_question")) ||
		cameraCandidatePlaceholder(answer) || cameraRationale.MatchString(answer) || utf8.RuneCountInString(answer) > 220 {
		return false
	}
	// An answer can be short prose or a formula. Several complete sentences or
	// a chain of equations are evidence of an existing explanation.
	if strings.Count(answer, "。")+strings.Count(answer, ". ")+strings.Count(answer, "；") > 1 || strings.Count(answer, "=") > 2 {
		return false
	}
	analysis = cameraAnswerPrefix.ReplaceAllString(analysis, "")
	return cameraCandidatePlaceholder(analysis) || cameraCandidateConclusion(analysis) == cameraCandidateConclusion(answer)
}

func containsPhotoRole(roles []string, wanted string) bool {
	for _, role := range roles {
		if role == wanted {
			return true
		}
	}
	return false
}

func cameraCandidatePlaceholder(raw string) bool {
	switch cameraCandidateConclusion(raw) {
	case "", "略", "详见答案", "见答案", "暂无解析", "无", "暂无", "无解析", "omitted", "n/a", "none", "noexplanation":
		return true
	default:
		return false
	}
}

func cameraCandidateConclusion(raw string) string {
	raw = strings.ToLower(strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || strings.ContainsRune(".。；;，,：:", r) {
			return -1
		}
		return r
	}, raw))
	if parts := cameraChoiceConclusion.FindStringSubmatch(raw); len(parts) > 0 {
		return parts[1]
	}
	return raw
}

func cameraQuickPlain(normalized, raw string) string {
	if strings.TrimSpace(normalized) != "" {
		// Normalized mobile fields preserve MathML/LaTeX and image markers.
		return strings.TrimSpace(normalized)
	}
	text, _ := cameraCandidateText(raw)
	return text
}

// Candidate HTML comes from the question bank. Read its visible text and
// recognized formula alternatives without fetching any URLs or executing HTML.
func cameraCandidateText(raw string) (text string, unverifiedVisual bool) {
	if !strings.Contains(raw, "<") {
		return strings.Join(strings.Fields(raw), " "), false
	}
	doc, err := html.Parse(strings.NewReader(raw))
	if err != nil {
		return "", true
	}
	var value strings.Builder
	var visit func(*html.Node)
	visit = func(node *html.Node) {
		if node.Type == html.TextNode {
			value.WriteString(node.Data)
		}
		if node.Type == html.ElementNode {
			switch node.Data {
			case "script", "style", "template", "noscript":
				return
			case "img", "svg", "canvas", "picture", "video", "audio", "iframe", "object":
				for _, attr := range node.Attr {
					if (attr.Key == "data-latex" || attr.Key == "data-tex") && strings.TrimSpace(attr.Val) != "" {
						value.WriteString(" " + attr.Val + " ")
						return
					}
				}
				unverifiedVisual = true
				return
			case "br", "p", "div", "li", "td", "tr":
				value.WriteByte(' ')
			}
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			visit(child)
		}
	}
	visit(doc)
	return strings.Join(strings.Fields(value.String()), " "), unverifiedVisual
}
