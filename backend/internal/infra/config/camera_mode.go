package config

import (
	"encoding/json"
	"errors"
	"strings"
)

type CameraModeOptions struct {
	Controls        map[string]any   `json:"controls"`
	Tools           []map[string]any `json:"tools"`
	MCPToolIDs      []uint           `json:"mcpToolIDs"`
	SearchMCPToolID uint             `json:"searchMCPToolID"`
}

func ParseCameraModeOptions(raw string) (CameraModeOptions, error) {
	var options CameraModeOptions
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return options, nil
	}
	invalid := errors.New("invalid camera explanation mode options")
	if len(raw) > 32768 || !strings.HasPrefix(raw, "{") || !json.Valid([]byte(raw)) {
		return options, invalid
	}
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&options); err != nil {
		return options, invalid
	}
	if len(options.Controls) > 64 || len(options.Tools) > 32 || len(options.MCPToolIDs) > 128 {
		return options, invalid
	}
	for id, value := range options.Controls {
		if id == "" || len(id) > 128 {
			return options, invalid
		}
		switch value.(type) {
		case string, float64, bool:
		default:
			return options, invalid
		}
	}
	if options.MCPToolIDs != nil && options.SearchMCPToolID != 0 {
		allowed := false
		for _, id := range options.MCPToolIDs {
			if id == options.SearchMCPToolID {
				allowed = true
				break
			}
		}
		if !allowed {
			return options, invalid
		}
	}
	return options, nil
}
