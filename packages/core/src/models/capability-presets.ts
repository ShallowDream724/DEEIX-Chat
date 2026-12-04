export type ModelCapabilityPreset = {
  id: string;
  label?: string;
  provider?: string;
  protocol: string;
  protocols?: string[];
  payload: Record<string, unknown>;
};

const OPENAI_WEB_SEARCH_NATIVE_TOOL = {
  key: "openai.web_search",
  protocols: ["openai_chat_completions", "openai_responses"],
  label: "Web Search",
  enabled: true,
  defaultEnabled: true,
  payload: {
    type: "web_search",
  },
  provider: "OpenAI",
  type: "web_search",
  description: "OpenAI hosted web search.",
};

// Presets declare the unified `reasoning` capability instead of native effort controls; the backend
// maps the selected level to each protocol's native parameter.
const OPENAI_REASONING = {
  format: "openai",
  levels: ["none", "minimal", "low", "medium", "high", "xhigh"],
  default: "high",
};

const XAI_IMAGE_ASPECT_RATIOS = [
  "auto",
  "1:1",
  "3:4",
  "4:3",
  "9:16",
  "16:9",
  "2:3",
  "3:2",
  "9:19.5",
  "19.5:9",
  "9:20",
  "20:9",
  "1:2",
  "2:1",
];
const XAI_IMAGE_RESOLUTIONS = ["1k", "2k"];
const XAI_VIDEO_ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
const XAI_VIDEO_DURATIONS = Array.from({ length: 15 }, (_, index) => String(index + 1));
const XAI_VIDEO_EXTENSION_DURATIONS = Array.from({ length: 9 }, (_, index) => String(index + 2));
const XAI_VIDEO_RESOLUTIONS = ["480p", "720p", "1080p"];

const XAI_IMAGE_OPTION_CONTROLS = [
  {
    path: "aspect_ratio",
    type: "select",
    label: "Aspect Ratio",
    options: XAI_IMAGE_ASPECT_RATIOS,
  },
  {
    path: "n",
    type: "number",
    label: "Image Count",
    description: "Number of images to generate, from 1 to 10.",
  },
  {
    path: "resolution",
    type: "select",
    label: "Resolution",
    options: XAI_IMAGE_RESOLUTIONS,
  },
  {
    path: "response_format",
    type: "select",
    label: "Response Format",
    options: ["url", "b64_json"],
  },
];

// Enum values for OpenRouter's unified image endpoint come from its Image API OpenAPI spec (ImageGenerationRequest).
const OPENROUTER_IMAGE_ASPECT_RATIOS = [
  "auto",
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
  "4:5",
  "5:4",
  "1:2",
  "2:1",
  "1:4",
  "4:1",
  "1:8",
  "8:1",
  "9:19.5",
  "19.5:9",
  "9:20",
  "20:9",
  "9:21",
  "21:9",
];
const OPENROUTER_IMAGE_RESOLUTIONS = ["512", "1K", "2K", "4K"];
const OPENROUTER_IMAGE_QUALITIES = ["auto", "low", "medium", "high", "xhigh", "max"];
// svg is vector output, which the media persistence pipeline doesn't support (the backend drops it), so it is not offered as a preset.
const OPENROUTER_IMAGE_OUTPUT_FORMATS = ["png", "jpeg", "webp"];

const OPENROUTER_IMAGE_OPTION_CONTROLS = [
  {
    path: "aspect_ratio",
    type: "select",
    label: "Aspect Ratio",
    options: OPENROUTER_IMAGE_ASPECT_RATIOS,
  },
  {
    path: "resolution",
    type: "select",
    label: "Resolution",
    options: OPENROUTER_IMAGE_RESOLUTIONS,
  },
  {
    path: "quality",
    type: "select",
    label: "Quality",
    options: OPENROUTER_IMAGE_QUALITIES,
  },
  {
    path: "output_format",
    type: "select",
    label: "Output Format",
    options: OPENROUTER_IMAGE_OUTPUT_FORMATS,
  },
  {
    path: "n",
    type: "number",
    label: "Image Count",
    description: "Upper bound on images to generate, from 1 to 10. Single-image providers reject n > 1.",
  },
];

// OpenAI Images API values for the gpt-image family; dall-e models take other sizes and qualities,
// so no defaults are set and nothing is sent until a value is picked.
const OPENAI_IMAGE_OPTION_CONTROLS = [
  {
    path: "size",
    type: "select",
    label: "Size",
    options: ["auto", "1024x1024", "1536x1024", "1024x1536"],
  },
  {
    path: "quality",
    type: "select",
    label: "Quality",
    options: ["auto", "low", "medium", "high"],
  },
  {
    path: "background",
    type: "select",
    label: "Background",
    options: ["auto", "transparent", "opaque"],
  },
  {
    path: "output_format",
    type: "select",
    label: "Output Format",
    options: ["png", "jpeg", "webp"],
  },
  {
    path: "n",
    type: "number",
    label: "Image Count",
    description: "Number of images to generate, from 1 to 10.",
  },
];

// Common raster sizes, not a closed API enum: administrators can add custom WIDTHxHEIGHT values.
// Keep these model-specific presets separate from the older GPT Image protocol defaults.
const IMAGE_26_SIZES = [
  "auto",
  "1024x1024", "1024x768", "768x1024", "1280x720", "720x1280",
  "1536x1024", "1024x1536", "1536x864", "864x1536", "1536x1536",
  "2048x2048", "2048x1536", "1536x2048", "2048x1152", "1152x2048",
  "2048x1024", "1024x2048", "2560x1440", "1440x2560",
  "2560x1920", "1920x2560", "2560x2048", "2048x2560", "2560x2560",
  "2880x2880", "2880x2160", "2160x2880", "3072x2048", "2048x3072",
  "3840x1280", "1280x3840", "3840x2160", "2160x3840",
];

export const IMAGE_26_OPTION_CONTROLS = [
  ...OPENAI_IMAGE_OPTION_CONTROLS.map((control) => control.path === "size"
    ? { ...control, options: IMAGE_26_SIZES }
    : control.path === "quality"
    ? { ...control, options: ["auto", "low", "medium", "high", "xhigh", "max"] }
    : control.path === "output_format"
      ? { ...control, options: ["png", "jpeg", "webp", "gif"] }
      : control.path === "n"
        ? { ...control, type: "select", options: Array.from({ length: 10 }, (_, index) => String(index + 1)) }
      : control),
  { path: "complexity", type: "select", label: "Planning Effort", options: ["low", "medium", "high"] },
  { path: "frame_count", type: "number", label: "Frame Count" },
  { path: "frame_duration_ms", type: "number", label: "Frame Duration (ms)" },
  { path: "output_compression", type: "number", label: "Output Compression" },
  { path: "moderation", type: "select", label: "Moderation", options: ["auto", "low"] },
  { path: "partial_images", type: "select", label: "Partial Images", options: ["0", "1", "2", "3"] },
];

// Values the Gemini image adapter accepts (backend gemini_images.go); gemini-2.5-flash-image ignores imageSize.
const GOOGLE_IMAGE_ASPECT_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "1:4", "4:1", "1:8", "8:1"];
const GOOGLE_IMAGE_SIZES = ["1K", "2K", "4K"];

export const MODEL_CAPABILITY_PRESETS: readonly ModelCapabilityPreset[] = [
  {
    id: "deepseek_responses",
    label: "DeepSeek（Responses）",
    provider: "DeepSeek",
    protocol: "deepseek_responses",
    payload: {
      inputModalities: ["text", "image", "pdf", "document"],
      reasoning: {
        format: "openai",
        levels: ["none", "low", "high", "max"],
        default: "high",
      },
      nativeTools: [
        { key: "deepseek.tool_search", provider: "DeepSeek", protocols: ["deepseek_responses"], type: "deepseek_web_search", label: "DeepSeek Search", enabled: true, defaultEnabled: true, payload: { type: "deepseek_web_search" } },
        { key: "deepseek.tool_fetch", provider: "DeepSeek", protocols: ["deepseek_responses"], type: "deepseek_read_url", label: "DeepSeek Read URL", enabled: true, defaultEnabled: true, payload: { type: "deepseek_read_url" } },
      ],
      nativeFiles: { provider: "deepseek", enabled: true, spreadsheet: "local" },
    },
  },
  {
    id: "deepseek_v4_pro_responses",
    label: "DeepSeek Pro（Responses）",
    provider: "DeepSeek",
    protocol: "deepseek_responses",
    payload: {
      inputModalities: ["text"],
      reasoning: { format: "openai", levels: ["none", "high", "max"], default: "high" },
      nativeTools: [
        { key: "deepseek.tool_search", provider: "DeepSeek", protocols: ["deepseek_responses", "openai_responses"], type: "web_search", label: "DeepSeek Search", enabled: true, defaultEnabled: true, payload: { type: "web_search" } },
      ],
    },
  },
  {
    id: "openai_chat_completions",
    protocol: "openai_chat_completions",
    payload: {
      promptCache: {
        enabled: true,
      },
      reasoning: OPENAI_REASONING,
      defaultOptions: {
        verbosity: "medium",
      },
      optionControls: [
        {
          path: "verbosity",
          type: "select",
          label: "Verbosity",
          options: ["low", "medium", "high"],
        },
      ],
      nativeTools: [OPENAI_WEB_SEARCH_NATIVE_TOOL],
    },
  },
  {
    id: "openai_responses",
    protocol: "openai_responses",
    payload: {
      promptCache: {
        enabled: true,
      },
      reasoning: OPENAI_REASONING,
      defaultOptions: {
        reasoning: {
          summary: "auto",
        },
        text: {
          verbosity: "medium",
        },
        store: false,
      },
      optionControls: [
        {
          path: "reasoning.summary",
          type: "select",
          label: "Reasoning Summary",
          options: ["auto", "concise", "detailed"],
        },
        {
          path: "text.verbosity",
          type: "select",
          label: "Text Verbosity",
          options: ["low", "medium", "high"],
        },
        {
          path: "store",
          type: "boolean",
          label: "Store",
        },
      ],
      nativeTools: [
        {
          key: "openai.code_interpreter",
          protocols: ["openai_responses"],
          label: "Code Interpreter",
          enabled: true,
          defaultEnabled: true,
          payload: {
            container: {
              type: "auto",
            },
            type: "code_interpreter",
          },
          provider: "OpenAI",
          type: "code_interpreter",
          description: "OpenAI hosted code interpreter with an automatic container.",
        },
        OPENAI_WEB_SEARCH_NATIVE_TOOL,
      ],
    },
  },
  {
    id: "openai_image_generations",
    protocol: "openai_image_generations",
    payload: {
      optionControls: [
        ...OPENAI_IMAGE_OPTION_CONTROLS,
        {
          path: "moderation",
          type: "select",
          label: "Moderation",
          options: ["auto", "low"],
        },
      ],
    },
  },
  {
    id: "openai_image_edits",
    protocol: "openai_image_edits",
    payload: {
      optionControls: [
        ...OPENAI_IMAGE_OPTION_CONTROLS,
        {
          path: "input_fidelity",
          type: "select",
          label: "Input Fidelity",
          options: ["low", "high"],
        },
      ],
    },
  },
  ...(["openai_image_generations", "openai_image_edits"] as const).map((protocol) => ({
    id: `gpt_image_26_${protocol}`,
    label: `OpenAI（Images ${protocol === "openai_image_edits" ? "Edits" : "Generations"} · GPT Image 2.6）`,
    provider: "OpenAI",
    protocol,
    payload: {
      defaultOptions: {
        size: "auto",
        quality: "auto",
        background: "auto",
        output_format: "png",
        n: 1,
        complexity: "high",
        frame_count: 9,
        frame_duration_ms: 200,
        output_compression: 100,
        moderation: "auto",
        partial_images: 0,
      },
      image: { stream: true },
      optionControls: IMAGE_26_OPTION_CONTROLS,
    },
  })),
  {
    id: "anthropic_messages",
    protocol: "anthropic_messages",
    payload: {
      reasoning: {
        format: "anthropic_effort",
        levels: ["low", "medium", "high", "xhigh", "max"],
        default: "high",
      },
      defaultOptions: {
        max_tokens: 64000,
        thinking: {
          display: "summarized",
        },
        cache_control: {
          type: "ephemeral",
          ttl: "5m",
        },
      },
      optionControls: [
        {
          path: "max_tokens",
          type: "number",
          label: "Max Tokens",
        },
        {
          path: "thinking.display",
          type: "select",
          label: "Thinking Display",
          options: ["summarized", "omitted"],
        },
        {
          path: "cache_control.type",
          type: "select",
          label: "Cache Control Type",
          options: ["ephemeral"],
        },
        {
          path: "cache_control.ttl",
          type: "select",
          label: "Cache Control TTL",
          options: ["5m", "1h"],
        },
      ],
      nativeTools: [
        {
          key: "anthropic.web_fetch_20260209",
          protocols: ["anthropic_messages"],
          label: "Web Fetch",
          enabled: true,
          defaultEnabled: true,
          payload: {
            allowed_callers: ["direct"],
            name: "web_fetch",
            type: "web_fetch_20260209",
          },
          provider: "Anthropic",
          type: "web_fetch_20260209",
          description: "Anthropic hosted web fetch tool.",
        },
        {
          key: "anthropic.web_search_20260209",
          protocols: ["anthropic_messages"],
          label: "Web Search",
          enabled: true,
          defaultEnabled: true,
          payload: {
            allowed_callers: ["direct"],
            name: "web_search",
            type: "web_search_20260209",
          },
          provider: "Anthropic",
          type: "web_search_20260209",
          description: "Anthropic hosted web search tool.",
        },
      ],
    },
  },
  {
    id: "google_generate_content",
    protocol: "google_generate_content",
    payload: {
      reasoning: {
        format: "gemini_level",
        levels: ["low", "medium", "high"],
        default: "high",
      },
      defaultOptions: {
        generationConfig: {
          thinkingConfig: {
            includeThoughts: true,
          },
        },
      },
      optionControls: [
        {
          path: "generationConfig.thinkingConfig.includeThoughts",
          type: "boolean",
        },
      ],
      nativeTools: [
        {
          key: "google.code_execution",
          protocols: ["gemini_generate_content"],
          label: "Code Execution",
          enabled: true,
          defaultEnabled: true,
          payload: {
            code_execution: {},
          },
          provider: "Google",
          type: "code_execution",
          description: "Google hosted code execution tool.",
        },
        {
          key: "google.google_search",
          protocols: ["gemini_generate_content"],
          label: "Google Search",
          enabled: true,
          defaultEnabled: true,
          payload: {
            google_search: {},
          },
          provider: "Google",
          type: "google_search",
          description: "Google hosted search grounding tool.",
        },
        {
          key: "google.url_context",
          protocols: ["gemini_generate_content"],
          label: "URL Context",
          enabled: true,
          defaultEnabled: true,
          payload: {
            url_context: {},
          },
          provider: "Google",
          type: "url_context",
          description: "Google hosted URL context tool.",
        },
      ],
    },
  },
  {
    id: "google_image_generation",
    protocol: "google_image_generation",
    payload: {
      optionControls: [
        {
          path: "generationConfig.imageConfig.aspectRatio",
          type: "select",
          label: "Aspect Ratio",
          options: GOOGLE_IMAGE_ASPECT_RATIOS,
        },
        {
          path: "generationConfig.imageConfig.imageSize",
          type: "select",
          label: "Image Size",
          options: GOOGLE_IMAGE_SIZES,
        },
      ],
    },
  },
  {
    id: "gemini_interactions",
    protocol: "gemini_interactions",
    payload: {
      reasoning: {
        format: "gemini_level",
        levels: ["minimal", "low", "medium", "high"],
        default: "medium",
      },
      defaultOptions: {
        generation_config: {
          thinking_summaries: "auto",
        },
      },
      optionControls: [
        {
          path: "generation_config.thinking_summaries",
          type: "select",
          label: "Thinking Summaries",
          description: "Controls whether thought summaries are included in the response.",
          options: ["none", "auto"],
        },
        {
          path: "generation_config.max_output_tokens",
          type: "number",
          label: "Max Output Tokens",
          description: "Maximum number of tokens to include in the response.",
        },
      ],
      nativeTools: [
        {
          key: "google.code_execution",
          protocols: ["gemini_interactions"],
          label: "Code Execution",
          enabled: true,
          defaultEnabled: true,
          payload: {
            type: "code_execution",
          },
          provider: "Google",
          type: "code_execution",
          description: "Google hosted code execution tool.",
        },
        {
          key: "google.google_search",
          protocols: ["gemini_interactions"],
          label: "Google Search",
          enabled: true,
          defaultEnabled: true,
          payload: {
            type: "google_search",
          },
          provider: "Google",
          type: "google_search",
          description: "Google hosted search grounding tool.",
        },
        {
          key: "google.url_context",
          protocols: ["gemini_interactions"],
          label: "URL Context",
          enabled: true,
          defaultEnabled: true,
          payload: {
            type: "url_context",
          },
          provider: "Google",
          type: "url_context",
          description: "Google hosted URL context tool.",
        },
      ],
    },
  },
  {
    id: "xai_responses",
    protocol: "xai_responses",
    payload: {
      reasoning: {
        format: "openai",
        levels: ["none", "low", "medium", "high"],
        default: "low",
      },
      defaultOptions: {
        parallel_tool_calls: true,
        store: true,
        temperature: 1,
        top_p: 1,
      },
      optionControls: [
        {
          path: "temperature",
          type: "number",
          label: "Temperature",
          description: "Sampling temperature between 0 and 2.",
        },
        {
          path: "top_p",
          type: "number",
          label: "Top P",
          description: "Nucleus sampling threshold between 0 and 1.",
        },
        {
          path: "max_output_tokens",
          type: "number",
          label: "Max Output Tokens",
          description: "Maximum combined output and reasoning tokens.",
        },
        {
          path: "top_k",
          type: "number",
          label: "Top K",
          description: "Limits sampling to the most probable tokens.",
        },
        {
          path: "min_p",
          type: "number",
          label: "Min P",
          description: "Excludes tokens below the relative probability threshold.",
        },
        {
          path: "parallel_tool_calls",
          type: "boolean",
          label: "Parallel Tool Calls",
          description: "Allows the model to run tool calls in parallel.",
        },
        {
          path: "store",
          type: "boolean",
          label: "Store",
          description: "Stores the input and response for later retrieval.",
        },
      ],
      nativeTools: [
        {
          key: "xai.code_interpreter",
          protocols: ["xai_responses"],
          label: "Code Interpreter",
          enabled: true,
          defaultEnabled: true,
          payload: {
            type: "code_interpreter",
          },
          provider: "xAI",
          type: "code_interpreter",
          description: "xAI hosted code interpreter.",
        },
        {
          key: "xai.web_search",
          protocols: ["xai_responses"],
          label: "Web Search",
          enabled: true,
          defaultEnabled: true,
          payload: {
            type: "web_search",
            enable_image_understanding: true,
          },
          provider: "xAI",
          type: "web_search",
          description: "xAI hosted web search.",
        },
        {
          key: "xai.x_search",
          protocols: ["xai_responses"],
          label: "X Search",
          enabled: true,
          defaultEnabled: true,
          payload: {
            type: "x_search",
            enable_image_understanding: true,
          },
          provider: "xAI",
          type: "x_search",
          description: "xAI hosted X search.",
        },
      ],
    },
  },
  {
    id: "xai_image",
    protocol: "xai_image",
    payload: {
      defaultOptions: {
        aspect_ratio: "auto",
        n: 1,
        resolution: "1k",
        response_format: "url",
      },
      optionControls: XAI_IMAGE_OPTION_CONTROLS,
    },
  },
  {
    id: "xai_image_edits",
    protocol: "xai_image_edits",
    payload: {
      defaultOptions: {
        aspect_ratio: "auto",
        n: 1,
        resolution: "1k",
        response_format: "url",
      },
      optionControls: XAI_IMAGE_OPTION_CONTROLS,
    },
  },
  {
    id: "xai_video",
    protocol: "xai_video",
    payload: {
      defaultOptions: {
        aspect_ratio: "16:9",
        duration: 6,
        resolution: "720p",
      },
      optionControls: [
        {
          path: "aspect_ratio",
          type: "select",
          label: "Aspect Ratio",
          options: XAI_VIDEO_ASPECT_RATIOS,
        },
        {
          path: "duration",
          type: "select",
          label: "Duration (seconds)",
          description: "Video duration from 1 to 15 seconds.",
          options: XAI_VIDEO_DURATIONS,
        },
        {
          path: "resolution",
          type: "select",
          label: "Resolution",
          options: XAI_VIDEO_RESOLUTIONS,
        },
      ],
    },
  },
  {
    id: "xai_video_extensions",
    protocol: "xai_video_extensions",
    payload: {
      defaultOptions: { duration: 6 },
      optionControls: [
        {
          path: "duration",
          type: "select",
          label: "Extension duration (seconds)",
          description: "Additional video duration from 2 to 10 seconds.",
          options: XAI_VIDEO_EXTENSION_DURATIONS,
        },
      ],
      mediaTasks: {
        video_extension: {
          enabled: true,
          defaultOptions: { duration: 6 },
          optionControls: [
            {
              path: "duration",
              type: "select",
              label: "Extension duration (seconds)",
              description: "Additional video duration from 2 to 10 seconds.",
              options: XAI_VIDEO_EXTENSION_DURATIONS,
            },
          ],
        },
      },
    },
  },
  {
    id: "openrouter_images",
    protocol: "openrouter_images",
    payload: {
      defaultOptions: {
        aspect_ratio: "auto",
        n: 1,
        resolution: "1K",
        quality: "auto",
        output_format: "png",
      },
      optionControls: OPENROUTER_IMAGE_OPTION_CONTROLS,
    },
  },
];
