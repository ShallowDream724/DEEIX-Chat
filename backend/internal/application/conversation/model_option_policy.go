package conversation

import (
	"encoding/json"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/pkg/textutil"
	"strings"

	domainchannel "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/channel"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/ports/llm"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/shared/nativetool"
)

const (
	modelOptionPolicyAllowlist = "allowlist"
	modelOptionPolicyDenylist  = "denylist"
	modelOptionPolicyDisabled  = "disabled"
)

var hardDeniedModelOptionPaths = [][]string{
	{"model"},
	{"messages"},
	{"input"},
	{"instructions"},
	{"prompt"},
	{"system"},
	{"systemInstruction"},
	{"headers"},
	{"api_key"},
	{"apiKey"},
	{"base_url"},
	{"baseURL"},
	{"stream"},
	{"previous_response_id"},
	{"prompt_cache_key"},
	{"prompt_cache_options"},
	{"prompt_cache_breakpoint"},
	{"prompt_cache_retention"},
}

type modelOptionPolicyConfig struct {
	Mode                  string
	AllowedPathsJSON      string
	DeniedPathsJSON       string
	ModelCapabilitiesJSON string
	UpstreamModel         string
	// CatalogReasoning 为 models.dev 目录在路由协议上推导出的推理能力，只在模型未显式声明且无法由旧配置推断时生效。
	CatalogReasoning *domainchannel.ReasoningCapability
	// Controls 为用户在模型控件上的选择，只用于聊天链路（resolveChatModelOptions）。
	Controls map[string]any
}

func filterModelOptions(options map[string]any, protocol string, cfg modelOptionPolicyConfig) map[string]any {
	mode := strings.TrimSpace(cfg.Mode)
	if mode == "" {
		mode = modelOptionPolicyAllowlist
	}
	if mode == modelOptionPolicyDisabled {
		return nil
	}

	protocolKey := modelOptionPolicyProtocolKey(protocol)
	defaultOptions := modelCapabilityDefaultOptions(cfg.ModelCapabilitiesJSON)
	policyOptions := mergeModelOptionDefaults(
		defaultOptions,
		options,
		modelCapabilityLockedOptionPaths(cfg.ModelCapabilitiesJSON),
	)
	if len(policyOptions) == 0 {
		return nil
	}
	nativeTools := nativeProviderToolsFromOption(protocolKey, policyOptions["tools"], cfg.ModelCapabilitiesJSON, cfg.UpstreamModel)
	delete(policyOptions, "tools")
	denied := append([][]string{}, hardDeniedModelOptionPaths...)

	var filtered map[string]any
	switch mode {
	case modelOptionPolicyDenylist:
		denied = append(denied, modelOptionPathsForProtocol(cfg.DeniedPathsJSON, protocolKey)...)
		filtered = policyOptions
	default:
		filtered = make(map[string]any)
		for _, path := range modelOptionPathsForProtocol(cfg.AllowedPathsJSON, protocolKey) {
			copyModelOptionPath(filtered, policyOptions, path)
		}
	}

	for _, path := range denied {
		deleteModelOptionPath(filtered, path)
	}
	sanitizeModelOptionValues(filtered, protocolKey)
	if len(nativeTools) > 0 {
		if filtered == nil {
			filtered = make(map[string]any)
		}
		filtered["tools"] = nativeTools
	}
	if len(filtered) == 0 {
		return nil
	}
	return filtered
}

// modelCapabilityDefaultOptions 提取管理员在模型能力 JSON 中声明的默认请求参数。
func modelCapabilityDefaultOptions(raw string) map[string]any {
	value := strings.TrimSpace(raw)
	if value == "" {
		return nil
	}
	var config struct {
		DefaultOptions map[string]any `json:"defaultOptions"`
		NativeToolKeys []string       `json:"nativeToolKeys"`
		NativeTools    []struct {
			Key            string `json:"key"`
			ToolKey        string `json:"toolKey"`
			Enabled        *bool  `json:"enabled"`
			DefaultEnabled *bool  `json:"defaultEnabled"`
		} `json:"nativeTools"`
	}
	if err := json.Unmarshal([]byte(value), &config); err != nil {
		return nil
	}
	defaults := cloneModelOptionMap(config.DefaultOptions)
	if _, explicit := defaults["tools"]; explicit {
		return defaults
	}
	var tools []map[string]any
	add := func(key string) {
		typ := ""
		if key == "deepseek.tool_search" {
			typ = "deepseek_web_search"
		}
		if key == "deepseek.tool_fetch" {
			typ = "deepseek_read_url"
		}
		if typ != "" {
			tools = append(tools, map[string]any{"type": typ})
		}
	}
	if config.NativeTools != nil {
		for _, tool := range config.NativeTools {
			if tool.Enabled != nil && !*tool.Enabled || tool.DefaultEnabled != nil && !*tool.DefaultEnabled {
				continue
			}
			add(textutil.FirstNonEmpty(tool.Key, tool.ToolKey))
		}
	} else {
		for _, key := range config.NativeToolKeys {
			add(key)
		}
	}
	if len(tools) > 0 {
		if defaults == nil {
			defaults = map[string]any{}
		}
		defaults["tools"] = tools
	}
	return defaults
}

func modelCapabilityLockedOptionPaths(raw string) [][]string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return nil
	}
	var config struct {
		LockedOptionPaths []string `json:"lockedOptionPaths"`
	}
	if err := json.Unmarshal([]byte(value), &config); err != nil {
		return nil
	}
	paths := make([][]string, 0, len(config.LockedOptionPaths))
	for _, value := range config.LockedOptionPaths {
		if path := splitModelOptionPath(value); len(path) > 0 {
			paths = append(paths, path)
		}
	}
	return paths
}

// mergeModelOptionDefaults 以能力默认值为基础合并本次显式参数，并对锁定路径恢复默认值。
func mergeModelOptionDefaults(defaults map[string]any, options map[string]any, lockedPaths [][]string) map[string]any {
	merged := cloneModelOptionMap(defaults)
	if merged == nil {
		merged = make(map[string]any, len(options))
	}
	mergeModelOptionMap(merged, options)
	for _, path := range lockedPaths {
		if value, ok := readModelOptionPath(defaults, path); ok {
			writeModelOptionPath(merged, path, cloneModelOptionValue(value))
		}
	}
	if len(merged) == 0 {
		return nil
	}
	return merged
}

// nativeProviderToolsFromOption 将用户 options.tools 收敛为当前协议允许的官方原生工具。
// 普通参数白名单不处理 tools，避免用户通过自由 JSON 绕过官方工具控制。
func nativeProviderToolsFromOption(protocolKey string, raw any, capabilitiesJSON string, upstreamModel ...string) []map[string]any {
	var payloads []map[string]any
	for _, tool := range resolveNativeProviderTools(protocolKey, raw, capabilitiesJSON, upstreamModel...) {
		payloads = append(payloads, tool.payload)
	}
	return payloads
}

type resolvedNativeProviderTool struct {
	payload   map[string]any
	usageKeys map[string]string
}

func resolveNativeProviderTools(protocolKey string, raw any, capabilitiesJSON string, upstreamModel ...string) []resolvedNativeProviderTool {
	rawTools := providerToolOptionPayloads(raw)
	if len(rawTools) == 0 {
		return nil
	}
	allowedTools := nativeToolCapabilitiesForProtocol(nativeToolCapabilitiesFromConfig(capabilitiesJSON, protocolKey), protocolKey)
	model := ""
	if len(upstreamModel) > 0 {
		model = upstreamModel[0]
	}
	allowedTools = nativeToolCapabilitiesForModel(allowedTools, model)
	if len(allowedTools) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(rawTools))
	tools := make([]resolvedNativeProviderTool, 0, len(rawTools))
	usageKeys := make(map[string]string)
	for _, rawTool := range rawTools {
		capability, ok := authorizedNativeToolCapability(rawTool, allowedTools)
		if !ok {
			continue
		}
		tool := nativeProviderToolPayload(rawTool, capability, model)
		// A legacy alias must remain unambiguous after canonicalization too,
		// because dispatch and billing both consume the resulting wire payload.
		canonical, valid := authorizedNativeToolCapability(tool, allowedTools)
		if !valid || canonical.Key != capability.Key {
			continue
		}
		identity := canonical.Identity()
		if _, exists := seen[identity]; exists {
			continue
		}
		seen[identity] = struct{}{}
		keys := nativetool.UsageKeysForTool(canonical.Protocol, canonical.Key, model)
		if canonical.Type != "" {
			if _, exists := keys[canonical.Type]; !exists {
				keys[canonical.Type] = canonical.Key
			}
		}
		for alias, key := range keys {
			if existing, exists := usageKeys[alias]; exists && existing != key {
				usageKeys[alias] = ""
			} else {
				usageKeys[alias] = key
			}
		}
		tools = append(tools, resolvedNativeProviderTool{payload: tool, usageKeys: keys})
	}
	// A counter shared by different billing identities cannot identify the
	// declaration that ran. Drop all of its claimants before dispatch.
	unambiguous := tools[:0]
	for _, tool := range tools {
		valid := true
		for alias := range tool.usageKeys {
			if usageKeys[alias] == "" {
				valid = false
				break
			}
		}
		if valid {
			unambiguous = append(unambiguous, tool)
		}
	}
	return unambiguous
}

func nativeToolCapabilitiesForModel(capabilities []nativeToolCapability, model string) []nativeToolCapability {
	result := make([]nativeToolCapability, 0, len(capabilities))
	for _, capability := range capabilities {
		if !strings.HasPrefix(capability.Key, "deepseek.") {
			result = append(result, capability)
			continue
		}
		for _, definition := range nativeToolDefinitionsByKey(capability.Key) {
			if definition.Protocol != capability.Protocol {
				continue
			}
			if selected, supported := nativetool.DefinitionForModel(definition, model); supported {
				capability.Type = selected.Type
				capability.Payload = nativetool.CanonicalPayload(selected, capability.Payload)
				result = append(result, capability)
			}
			break
		}
	}
	return result
}

func nativeToolCapabilitiesForProtocol(capabilities []nativeToolCapability, protocol string) []nativeToolCapability {
	current := make([]nativeToolCapability, 0, len(capabilities))
	fallback := make([]nativeToolCapability, 0, len(capabilities))
	for _, capability := range capabilities {
		if strings.HasPrefix(capability.Key, "deepseek.") && capability.Protocol != protocol {
			continue
		}
		fallback = append(fallback, capability)
		if capability.Protocol == protocol {
			current = append(current, capability)
		}
	}
	if len(current) > 0 {
		return current
	}
	return fallback
}

func authorizedNativeToolCapability(payload map[string]any, capabilities []nativeToolCapability) (nativeToolCapability, bool) {
	var match nativeToolCapability
	for _, capability := range capabilities {
		if !nativeToolCapabilityMatchesRawTool(capability, payload) {
			continue
		}
		if capability.Key == "" || (match.Key != "" && match.Key != capability.Key) {
			return nativeToolCapability{}, false
		}
		if match.Key == "" {
			match = capability
		}
	}
	return match, match.Key != ""
}

// Use the same resolution and conflict checks as dispatch for usage counters.
func authorizedNativeToolKeys(protocol string, options map[string]any, capabilitiesJSON string, upstreamModel ...string) map[string]string {
	keys := make(map[string]string)
	for _, tool := range resolveNativeProviderTools(modelOptionPolicyProtocolKey(protocol), options["tools"], capabilitiesJSON, upstreamModel...) {
		for alias, billingKey := range tool.usageKeys {
			keys[alias] = billingKey
		}
	}
	return keys
}

func nativeProviderToolPayload(rawTool map[string]any, capability nativeToolCapability, model string) map[string]any {
	payload := mergeNativeToolPayload(rawTool, capability.Payload)
	// Resolve by the authorized provider identity. The Responses transport
	// alone cannot distinguish OpenAI and DeepSeek web_search declarations.
	for _, definition := range nativeToolDefinitionsByKey(capability.Key) {
		if definition.Protocol == capability.Protocol {
			definition, supported := nativetool.DefinitionForModel(definition, model)
			if !supported {
				return nil
			}
			canonical := nativetool.CanonicalPayload(definition, payload)
			// Only the administrator's capability may choose the nested image
			// model. A caller cannot substitute a model through options.tools.
			if definition.Key == "openai.image_generation" && definition.Protocol == "openai_responses" {
				if model := strings.TrimSpace(modelOptionStringValue(capability.Payload["model"])); model != "" {
					canonical["model"] = model
				}
			}
			return canonical
		}
	}
	return payload
}

type nativeToolCapability struct {
	Key      string
	Protocol string
	Type     string
	Payload  map[string]any
}

func (tool nativeToolCapability) Identity() string {
	parts := []string{
		strings.TrimSpace(tool.Key),
		strings.TrimSpace(tool.Protocol),
		strings.TrimSpace(tool.Type),
	}
	if parts[0] != "" {
		return strings.Join(parts, ":")
	}
	return strings.Join(parts[1:], ":")
}

func nativeToolCapabilitiesFromConfig(raw string, protocolKey string) []nativeToolCapability {
	value := strings.TrimSpace(raw)
	if value == "" {
		return nil
	}
	var config struct {
		NativeTools []struct {
			Key            string         `json:"key"`
			ToolKey        string         `json:"toolKey"`
			Protocol       string         `json:"protocol"`
			Protocols      []string       `json:"protocols"`
			Type           string         `json:"type"`
			Enabled        *bool          `json:"enabled"`
			Payload        map[string]any `json:"payload"`
			DefaultEnabled bool           `json:"defaultEnabled"`
		} `json:"nativeTools"`
		NativeToolKeys []string       `json:"nativeToolKeys"`
		DefaultOptions map[string]any `json:"defaultOptions"`
	}
	if err := json.Unmarshal([]byte(value), &config); err != nil {
		return nil
	}
	capabilities := make([]nativeToolCapability, 0, len(config.NativeTools)+len(config.NativeToolKeys))
	seen := make(map[string]struct{})
	addCapability := func(tool nativeToolCapability) {
		tool.Key = strings.TrimSpace(tool.Key)
		if tool.Key == "deepseek.tool_search" || tool.Key == "deepseek.tool_fetch" {
			if definition, ok := nativeToolDefinitionForProtocol(nativeToolDefinitionsByKey(tool.Key), textutil.FirstNonEmpty(tool.Protocol, protocolKey)); ok {
				tool.Protocol = definition.Protocol
				tool.Type = definition.Type
				tool.Payload = nativetool.CanonicalPayload(definition, tool.Payload)
			}
		}
		tool.Protocol = strings.TrimSpace(tool.Protocol)
		// Adapter identity is explicit in saved configuration; runtime option
		// matching shares the established Responses policy and deduplicates aliases.
		if tool.Protocol == llm.AdapterDeepSeekResponses {
			tool.Protocol = llm.OptionPolicyProtocolKey(tool.Protocol)
		}
		tool.Type = strings.TrimSpace(tool.Type)
		if tool.Type == "" {
			tool.Type = strings.TrimSpace(modelOptionStringValue(tool.Payload["type"]))
		}
		if tool.Protocol == "" {
			tool.Protocol = protocolKey
		}
		if tool.Type == "" && len(tool.Payload) == 0 {
			return
		}
		identity := tool.Identity()
		if _, ok := seen[identity]; ok {
			return
		}
		seen[identity] = struct{}{}
		capabilities = append(capabilities, tool)
	}

	for _, item := range config.NativeTools {
		if item.Enabled != nil && !*item.Enabled {
			continue
		}
		key := strings.TrimSpace(item.Key)
		if key == "" {
			key = strings.TrimSpace(item.ToolKey)
		}
		protocols := nativeToolCapabilityProtocols(item.Protocols, item.Protocol)
		definitions := nativeToolDefinitionsByKey(key)
		if key == "deepseek.tool_search" || key == "deepseek.tool_fetch" {
			wireType := textutil.FirstNonEmpty(item.Type, modelOptionStringValue(item.Payload["type"]))
			if wireType == "web_search" || wireType == "web_fetch" || wireType == "tool_fetch" {
				protocols = nativeToolDefinitionProtocols(definitions)
			}
		}
		if len(protocols) == 0 {
			protocols = nativeToolDefinitionProtocols(definitions)
		}
		if len(protocols) == 0 {
			protocols = []string{protocolKey}
		}
		if len(definitions) > 0 {
			for _, protocol := range protocols {
				definition, ok := nativeToolDefinitionForProtocol(definitions, protocol)
				if !ok {
					addCapability(nativeToolCapability{
						Key:      key,
						Protocol: protocol,
						Type:     item.Type,
						Payload:  cloneModelOptionMap(item.Payload),
					})
					continue
				}
				addCapability(nativeToolCapability{
					Key:      key,
					Protocol: textutil.FirstNonEmpty(protocol, definition.Protocol, protocolKey),
					Type:     textutil.FirstNonEmpty(item.Type, definition.Type),
					Payload:  configuredNativeToolPayload(definition, item.Payload),
				})
			}
			continue
		}
		for _, protocol := range protocols {
			addCapability(nativeToolCapability{
				Key:      key,
				Protocol: textutil.FirstNonEmpty(protocol, protocolKey),
				Type:     item.Type,
				Payload:  cloneModelOptionMap(item.Payload),
			})
		}
	}

	for _, key := range config.NativeToolKeys {
		key = strings.TrimSpace(key)
		if key == "" {
			continue
		}
		for _, definition := range nativetool.Definitions() {
			if definition.Key != key {
				continue
			}
			addCapability(nativeToolCapability{
				Key:      definition.Key,
				Protocol: definition.Protocol,
				Type:     definition.Type,
				Payload:  definition.Payload,
			})
		}
	}

	defaultTools := providerToolOptionPayloads(config.DefaultOptions["tools"])
	if protocolKey == "openai_responses" || protocolKey == "openai_chat_completions" {
		for _, tool := range defaultTools {
			if modelOptionStringValue(tool["type"]) == "web_fetch" {
				// Older fetch defaults identify DeepSeek before the shared
				// web_search type can be inferred as an OpenAI capability.
				addCapability(nativeToolCapability{Key: "deepseek.tool_fetch", Protocol: protocolKey, Payload: tool})
				break
			}
		}
	}
	for _, tool := range defaultTools {
		// Explicit provider declarations take precedence over inferring a
		// provider from a shared wire type in legacy default options.
		// Unsupported DeepSeek defaults must not turn into OpenAI tools when
		// the selected route uses Chat Completions.
		declared := false
		for _, capability := range capabilities {
			if capability.Protocol == protocolKey && nativeToolCapabilityMatchesRawTool(capability, tool) {
				declared = true
				break
			}
		}
		if declared {
			continue
		}
		definition, _, ok := nativetool.PayloadFromOption(protocolKey, tool)
		if ok {
			addCapability(nativeToolCapability{
				Key:      definition.Key,
				Protocol: definition.Protocol,
				Type:     definition.Type,
				Payload:  configuredNativeToolPayload(definition, tool),
			})
		}
	}
	return capabilities
}

// Configured payloads come from administrator-owned model capabilities, unlike
// per-message options. Keep the scoped image model without relaxing generic
// denied keys such as headers, input, instructions or model for other tools.
func configuredNativeToolPayload(definition nativetool.Definition, raw map[string]any) map[string]any {
	payload := nativetool.CanonicalPayload(definition, raw)
	if definition.Key == "openai.image_generation" && definition.Protocol == "openai_responses" {
		if model := strings.TrimSpace(modelOptionStringValue(raw["model"])); model != "" {
			payload["model"] = model
		}
	}
	return payload
}

func nativeToolCapabilityProtocols(values []string, single string) []string {
	protocols := make([]string, 0, len(values)+1)
	seen := make(map[string]struct{}, len(values)+1)
	add := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" {
			return
		}
		if _, ok := seen[value]; ok {
			return
		}
		seen[value] = struct{}{}
		protocols = append(protocols, value)
	}
	for _, value := range values {
		add(value)
	}
	add(single)
	return protocols
}

func nativeToolDefinitionsByKey(key string) []nativetool.Definition {
	key = strings.TrimSpace(key)
	if key == "" {
		return nil
	}
	definitions := make([]nativetool.Definition, 0, 2)
	for _, definition := range nativetool.Definitions() {
		if definition.Key == key {
			definitions = append(definitions, definition)
		}
	}
	return definitions
}

func nativeToolDefinitionProtocols(definitions []nativetool.Definition) []string {
	protocols := make([]string, 0, len(definitions))
	seen := make(map[string]struct{}, len(definitions))
	for _, definition := range definitions {
		protocol := strings.TrimSpace(definition.Protocol)
		if protocol == "" {
			continue
		}
		if _, ok := seen[protocol]; ok {
			continue
		}
		seen[protocol] = struct{}{}
		protocols = append(protocols, protocol)
	}
	return protocols
}

func nativeToolDefinitionForProtocol(definitions []nativetool.Definition, protocol string) (nativetool.Definition, bool) {
	protocol = strings.TrimSpace(protocol)
	for _, definition := range definitions {
		if definition.Protocol == protocol {
			return definition, true
		}
	}
	return nativetool.Definition{}, false
}

func nativeToolCapabilityMatchesRawTool(capability nativeToolCapability, rawTool map[string]any) bool {
	rawType := strings.TrimSpace(modelOptionStringValue(rawTool["type"]))
	if capability.Key == "deepseek.tool_search" && (rawType == "web_search" || rawType == "deepseek_web_search") {
		return true
	}
	if capability.Key == "deepseek.tool_fetch" && (rawType == "web_fetch" || rawType == "tool_fetch" || rawType == "deepseek_read_url") {
		return true
	}
	if rawType != "" && capability.Type != "" {
		return rawType == capability.Type
	}
	payloadType := strings.TrimSpace(modelOptionStringValue(capability.Payload["type"]))
	if rawType != "" && payloadType != "" {
		return rawType == payloadType
	}
	if capability.Type != "" {
		if _, ok := rawTool[capability.Type]; ok {
			return true
		}
	}
	for key := range capability.Payload {
		if key == "type" {
			continue
		}
		if _, ok := rawTool[key]; ok {
			return true
		}
	}
	return false
}

func mergeNativeToolPayload(raw map[string]any, base map[string]any) map[string]any {
	payload := cloneModelOptionMap(raw)
	if payload == nil {
		payload = make(map[string]any)
	}
	for _, path := range hardDeniedModelOptionPaths {
		deleteModelOptionPath(payload, path)
	}
	mergeModelOptionMap(payload, base)
	return payload
}

func mergeModelOptionMap(dst map[string]any, src map[string]any) {
	for key, value := range src {
		srcMap, srcIsMap := value.(map[string]any)
		dstMap, dstIsMap := dst[key].(map[string]any)
		if srcIsMap && dstIsMap && dstMap != nil {
			mergeModelOptionMap(dstMap, srcMap)
			continue
		}
		dst[key] = cloneModelOptionValue(value)
	}
}

func modelOptionStringValue(value any) string {
	if typed, ok := value.(string); ok {
		return typed
	}
	return ""
}

// providerToolOptionPayloads 从自由 JSON 中提取 tools 数组对象。
func providerToolOptionPayloads(raw any) []map[string]any {
	switch typed := raw.(type) {
	case []map[string]any:
		return append([]map[string]any(nil), typed...)
	case []any:
		items := make([]map[string]any, 0, len(typed))
		for _, item := range typed {
			if payload, ok := item.(map[string]any); ok {
				items = append(items, payload)
			}
		}
		return items
	default:
		return nil
	}
}

func sanitizeModelOptionValues(options map[string]any, protocolKey string) {
	if len(options) == 0 {
		return
	}
	switch protocolKey {
	case "openai_chat_completions", "openai_responses", "openrouter_responses":
		sanitizeOpenAIServiceTier(options)
	case "xai_video":
		llm.SanitizeXAIVideoOptions(options)
	case "xai_video_extensions":
		llm.SanitizeXAIVideoExtensionOptions(options)
	case "openai_image_generations", "openai_image_edits":
		value, ok := modelParamIntFromOption(options["partial_images"])
		if !ok {
			delete(options, "partial_images")
			return
		}
		if value < 0 || value > 3 {
			delete(options, "partial_images")
		}
	}
}

func sanitizeOpenAIServiceTier(options map[string]any) {
	serviceTier, ok := options["service_tier"]
	if !ok {
		return
	}
	value, ok := serviceTier.(string)
	if !ok {
		delete(options, "service_tier")
		return
	}
	switch strings.TrimSpace(strings.ToLower(value)) {
	case "default", "flex", "priority":
		options["service_tier"] = strings.TrimSpace(strings.ToLower(value))
	default:
		delete(options, "service_tier")
	}
}

func modelParamIntFromOption(value any) (int, bool) {
	switch typed := value.(type) {
	case int:
		return typed, true
	case int64:
		return int(typed), true
	case float64:
		return int(typed), true
	default:
		return 0, false
	}
}

func modelOptionPolicyProtocolKey(protocol string) string {
	return llm.OptionPolicyProtocolKey(protocol)
}

func modelOptionPathsForProtocol(raw string, protocol string) [][]string {
	var config map[string][]string
	if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &config); err != nil {
		return nil
	}
	paths := make([][]string, 0, len(config["default"])+len(config[protocol]))
	for _, value := range append(config["default"], config[protocol]...) {
		if path := splitModelOptionPath(value); len(path) > 0 {
			paths = append(paths, path)
		}
	}
	return paths
}

func splitModelOptionPath(value string) []string {
	value = strings.TrimSpace(value)
	if value == "" || strings.ContainsAny(value, " \t\r\n") {
		return nil
	}
	parts := strings.Split(value, ".")
	for _, part := range parts {
		if part == "" {
			return nil
		}
	}
	return parts
}

func copyModelOptionPath(dst map[string]any, src map[string]any, path []string) {
	value, ok := copyModelOptionValueAtPath(src, path)
	if !ok {
		return
	}
	mergeModelOptionPathValue(dst, value)
}

func copyModelOptionValueAtPath(value any, path []string) (any, bool) {
	if len(path) == 0 {
		return cloneModelOptionValue(value), true
	}
	switch typed := value.(type) {
	case map[string]any:
		child, ok := typed[path[0]]
		if !ok {
			return nil, false
		}
		copied, ok := copyModelOptionValueAtPath(child, path[1:])
		if !ok {
			return nil, false
		}
		return map[string]any{path[0]: copied}, true
	case []any:
		items := make([]any, len(typed))
		matched := false
		for index, item := range typed {
			copied, ok := copyModelOptionValueAtPath(item, path)
			if ok {
				items[index] = copied
				matched = true
			} else {
				items[index] = map[string]any{}
			}
		}
		if !matched {
			return nil, false
		}
		return items, true
	default:
		return nil, false
	}
}

func mergeModelOptionPathValue(dst map[string]any, value any) {
	payload, ok := value.(map[string]any)
	if !ok {
		return
	}
	mergeModelOptionPathMap(dst, payload)
}

func mergeModelOptionPathMap(dst map[string]any, src map[string]any) {
	for key, value := range src {
		if existingMap, ok := dst[key].(map[string]any); ok {
			if incomingMap, ok := value.(map[string]any); ok {
				mergeModelOptionPathMap(existingMap, incomingMap)
				continue
			}
		}
		if existingItems, ok := dst[key].([]any); ok {
			if incomingItems, ok := value.([]any); ok {
				dst[key] = mergeModelOptionPathArray(existingItems, incomingItems)
				continue
			}
		}
		dst[key] = cloneModelOptionValue(value)
	}
}

func mergeModelOptionPathArray(existing []any, incoming []any) []any {
	result := make([]any, len(existing))
	for index, item := range existing {
		result[index] = cloneModelOptionValue(item)
	}
	for index, item := range incoming {
		if index >= len(result) {
			result = append(result, cloneModelOptionValue(item))
			continue
		}
		existingMap, existingOK := result[index].(map[string]any)
		incomingMap, incomingOK := item.(map[string]any)
		if existingOK && incomingOK {
			mergeModelOptionPathMap(existingMap, incomingMap)
			continue
		}
		result[index] = cloneModelOptionValue(item)
	}
	return result
}

func readModelOptionPath(src map[string]any, path []string) (any, bool) {
	if len(path) == 0 {
		return nil, false
	}
	current := src
	for index, segment := range path {
		value, ok := current[segment]
		if !ok {
			return nil, false
		}
		if index == len(path)-1 {
			return value, true
		}
		next, ok := value.(map[string]any)
		if !ok {
			return nil, false
		}
		current = next
	}
	return nil, false
}

func writeModelOptionPath(dst map[string]any, path []string, value any) {
	current := dst
	for index, segment := range path {
		if index == len(path)-1 {
			current[segment] = value
			return
		}
		next, ok := current[segment].(map[string]any)
		if !ok {
			next = make(map[string]any)
			current[segment] = next
		}
		current = next
	}
}

func deleteModelOptionPath(dst map[string]any, path []string) {
	if len(path) == 0 || len(dst) == 0 {
		return
	}
	current := dst
	for index, segment := range path {
		if index == len(path)-1 {
			delete(current, segment)
			return
		}
		next, ok := current[segment].(map[string]any)
		if !ok {
			return
		}
		current = next
	}
}

func cloneModelOptionMap(src map[string]any) map[string]any {
	if src == nil {
		return nil
	}
	dst := make(map[string]any, len(src))
	for key, value := range src {
		dst[key] = cloneModelOptionValue(value)
	}
	return dst
}

func cloneModelOptionValue(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		return cloneModelOptionMap(typed)
	case []any:
		items := make([]any, len(typed))
		for index, item := range typed {
			items[index] = cloneModelOptionValue(item)
		}
		return items
	default:
		return typed
	}
}

// shouldApplyReasoningPassbackRequestOptions 判断本轮是否需要下发厂商私有的回传配套入参。
//
// 三个条件缺一不可：
//   - 回传实际生效（路由能力 AND 用户设置），否则等于付费读历史推理却没有历史推理可读；
//   - 该路由确有配套入参要求；
//   - 本轮真实发送的历史里已存在非空推理。这些入参只影响「历史」思维链的处理方式，
//     首轮或非思考模型下发它没有收益，且能规避自建后端把未知顶层字段判为非法入参。
func shouldApplyReasoningPassbackRequestOptions(
	passbackEnabled bool,
	required map[string]any,
	messages []llm.Message,
) bool {
	if !passbackEnabled || len(required) == 0 {
		return false
	}
	return promptCarriesAssistantReasoning(messages)
}

// promptCarriesAssistantReasoning 判断本轮真实发送的历史里是否已有非空 assistant 推理内容。
func promptCarriesAssistantReasoning(messages []llm.Message) bool {
	for _, item := range messages {
		if item.Role == "assistant" && (strings.TrimSpace(item.ReasoningContent) != "" || len(item.NativeReplay) > 0) {
			return true
		}
	}
	return false
}

// withReasoningPassbackRequestOptions 补齐厂商要求的回传配套入参。
//
// 该入参属于协议正确性而非用户偏好，因此绕过管理员选项白名单——白名单收窄时不应让回传
// 静默退化成「传了字段但模型不读」。但用户或管理员显式声明过的值一律不覆盖：除了已过滤
// 结果，还需回看 rawOptions 与模型能力 defaultOptions，因为白名单模式会把未放行的键丢掉，
// 只看 options 会把管理员刻意设的 false 覆盖成 true。
func withReasoningPassbackRequestOptions(
	options map[string]any,
	required map[string]any,
	rawOptions map[string]any,
	capabilitiesJSON string,
) map[string]any {
	if len(required) == 0 {
		return options
	}
	defaults := modelCapabilityDefaultOptions(capabilitiesJSON)
	for key, value := range required {
		if _, ok := options[key]; ok {
			continue
		}
		if _, ok := rawOptions[key]; ok {
			continue
		}
		if _, ok := defaults[key]; ok {
			continue
		}
		if options == nil {
			options = make(map[string]any, len(required))
		}
		options[key] = value
	}
	return options
}
