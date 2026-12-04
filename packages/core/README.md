# @deeix/core

Platform-agnostic client logic shared by `apps/web`, `apps/desktop` and `apps/mobile`.

## Modules

| Module | Exports | Purpose |
|---|---|---|
| `auth/errors` | `classifyAuthError`, `SESSION_TERMINATING_ERROR_CODES` | Map `{status, errorCode}` to `unauthorized` / `session_terminated` / `other`. Contract with `backend/.../auth/errors.go`. |
| `auth/refresh` | `createAuthClient(host)` | Refresh state machine: in-flight dedup, optional cross-tab lock, revision guard, 401 → refresh → single retry → clear on terminal error. |
| `chat/stream-json` | `ChatStreamJSON` | Frame chat stream JSON objects across text chunks. Each host decodes network bytes and handles generation events. |
| `chat/task` | `resolveChatSubmitDecision`, `isMediaSubmitTask` | Select chat, image generation or editing, or video generation or extension from the model, attached file kinds and requested response format. |
| `server/url` | `normalizeApiBaseUrl`, `resolveApiBaseUrl` | Strict http(s) base URL validation and runtime → build-time → same-origin resolution. |
| `models/compact-label` | `compactModelLabels(models)` | Short labels beside model icons. Pass the entire selector catalog as `{ id, name? }[]` before filtering. The function shortens recognized model titles, preserves custom display names, and adds route hints where titles collide. Results follow input order. The host controls visual ellipsis using the available width, keeps the full name for details and accessibility, and routes with the original ID. |
| `ui-block` | `parseBlockSource`, `compileBlock`, `resolveBlock`, `readMessageUIBlocks`, `replaceUIBlockFences`, `formulaToLatex`, `isUIPrimitive`, `UI_BLOCK_FORMAT_VERSION` | Interactive `deeix-ui` blocks without running model code: streaming-tolerant JSON, a whitelisted expression language, `{formula}` templates, computed values, bindings, actions and per-point data. Rendering stays in the host. |

A host implements `AuthHost` (`SessionStore`, `refreshSession`, `classifyError`, optional `lock`).
Web: `apps/web/shared/auth/auth-client.ts`. Desktop/mobile add their own host; the policy is never copied.

## What belongs here

Logic that would otherwise be written once per client: auth policy, server address handling,
SSE parsing and message stream reducers (when a second client needs them).

## What does not belong here

- Any UI (React, React Native components, styling)
- Any platform I/O (`fetch`, `window`, `localStorage`, `SecureStore`, Tauri commands)

Hosts inject I/O through interfaces defined here. `tsconfig.json` has no `DOM` lib and
`biome.jsonc` blocks framework imports, so violations fail `pnpm check`.
