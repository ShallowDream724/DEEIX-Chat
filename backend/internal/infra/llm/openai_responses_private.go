package llm

import "slices"

func responsesPublicValue(value any) (any, bool) {
	return responsesPublicValueAt(value, "")
}

func responsesPublicValueAt(value any, field string) (any, bool) {
	switch item := value.(type) {
	case map[string]any:
		var public map[string]any
		for key, child := range item {
			if isResponsesPrivateField(key) || (key == "data" && (field == "reasoning_details" || getString(item["type"]) == "reasoning.encrypted")) {
				if public == nil {
					public = cloneMap(item)
				}
				delete(public, key)
			} else if clean, removed := responsesPublicValueAt(child, key); removed {
				if public == nil {
					public = cloneMap(item)
				}
				public[key] = clean
			}
		}
		if public != nil {
			return public, true
		}
	case []any:
		var public []any
		for index, child := range item {
			if clean, removed := responsesPublicValueAt(child, field); removed {
				if public == nil {
					public = slices.Clone(item)
				}
				public[index] = clean
			}
		}
		if public != nil {
			return public, true
		}
	}
	return value, false
}

func isResponsesPrivateField(key string) bool {
	switch key {
	case "encrypted_content", "encryptedContent", "signature", "thought_signature", "thoughtSignature":
		return true
	default:
		return false
	}
}
