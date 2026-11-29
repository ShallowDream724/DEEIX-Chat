package speech

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/speech"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/pkg/textutil"
	"golang.org/x/text/language"
)

const (
	fishVoicePageSize            = 20
	fishVoiceResponseSizeLimit   = 1 << 20
	fishVoiceDescriptionMaxRunes = 300
	fishVoiceLanguageLimit       = 20
	fishVoiceLanguageMaxBytes    = 64
)

func (f *FishAudio) SearchVoices(ctx context.Context, query string) ([]domain.Voice, error) {
	if strings.TrimSpace(f.cfg.APIKey) == "" {
		return nil, domain.ErrUnavailable
	}
	query = strings.TrimSpace(query)
	if !utf8.ValidString(query) || utf8.RuneCountInString(query) > domain.MaxVoiceQueryRunes {
		return nil, domain.ErrInvalid
	}
	params := url.Values{
		"page_size": {strconv.Itoa(fishVoicePageSize)}, "page_number": {"1"}, "self": {"false"},
	}
	if query != "" {
		params.Set("title", query)
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.endpoint("/model")+"?"+params.Encode(), nil)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid Fish Audio endpoint", domain.ErrInvalid)
	}
	req.Header.Set("Authorization", "Bearer "+f.cfg.APIKey)
	req.Header.Set("Accept", "application/json")
	resp, err := f.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: Fish Audio voice search failed", domain.ErrUnavailable)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, domain.ErrLimited
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: Fish Audio voice search HTTP %d", domain.ErrUnavailable, resp.StatusCode)
	}
	var result struct {
		Items []struct {
			ID          string          `json:"_id"`
			Title       string          `json:"title"`
			Type        string          `json:"type"`
			State       string          `json:"state"`
			Visibility  string          `json:"visibility"`
			TakenDown   bool            `json:"dmca_taken_down"`
			Description json.RawMessage `json:"description"`
			Languages   json.RawMessage `json:"languages"`
		} `json:"items"`
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, fishVoiceResponseSizeLimit+1))
	if err != nil || len(body) > fishVoiceResponseSizeLimit || json.Unmarshal(body, &result) != nil || result.Items == nil {
		return nil, fmt.Errorf("%w: invalid Fish Audio voice search response", domain.ErrUnavailable)
	}
	voices := make([]domain.Voice, 0, fishVoicePageSize)
	seen := make(map[string]bool, fishVoicePageSize)
	for _, item := range result.Items {
		id := strings.ToLower(item.ID)
		name := strings.TrimSpace(item.Title)
		if item.Type != "tts" || item.State != "trained" || item.Visibility != "public" || item.TakenDown || !domain.ValidFishVoiceID(id) || name == "" || seen[id] {
			continue
		}
		seen[id] = true
		voices = append(voices, domain.Voice{
			ID:          id,
			Name:        name,
			Description: fishVoiceDescription(item.Description),
			Languages:   fishVoiceLanguages(item.Languages),
		})
		if len(voices) == fishVoicePageSize {
			break
		}
	}
	return voices, nil
}

func fishVoiceDescription(raw json.RawMessage) string {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	value = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return ' '
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, value)
	return textutil.TruncateTrimmed(strings.Join(strings.Fields(value), " "), fishVoiceDescriptionMaxRunes)
}

func fishVoiceLanguages(raw json.RawMessage) []string {
	var entries []json.RawMessage
	if json.Unmarshal(raw, &entries) != nil {
		return nil
	}
	var tags []string
	seen := make(map[string]bool)
	for _, entry := range entries {
		var value string
		if json.Unmarshal(entry, &value) != nil {
			continue
		}
		value = strings.TrimSpace(value)
		if value == "" || len(value) > fishVoiceLanguageMaxBytes {
			continue
		}
		tag, err := language.Parse(value)
		if err != nil || tag == language.Und {
			continue
		}
		name := tag.String()
		if seen[name] {
			continue
		}
		seen[name] = true
		tags = append(tags, name)
		if len(tags) == fishVoiceLanguageLimit {
			break
		}
	}
	return tags
}
