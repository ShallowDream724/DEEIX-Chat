package conversation

import (
	"encoding/json"
	"io"
	"net/url"
	"path"
	"regexp"
	"strings"
	"unicode"

	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/application/channel"
	domainchannel "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/channel"
	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/conversation"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/config"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/tokenestimate"
)

// Evidence is ordinary context, including on routes with no callable tools.
// Reuse is decided against the execution log independently of these observations.
func (c messageContinuation) evidence(route *channel.ResolvedRoute, cfg config.Config) []string {
	if len(c.calls) == 0 {
		return nil
	}
	window := domainchannel.EffectiveContextBudgetFromCapabilitiesWithFallback(route.UpstreamModel, route.ModelCapabilitiesJSON, cfg.ContextWindowFallbackTokens)
	budget := min(16384, int64(window)/4)
	slots := make([]toolExecutionSlot, len(c.calls))
	activities := make([]string, len(c.calls))
	for i, row := range c.calls {
		slots[i].result.OutputJSON = handoffToolOutput(row)
		// Share the body allowance between the basis and result of each record.
		activities[i], slots[i].result.Error = handoffToolBasis(row)
	}
	const recordOverhead = 40
	overhead := min(budget/2, int64(len(slots))*recordOverhead)
	enforceToolResultAggregateBudget(slots, budget-overhead)
	evidence := make([]string, 0, len(slots))
	for i, slot := range slots {
		row, output, basis := c.calls[i], slot.result.OutputJSON, slot.result.Error
		status := "unknown"
		switch {
		case completedToolCall(row):
			status = "completed"
			if output == "" {
				status = "completed_without_output"
			}
		case row.Status == "failed" || row.Status == "error":
			status = "failed"
		}
		if output != "" && basis == "" {
			basis = "No usable input details are available. The meaning of unlabeled values is unknown."
		}
		var record strings.Builder
		record.WriteString(`<observation status="` + status + `">`)
		if operation := activities[i]; operation != "" {
			record.WriteString("<activity>" + operation + "</activity>")
		}
		if basis != "" {
			record.WriteString("<basis>" + xmlEscapeText(basis) + "</basis>")
		}
		if output != "" {
			record.WriteString("<result>" + xmlEscapeText(output) + "</result>")
		}
		record.WriteString("</observation>")
		cost := tokenestimate.Estimate(record.String() + "\n")
		if cost <= budget {
			evidence = append(evidence, record.String())
			budget -= cost
		}
	}
	return evidence
}

func handoffOperation(row model.ToolCall, input map[string]any) string {
	kind := strings.ToLower(strings.TrimSpace(row.ToolType))
	if kind == "server_tool_use" || kind == "native_tool_use" {
		kind = strings.ToLower(strings.TrimSpace(row.ToolName))
	}
	switch strings.TrimSuffix(strings.TrimSuffix(kind, "_output"), "_call") {
	case "code_interpreter", "code_execution":
		return "Code execution activity"
	case "web_search", "google_search", "x_search", "deepseek_web_search":
		action, _ := input["action"].(map[string]any)
		for _, operation := range []any{action["type"], input["action"], input["type"]} {
			switch operation {
			case "open_page", "read_link":
				return "Web retrieval activity"
			case "find_in_page":
				return "Web page search activity"
			}
		}
		return "Web search activity"
	case "web_fetch", "url_context", "deepseek_read_url":
		return "Web retrieval activity"
	case "file_search", "attachment_search", "collections_search":
		return "Document search activity"
	case "shell", "local_shell":
		return "Shell activity"
	default:
		return ""
	}
}

var (
	handoffCredentialText = regexp.MustCompile(`(?i)(?:\b(?:authorization|credentials?|api[-_ ]?key|password|passwd|secret|(?:access|auth|refresh|session)[-_ ]?token|cookies?)\s*[:=]|\bbearer\s+\S+|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)`)
	handoffURL            = regexp.MustCompile(`https?://[^\s<>"']+`)
	handoffArithmetic     = regexp.MustCompile(`(?m)^[ \t]*print\([ \t]*([0-9][0-9.+*/%() \t-]{0,100})\)[ \t]*$`)
	handoffFileRead       = regexp.MustCompile(`\b(?:open|read_csv|read_excel|read_json|read_parquet|read_table)\([ \t]*["']([^"'\r\n]+)["']`)
)

func handoffToolBasis(row model.ToolCall) (string, string) {
	var input any
	if !row.InputOmitted {
		input = decodeHandoffJSON(row.InputJSON)
	}
	data, _ := input.(map[string]any)
	operation := handoffOperation(row, data)
	if query, ok := input.(string); ok && operation == "Web search activity" {
		data = map[string]any{"query": query}
	}
	var candidates []map[string]any
	if action, ok := data["action"].(map[string]any); ok {
		candidates = append(candidates, action)
	}
	candidates = append(candidates, data)
	if completedToolCall(row) && !row.OutputOmitted && strings.HasPrefix(operation, "Web ") {
		if output, ok := decodeHandoffJSON(row.OutputJSON).(map[string]any); ok {
			if action, ok := output["action"].(map[string]any); ok {
				candidates = append(candidates, action)
			}
			candidates = append(candidates, output)
		}
	}
	var details []string
	for _, field := range []struct {
		label  string
		format func(any) string
		keys   []string
	}{
		{"Object", handoffDetailText, []string{"object", "table", "dataset"}},
		{"File", handoffFilename, []string{"file", "filename", "file_name", "path"}},
		{"File version", handoffDetailText, []string{"file_version"}},
		{"Recorded query", handoffQueryText, []string{"query", "queries", "search_query"}},
		{"Recorded filter", handoffFilterText, []string{"filter", "filters", "where", "pattern", "criteria"}},
		{"Recorded expression", handoffDetailText, []string{"expression", "formula"}},
		{"Referenced page", handoffURLDetail, []string{"url", "urls"}},
	} {
		if value := firstHandoffDetail(candidates, field.format, field.keys); value != "" {
			details = append(details, field.label+": "+value)
		}
	}
	if operation == "Code execution activity" || row.MCPServerID != 0 {
		if code, ok := data["code"].(string); ok {
			if match := handoffArithmetic.FindStringSubmatch(code); len(match) > 1 {
				details = append(details, "Arithmetic expression found in code: "+strings.TrimSpace(match[1]))
			}
			if match := handoffFileRead.FindStringSubmatch(code); len(match) > 1 {
				if file := handoffFilename(match[1]); file != "" {
					details = append(details, "File reference found in code: "+file)
				}
			}
		}
	}
	return operation, strings.Join(details, "\n")
}

func firstHandoffDetail(candidates []map[string]any, format func(any) string, keys []string) string {
	for _, source := range candidates {
		for _, key := range keys {
			if value := format(source[key]); value != "" {
				return value
			}
		}
	}
	return ""
}

func handoffFilename(value any) string {
	name, _ := value.(string)
	if strings.Contains(name, "://") || strings.ContainsAny(name, "?#%") {
		return ""
	}
	name = path.Base(strings.ReplaceAll(strings.TrimSpace(name), `\`, "/"))
	if name == "." || name == ".." || name == "/" || strings.HasPrefix(name, ".") {
		return ""
	}
	return handoffDetailText(name)
}

func handoffDetailText(value any) string {
	text, _ := value.(string)
	text = strings.TrimSpace(text)
	if len(text) > 512 || strings.Contains(text, "://") || strings.ContainsFunc(text, unicode.IsControl) || handoffCredentialText.MatchString(text) || modelToolOutputForModel(text) != text {
		return ""
	}
	return text
}

func handoffQueryText(value any) string {
	queries, ok := value.([]any)
	if !ok {
		return handoffDetailText(value)
	}
	var kept []string
	for _, query := range queries {
		if text := handoffDetailText(query); text != "" {
			kept = append(kept, text)
		}
	}
	return handoffDetailText(strings.Join(kept, " | "))
}

func handoffFilterText(value any) string {
	switch value.(type) {
	case map[string]any, []any:
		clean, _ := sanitizeHandoffValue(value, true)
		encoded, _ := json.Marshal(clean)
		if clean == nil || string(encoded) == "{}" || string(encoded) == "[]" {
			return ""
		}
		return handoffDetailText(string(encoded))
	default:
		return handoffDetailText(value)
	}
}

func decodeHandoffJSON(raw string) any {
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.UseNumber()
	var value any
	if decoder.Decode(&value) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		return nil
	}
	return value
}

func handoffToolOutput(row model.ToolCall) string {
	raw := portableToolOutput(row)
	value := decodeHandoffJSON(raw)
	if value == nil {
		if raw == "null" || handoffCredentialText.MatchString(raw) {
			return ""
		}
		return handoffURL.ReplaceAllStringFunc(raw, handoffPublicURL)
	}
	clean, changed := sanitizeHandoffValue(value, false)
	if clean == nil {
		return ""
	}
	if !changed {
		return raw
	}
	encoded, err := json.Marshal(clean)
	if err != nil || string(encoded) == "{}" || string(encoded) == "[]" {
		return ""
	}
	return string(encoded)
}

// Business result fields can have arbitrary keys. Drop known protocol and
// credential fields while keeping payload values as data, including numbers.
func sanitizeHandoffValue(value any, input bool) (any, bool) {
	switch item := value.(type) {
	case map[string]any:
		if field, ok := item["field"].(string); ok && sensitiveHandoffKey(field) {
			return nil, true
		}
		_, hasArguments := item["arguments"]
		changed := false
		for key, child := range item {
			if sensitiveHandoffKey(key) || handoffCredentialText.MatchString(key) || hasArguments && (key == "name" || key == "tool_name") {
				delete(item, key)
				changed = true
				continue
			}
			clean, edited := sanitizeHandoffValue(child, input)
			if edited && clean == nil {
				delete(item, key)
			} else if edited {
				item[key] = clean
			}
			changed = changed || edited
		}
		if changed && len(item) == 0 {
			return nil, true
		}
		return item, changed
	case []any:
		changed := false
		kept := item[:0]
		for _, child := range item {
			clean, edited := sanitizeHandoffValue(child, input)
			if !edited || clean != nil {
				kept = append(kept, clean)
			}
			changed = changed || edited
		}
		if changed && len(kept) == 0 {
			return nil, true
		}
		return kept, changed
	case string:
		if handoffCredentialText.MatchString(item) {
			return nil, true
		}
		if strings.Contains(item, "://") {
			if input {
				return nil, true
			}
			clean := handoffURL.ReplaceAllStringFunc(item, handoffPublicURL)
			return clean, clean != item
		}
	}
	return value, false
}

func sensitiveHandoffKey(key string) bool {
	key = strings.Map(func(r rune) rune {
		if r == '-' || r == '_' || unicode.IsSpace(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, key)
	switch key {
	case "authorization", "proxyauthorization", "apikey", "xapikey", "accesskey", "password", "passwd", "secret", "credentials", "credential", "headers", "cookie", "cookies", "setcookie", "token", "authtoken", "accesstoken", "refreshtoken", "sessiontoken", "privatekey",
		"signature", "thoughtsignature", "encryptedcontent", "reasoningcontent", "reasoningdetails", "callid", "toolcallid", "tooluseid", "provideritemid", "containerid", "responseid", "previousresponseid", "sandboxid", "functioncall", "functioncalls", "toolcall", "toolcalls", "servertoolcalls", "arguments":
		return true
	}
	return false
}

func handoffURLDetail(value any) string {
	if urls, ok := value.([]any); ok {
		var pages []string
		for _, item := range urls {
			if raw, ok := item.(string); ok {
				if page := handoffPublicURL(raw); page != "" {
					pages = append(pages, page)
				}
			}
		}
		return strings.Join(pages, " | ")
	}
	raw, _ := value.(string)
	return handoffPublicURL(raw)
}

func handoffPublicURL(raw string) string {
	address, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || address.Hostname() == "" || (address.Scheme != "https" && address.Scheme != "http") ||
		strings.ContainsAny(raw, " \t\r\n") || strings.ContainsFunc(address.Path, unicode.IsControl) || handoffCredentialText.MatchString(address.Host+address.Path) {
		return ""
	}
	address.User = nil
	address.RawQuery = ""
	address.ForceQuery = false
	address.Fragment = ""
	address.RawFragment = ""
	return address.String()
}
