import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import test from "node:test";
import { createEncoder, getPacketInfo } from "libopus-wasm";
import { Lexer } from "marked";
import { graphemeSegments } from "unicode-segmenter/grapheme";

async function load(path, names, globals = {}) {
  const text = await readFile(new URL(path, import.meta.url), "utf8");
  const compiled = stripTypeScriptTypes(text).replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "").replace(/import\.meta\.url/g, '"file:///speech-capture.ts"');
  const scope = { exports: {}, console, Error, Event, setTimeout, clearTimeout, setInterval, clearInterval, performance, crypto, AbortController, DOMException, TextEncoder, Blob, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, ...globals };
  vm.runInNewContext(`${compiled}\nObject.assign(exports,{${names.join(",")}});`, scope);
  return scope.exports;
}
const { SpeechDraftSegment } = await load("../features/chat/lib/speech-draft.ts", ["SpeechDraftSegment"]);
const { createMediaSpectrum } = await load("../shared/lib/media-spectrum.ts", ["createMediaSpectrum"]);
const speechCapture = await load("../features/chat/lib/speech-capture.ts", ["createSpeechOpusQueue", "MAX_PENDING_SPEECH_SAMPLES", "pcm16Frame"]);
const { ApiError, ApiNetworkError } = await load("../shared/api/http-client.ts", ["ApiError", "ApiNetworkError"]);
const { isImeComposingKeyEvent } = await load("../shared/lib/platform-shortcuts.ts", ["isImeComposingKeyEvent"]);
const { speechInputKeyAction } = await load("../features/chat/lib/speech-keyboard.ts", ["speechInputKeyAction"], { isImeComposingKeyEvent });
const { getSelectedSpeechTTSCapability, isSpeechAutoReadEnabled, parseSpeechPreferences, resolveSpeechPreferenceControls, resolveSpeechPreferences } = await load("../features/chat/lib/speech-preferences.ts", ["getSelectedSpeechTTSCapability", "isSpeechAutoReadEnabled", "parseSpeechPreferences", "resolveSpeechPreferenceControls", "resolveSpeechPreferences"]);
const speechFormulas = await load("../features/chat/lib/speech-formula.ts", ["normalizeSpeechFormula", "normalizeSpeechFormulaProse"]);
const { isSpeechSourceHeading, normalizeSpeechContent } = await load("../features/chat/lib/speech-text.ts", ["isSpeechSourceHeading", "normalizeSpeechContent"], speechFormulas);
const segmenterGlobals = { Lexer, graphemeSegments, isSpeechSourceHeading, normalizeSpeechContent };
const speechSegments = await load("../features/chat/lib/speech-segments.ts", ["createSpeechSegmenter", "splitNormalizedSpeech"], segmenterGlobals);
const replySpeech = await load("../features/chat/lib/reply-speech-stream.ts", ["createReplySpeechStream", "createSpeechSegmentQueue"], speechSegments);

test("live speech starts on a full sentence and batches the following prose without reading sources", () => {
  const segment = speechSegments.createSpeechSegmenter();
  const update = (markdown, done = false) => Array.from(segment({ markdown, done, turn: 0 }));
  const first = "好的，我来解释。";
  assert.deepEqual(update("好的，"), []);
  assert.deepEqual(update(first), [first]);
  assert.deepEqual(update(first + "这是下一句。"), []);
  const tail = "这是下一句。" + "接下来的补充也要放在上下文中一起读。".repeat(5);
  const body = first + tail;
  assert.deepEqual(update(body), [tail]);
  const refs = body + "\n\n**参考资料**\n\n- https://example.test/a\n- https://example.test/b";
  assert.deepEqual(update(refs), []);
  assert.deepEqual(update(refs, true), []);
});

test("speech flushes text before and between tools, then finishes the received tail on stop", async () => {
  const source = replySpeech.createReplySpeechStream("example");
  const controller = new AbortController();
  const queue = replySpeech.createSpeechSegmentQueue(source, {}, controller.signal);
  const preamble = "我先查一下";
  const followUp = "我再核对来源";
  const tail = "这是找到的结果";
  source.append(preamble);
  source.toolStarted(preamble.length);
  assert.equal(await queue.next(), preamble);
  source.process({ block: { stage: "tool", status: "streaming", roundID: "tool-1", contentMarkdown: "secret tool source" } });
  source.append(followUp);
  source.toolStarted(preamble.length); // Repeated marker from the first tool.
  source.toolStarted(preamble.length + followUp.length);
  assert.equal(await queue.next(), followUp);
  source.append(tail);
  source.process({ block: { stage: "tool", status: "completed", roundID: "tool-2", contentMarkdown: "secret tool result" } });
  source.requestStop();
  source.settle();
  assert.equal(await queue.next(), tail);
  assert.equal(await queue.next(), undefined);
  queue.dispose();
});

test("retained tool markers split a replacement snapshot and late auto-read includes every visible turn", async () => {
  const source = replySpeech.createReplySpeechStream("reconnect");
  const first = "🧪 我先查一下";
  const middle = "我再核对来源";
  const answer = "这是最后的答复";
  source.append(first.slice(0, 5));
  source.toolStarted(first.length);
  source.toolStarted(first.length + middle.length);
  source.replace(first + middle + answer);
  source.replace(first); // An older checkpoint must not rewind playback.
  source.settle(answer);
  const controller = new AbortController();
  const automatic = replySpeech.createSpeechSegmentQueue(source, {}, controller.signal, undefined, true);
  assert.deepEqual([await automatic.next(), await automatic.next(), await automatic.next(), await automatic.next()], [normalizeSpeechContent(first), middle, answer, undefined]);
  automatic.dispose();
  const manual = replySpeech.createSpeechSegmentQueue(source, {}, controller.signal);
  assert.deepEqual([await manual.next(), await manual.next()], [answer, undefined]);
  manual.dispose();
});

test("legacy tool events preserve streamed context and the authoritative final answer", async () => {
  for (const markers of [true, false]) {
    const source = replySpeech.createReplySpeechStream("legacy");
    const queue = replySpeech.createSpeechSegmentQueue(source, {}, new AbortController().signal);
    source.append("我先查一下。\n\n");
    if (markers) source.process({ block: { stage: "tool", status: "streaming", roundID: "round" } });
    source.append("这是最后的答复。");
    source.process({ block: { stage: "tool", status: "completed", roundID: "late", contentMarkdown: "not visible text" } });
    source.settle("这是最后的答复。");
    const parts = [];
    for (let part = await queue.next(); part !== undefined; part = await queue.next()) parts.push(part);
    assert.equal(parts.join("").replace(/\s/g, ""), "我先查一下。这是最后的答复。");
    queue.dispose();
  }
});

test("a settled reply keeps adjacent clauses, list items and paragraphs in one synthesis", () => {
  const blocks = ["第一句，后面的解释也读出。", "第二段是完整的 Markdown 正文。".repeat(5), "第三段和前两段使用同样的缓存策略。", "最后一段。"];
  const live = speechSegments.createSpeechSegmenter();
  const history = speechSegments.createSpeechSegmenter();
  const input = (markdown, done = false) => ({ markdown, done, turn: 0 });
  const byBlock = blocks.flatMap((_, index) => Array.from(live(input(blocks.slice(0, index + 1).join("\n\n"), index === blocks.length - 1))));
  const normalized = normalizeSpeechContent(blocks.join("\n\n"));
  assert.equal(byBlock.map((part) => part.trim()).join(" "), normalized);
  assert.deepEqual(Array.from(history(input(blocks.join("\n\n"), true))), [normalized]);
  const list = "好的，我来解释。\n\n- 第一条。\n- 第二条。\n\n还有一点补充。";
  assert.deepEqual(Array.from(speechSegments.createSpeechSegmenter()(input(list, true))), [normalizeSpeechContent(list)]);
});

test("live speech holds incomplete Markdown and decimal numbers until their contents are known", () => {
  for (const [prefix, text] of [
    ["见 [版本说明。", "见 [版本说明。](https://example.org/v1) 和附录。"],
    ["面积为 $x。", "面积为 $x。y$。"],
    ["\u0060\u0060\u0060js\n源码。", "\u0060\u0060\u0060js\n源码。\n\u0060\u0060\u0060\n\n结束。"],
    ["建议用 v3.", "建议用 v3.14 版本。"],
    ["参考 https://example.", "参考 https://example.org 然后继续。"],
  ]) {
    const segment = speechSegments.createSpeechSegmenter();
    assert.deepEqual(Array.from(segment({ markdown: prefix, done: false, turn: 0 })), []);
    assert.deepEqual(Array.from(segment({ markdown: text, done: true, turn: 0 })), [normalizeSpeechContent(text)]);
  }
});

test("moderation stops a waiting speech consumer and clears its ready segments", async () => {
  const source = replySpeech.createReplySpeechStream("blocked");
  const controller = new AbortController();
  const queue = replySpeech.createSpeechSegmentQueue(source, {}, controller.signal, () => controller.abort());
  source.append("这一段在下个块开始后可以释放。\n\n" + "这一段还处于生成中。".repeat(8));
  assert.ok(queue.peek());
  source.discard();
  assert.equal(queue.peek(), undefined);
  assert.equal(await queue.next(), undefined);
  assert.equal(controller.signal.aborted, true);
});

test("settling a recovered reply releases the authoritative tail", async () => {
  const source = replySpeech.createReplySpeechStream("recovered");
  const controller = new AbortController();
  const queue = replySpeech.createSpeechSegmentQueue(source, {}, controller.signal);
  const first = "The first paragraph arrived before the connection closed.";
  const tail = "The second paragraph was recovered from saved history.";
  source.append(first);
  source.settle(`${first}\n\n${tail}`);
  const parts = [];
  for (let part = await queue.next(); part !== undefined; part = await queue.next()) parts.push(part.trim());
  assert.equal(parts.join(" ").replace(/\s+/g, " "), `${first} ${tail}`);
  queue.dispose();
});

test("a final answer can begin with the same words as the spoken tool preamble", async () => {
  for (const authoritative of [true, false]) {
    const source = replySpeech.createReplySpeechStream("repeated-prefix");
    const controller = new AbortController();
    const queue = replySpeech.createSpeechSegmentQueue(source, {}, controller.signal);
    const answer = "Paris. It is the capital of France.";
    source.append("Paris.");
    source.toolStarted();
    source.append(answer);
    source.finish(authoritative ? answer : undefined);
    assert.equal(await queue.next(), "Paris.");
    const parts = [];
    for (let part = await queue.next(); part !== undefined; part = await queue.next()) parts.push(part.trim());
    assert.equal(parts.join(" "), answer);
    queue.dispose();
  }
});

test("replay reads saved answer text after a live tool turn spoke a long preamble", async () => {
  const source = replySpeech.createReplySpeechStream("tool-replay");
  const controller = new AbortController();
  const queue = replySpeech.createSpeechSegmentQueue(source, {}, controller.signal);
  const preamble = "I am checking these sources for the answer.";
  const notes = "These notes are still visible before the tool.";
  source.append(`${preamble}\n\n${notes}`);
  assert.equal(await queue.next(), preamble);
  source.toolStarted();
  const answer = "Paris is the capital of France.";
  source.append(answer);
  source.settle(answer);
  assert.equal(await queue.next(), notes);
  assert.equal(await queue.next(), answer);
  assert.equal(await queue.next(), undefined);
  queue.dispose();
  const replay = replySpeech.createSpeechSegmentQueue(source, {}, controller.signal);
  assert.equal(await replay.next(), answer);
  assert.equal(await replay.next(), undefined);
  replay.dispose();
});

test("forced speech splits keep extended graphemes and numeric tokens on both runtimes", async () => {
  const fallback = await load("../features/chat/lib/speech-segments.ts", ["splitNormalizedSpeech"], { ...segmenterGlobals, Intl: {} });
  for (const { splitNormalizedSpeech } of [speechSegments, fallback]) {
    for (const cluster of ["👩🏿‍💻", "❤️", "🇨🇳", "9️⃣", "é", "가", "क्‍ष"]) {
      const input = "1234567" + cluster + " tail";
      const parts = splitNormalizedSpeech(input, { maxWeightedCharacters: 8, maxTextBytes: 18 });
      assert.equal(parts.join(""), input);
      assert.ok(parts.some((part) => part.includes(cluster)), cluster);
    }
    const parts = splitNormalizedSpeech("Use v3.14 and 1,000 items", { maxWeightedCharacters: 8 });
    assert.ok(parts.some((part) => part.includes("v3.14")));
    assert.ok(parts.some((part) => part.includes("1,000")));
  }
});
const mimoCapability = { id: "mimo", name: "MiMo", formats: ["wav"], voices: [{ id: "冰糖", name: "冰糖" }, { id: "Mia", name: "Mia" }], default_voice: "冰糖", speeds: [{ id: "slow", name: "Slow" }, { id: "normal", name: "Normal" }, { id: "fast", name: "Fast" }], default_speed: "fast", supports_style: true, default_style: "自然清晰地朗读。", max_style_characters: 100, max_weighted_characters: 1200, max_text_bytes: 4096 };

test("speech preferences inherit provider defaults, preserve explicit no-style and isolate legacy DeepSeek voices", () => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const deepseek = { ...mimoCapability, id: "deepseek", voices: [{ id: "stella" }, { id: "tide" }], default_voice: "stella", speeds: [], supports_style: false };
  const defaults = { provider: "mimo", voice: "冰糖", speed: "fast", style: mimoCapability.default_style };
  assert.deepEqual(plain(resolveSpeechPreferences(mimoCapability, {})), defaults);
  assert.deepEqual(plain(resolveSpeechPreferences(mimoCapability, { "chat.speech_voice": "tide" })), defaults);
  assert.deepEqual(plain(resolveSpeechPreferences(deepseek, { "chat.speech_voice": "tide" })), { provider: "deepseek", voice: "tide" });
  const settings = { "chat.speech_preferences": JSON.stringify({ mimo: { voice: "Mia", speed: "slow", style: "" }, deepseek: { voice: "stella" } }), "chat.speech_voice": "tide" };
  assert.deepEqual(plain(resolveSpeechPreferences(mimoCapability, settings)), { provider: "mimo", voice: "Mia", speed: "slow", style: "" });
  assert.equal(resolveSpeechPreferences(deepseek, settings).voice, "stella");
  for (const invalid of ["invalid json", "[]", "null", '{"mimo":{"voice":42,"speed":false,"style":null}}']) assert.deepEqual(plain(resolveSpeechPreferences(mimoCapability, { "chat.speech_preferences": invalid })), defaults);
  assert.deepEqual(plain(resolveSpeechPreferences(mimoCapability, { "chat.speech_preferences": JSON.stringify({ mimo: { voice: "stella", speed: "invalid", style: "长".repeat(101) } }) })), defaults);
  assert.deepEqual(plain(parseSpeechPreferences(settings["chat.speech_preferences"])), { mimo: { voice: "Mia", speed: "slow", style: "" }, deepseek: { voice: "stella" } });
  assert.equal(getSelectedSpeechTTSCapability({ selected_tts_provider: "mimo", tts: [deepseek, mimoCapability] }), mimoCapability);
  assert.equal(getSelectedSpeechTTSCapability({ selected_tts_provider: "mimo", tts: [deepseek] }), undefined);
  const { voices, default_voice, ...voiceDesign } = mimoCapability;
  assert.deepEqual(plain(resolveSpeechPreferences(voiceDesign, settings)), { provider: "mimo", speed: "slow", style: "" });
  const fish = { id: "fish-audio", voices: [{ id: "default", name: "Default" }], supports_voice_search: true, default_voice: "default", speeds: mimoCapability.speeds, default_speed: "normal" };
  assert.deepEqual(plain(resolveSpeechPreferences(fish, settings)), { provider: "fish-audio", voice: "default", speed: "normal" });
  const fishVoice = "abcdef0123456789".repeat(2);
  const fishSettings = { "chat.speech_preferences": JSON.stringify({ "fish-audio": { voice: ` ${fishVoice.toUpperCase()} `, voice_name: "  清晨  ", speed: "slow" } }) };
  assert.deepEqual(plain(resolveSpeechPreferences(fish, fishSettings)), { provider: "fish-audio", voice: fishVoice, speed: "slow" });
  assert.equal(parseSpeechPreferences(fishSettings["chat.speech_preferences"])["fish-audio"].voice_name, "清晨");
  assert.equal(resolveSpeechPreferences(fish, { "chat.speech_preferences": '{"fish-audio":{"voice":"unknown"}}' }).voice, "default");
  assert.equal(resolveSpeechPreferences(mimoCapability, { "chat.speech_preferences": JSON.stringify({ mimo: { voice: fishVoice } }) }).voice, "冰糖");
});

test("speech preferences accept bounded voice display names only when paired with a voice", () => {
  const voice = "abcdef0123456789".repeat(2);
  const label = (fields) => parseSpeechPreferences(JSON.stringify({ "fish-audio": fields }))["fish-audio"].voice_name;
  assert.equal(label({ voice_name: "Named voice" }), undefined);
  assert.equal(label({ voice, voice_name: "No\nvoice" }), undefined);
  assert.equal(label({ voice, voice_name: voice }), undefined);
  assert.equal(label({ voice, voice_name: "😀".repeat(121) }), "😀".repeat(120));
});

test("site default edits propagate only to inherited controls and legacy DeepSeek choices survive until reset", () => {
  const updated = { ...mimoCapability, model: "new-model", default_voice: "Mia", default_speed: "normal", default_style: "轻松自然。" };
  const personal = { "chat.speech_preferences": JSON.stringify({ mimo: { voice: "冰糖", speed: "fast", style: "" } }) };
  assert.deepEqual(JSON.parse(JSON.stringify(resolveSpeechPreferences(updated, personal))), { provider: "mimo", voice: "冰糖", speed: "fast", style: "" });
  assert.deepEqual(JSON.parse(JSON.stringify(resolveSpeechPreferences(updated, {}))), { provider: "mimo", voice: "Mia", speed: "normal", style: "轻松自然。" });
  assert.equal(resolveSpeechPreferenceControls(updated, {}).overrides.voice, undefined);
  assert.equal(resolveSpeechPreferenceControls(mimoCapability, personal).overrides.voice, "冰糖");

  const deepseek = { id: "deepseek", voices: [{ id: "stella" }, { id: "tide" }], default_voice: "tide" };
  const legacy = { "chat.speech_voice": "stella" };
  assert.equal(resolveSpeechPreferenceControls(deepseek, legacy).overrides.voice, "stella");
  assert.equal(resolveSpeechPreferences(deepseek, legacy).voice, "stella");
  assert.equal(resolveSpeechPreferences(deepseek, { "chat.speech_voice": "" }).voice, "tide");

  const siteVoice = "a".repeat(32);
  const fish = { id: "fish-audio", supports_voice_search: true, voices: [{ id: "default" }], default_voice: siteVoice };
  assert.equal(resolveSpeechPreferences(fish, {}).voice, siteVoice);
  const providerDefault = { "chat.speech_preferences": '{"fish-audio":{"voice":"default"}}' };
  assert.equal(resolveSpeechPreferences(fish, providerDefault).voice, "default");
  assert.equal(resolveSpeechPreferenceControls(fish, providerDefault).overrides.voice, "default");
});

test("auto-read inherits site settings only for enabled speech and respects both explicit choices", () => {
  const enabled = { auto_read_replies_default: true, selected_tts_provider: "mimo", tts: [mimoCapability] };
  assert.equal(isSpeechAutoReadEnabled(enabled), true);
  assert.equal(isSpeechAutoReadEnabled(enabled, "inherit"), true);
  assert.equal(isSpeechAutoReadEnabled(enabled, "false"), false);
  assert.equal(isSpeechAutoReadEnabled({ ...enabled, auto_read_replies_default: false }, "true"), true);
  assert.equal(isSpeechAutoReadEnabled({ ...enabled, auto_read_replies_default: false }, "inherit"), false);
  assert.equal(isSpeechAutoReadEnabled({ ...enabled, tts: [] }, "true"), false);
});

test("TTS request carries playback controls and the expected configuration version while keeping the model server-selected", async () => {
  const requests = [];
  const { synthesizeSpeech } = await load("../shared/api/speech.ts", ["synthesizeSpeech"], { authedRequest: async (...args) => { requests.push(args); return {}; } });
  await synthesizeSpeech("token", "你好", { provider: "mimo", voice: "冰糖", speed: "fast", style: "", model: "mimo-v2.5-tts", configurationVersion: "revision" }, "request", false);
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0][1].body)), { provider: "mimo", voice: "冰糖", speed: "fast", style: "", configuration_version: "revision", text: "你好", format: "wav", request_id: "request", retry: false });
  await synthesizeSpeech("token", "你好", { provider: "mimo", style: "description" }, "voice-design", false);
  assert.equal(JSON.parse(JSON.stringify(requests[1][1].body)).voice, undefined);
});

test("voice directory requests use the selected provider, encoded optional search and cancellation", async () => {
  const requests = [];
  const controller = new AbortController();
  const { searchSpeechVoices } = await load("../shared/api/speech.ts", ["searchSpeechVoices"], { URLSearchParams, authedRequest: async (...args) => { requests.push(args); return { voices: [] }; } });
  await searchSpeechVoices("token", "fish-audio", "", controller.signal);
  await searchSpeechVoices("token", "fish-audio", "中文 & English", controller.signal);
  assert.equal(requests[0][0], "/api/v1/speech/tts/voices?provider=fish-audio");
  const url = new URL(requests[1][0], "https://example.test");
  assert.equal(url.searchParams.get("q"), "中文 & English");
  assert.equal(requests[1][1].signal, controller.signal);
});

test("streaming ASR requests wait for provider readiness while WAV sessions keep their original request shape", async () => {
  const bodies = [];
  const { createSpeechSession } = await load("../shared/api/speech.ts", ["createSpeechSession"], { authedRequest: async (_path, { body }) => { bodies.push(JSON.parse(JSON.stringify(body))); return {}; } });
  const signal = new AbortController().signal;
  await createSpeechSession("token", "wetype", "draft", signal, "opus");
  await createSpeechSession("token", "deepseek", "draft", signal, "wav");
  assert.equal(bodies[0].ready_after_provider, true);
  assert.equal("ready_after_provider" in bodies[1], false);
});

test("speech projection keeps prose and link labels while omitting URLs, destinations, images and reference definitions", () => {
  const markdown = "# 阅读说明\n请看 [官方指南](https://example.test/path_(v2) \"Title\") 和 [详细说明][docs]。\n[docs]: https://example.test/docs\n  \"Hidden reference title\"\n另见 https://example.test/private?q=1。以及 www.example.test/path，继续正文。\n<https://example.test/autolink> ![图片说明](https://example.test/image.png) ![截图][image]\n[image]: https://example.test/image.png\n末尾 **重要**、`cacheKey` 和 [docs]。";
  assert.equal(normalizeSpeechContent(markdown), "阅读说明 请看 官方指南 和 详细说明。 另见 链接 。以及 链接 ，继续正文。 链接 末尾 重要、cacheKey 和 docs。");
  assert.equal(normalizeSpeechContent("[![badge](https://example.test/badge)](https://example.test) Text."), "Text.");
  assert.equal(normalizeSpeechContent("<https://example.test/path_(v2)> 后续正文。"), "链接 后续正文。");
});

test("speech projection replaces backtick, tilde and Mermaid blocks with short notices and preserves following paragraphs", () => {
  assert.equal(normalizeSpeechContent("开头。\n```ts\nconst secret = 42;\n```\n下一段。\n~~~mermaid\ngraph LR; A-->B\n~~~\n结束。"), "开头。 这里是一段代码。 下一段。 这里有一张图示。 结束。");
  assert.equal(normalizeSpeechContent("开头。\n````text\n```nested\ninner\n```\n````\n结束。"), "开头。 这里是一段代码。 结束。");
  assert.equal(normalizeSpeechContent("开头。\n~~~javascript\nsecret source\n"), "开头。 这里是一段代码。");
  assert.equal(normalizeSpeechContent("开头。\n```\nunclosed source"), "开头。 这里是一段代码。");
  assert.equal(normalizeSpeechContent("```json\n{}\n```\n\n~~~mermaid\ngraph TD; A-->B\n~~~\n\n$$x^2$$\n后续正文。"), "这里有一段未朗读的内容。 x 的平方 后续正文。");
  assert.equal(normalizeSpeechContent("> ```js\n> const value = 1;\n> ```\n> 结束。"), "这里是一段代码。 结束。");
  assert.equal(normalizeSpeechContent("开头。\n\n    const value = 1;\n    return value;\n\n结束。"), "开头。 这里是一段代码。 结束。");
  assert.equal(normalizeSpeechContent("<pre><code>return value</code></pre> 后续正文。"), "这里是一段代码。 后续正文。");
});

test("speech projection reads simple formulas without damaging prices, numeric units or subsequent prose", () => {
  for (const [formula, spoken] of [["$$\\frac{a}{b}$$", "a 除以 b"], ["$x^2 + y^2$", "x 的平方 加 y 的平方"], ["\\(E=mc^2\\)", "E 等于 m 乘 c 的平方"], ["$2 + 2 = 4$", "二 加 二 等于 四"]]) {
    assert.equal(normalizeSpeechContent(`公式：${formula} 然后继续。`), `公式：${spoken} 然后继续。`);
  }
  assert.equal(normalizeSpeechContent("价格 $10 and $20，运费 $0.25。长度 12.5 cm，速度 3 m/s，温度 20°C，比例 50%。"), "价格 $10 and $20，运费 $0.25。长度 12.5 cm，速度 3 m/s，温度 20°C，比例 50%。");
  assert.equal(normalizeSpeechContent("价格 \\$5；公式 $x$。后续。"), "价格 $5；公式 x。后续。");
  assert.equal(normalizeSpeechContent("$$unclosed formula\n\n后续正文。"), "这里有一条公式。 后续正文。");
  assert.equal(normalizeSpeechContent("公式 $x<y$ 然后 <b>继续正文</b>。"), "公式 x 小于 y 然后 继续正文 。");
});

test("speech projection reads plain text and font wrappers in math while preserving structured expressions", () => {
  for (const [formula, spoken] of [
    [String.raw`\mathrm{-CO-S-CoA}`, "-CO-S-CoA"],
    [String.raw`\mathbf{AB-CD}`, "AB-CD"],
    [String.raw`\textbf{\mathsf{Ready to continue}}`, "Ready to continue"],
    [String.raw`\mathit{待审核}`, "待审核"],
    ["这是普通文本", "这是普通文本"],
    ["Ready to continue", "Ready to continue"],
    ["ab", "a 乘 b"],
    [String.raw`\mathrm{x-y}`, "x 减 y"],
    [String.raw`\mathbf{\alpha + \beta}`, "阿尔法 加 贝塔"],
    [String.raw`\mathbf{\alpha\beta}`, "阿尔法 乘 贝塔"],
    [String.raw`\mathsf{x^2 + y^2}`, "x 的平方 加 y 的平方"],
    [String.raw`\mathrm{CO_2}`, "C O 二"],
  ]) {
    assert.equal(normalizeSpeechContent(`前文。$${formula}$ 后文。`), `前文。${spoken} 后文。`, formula);
  }
});

test("speech projection reads structural formulas in eight reaction expressions and preserves their arrow annotations", () => {
  const cases = [
    [String.raw`\text{CH}_4 + \text{Cl}_2 \xrightarrow{\text{光照}} \text{CH}_3\text{Cl} + \text{HCl}`,
      "C H 四 加 C l 二，向右箭头，上方 光照，C H 三 C l 加 H C l"],
    [String.raw`\text{C}_6\text{H}_6 + \text{HO-NO}_2 \xrightarrow[\text{50}\sim\text{60}^\circ\text{C}]{\text{浓}\text{H}_2\text{SO}_4} \text{C}_6\text{H}_5\text{NO}_2 + \text{H}_2\text{O}`,
      "C 六 H 六 加 H O 横线 N O 二，向右箭头，上方 浓 H 二 S O 四，下方 五十到六十摄氏度，C 六 H 五 N O 二 加 H 二 O"],
    [String.raw`\text{CH}_2\text{=CH}_2 + \text{H}_2\text{O} \xrightarrow[\text{加热、加压}]{\text{催化剂}} \text{CH}_3\text{CH}_2\text{OH}`,
      "C H 二 等号 C H 二 加 H 二 O，向右箭头，上方 催化剂，下方 加热、加压，C H 三 C H 二 O H"],
    [String.raw`\text{CH}_3\text{CH}_2\text{OH} \xrightarrow[170^\circ\text{C}]{\text{浓}\text{H}_2\text{SO}_4} \text{CH}_2\text{=CH}_2\uparrow + \text{H}_2\text{O}`,
      "C H 三 C H 二 O H，向右箭头，上方 浓 H 二 S O 四，下方 一百七十摄氏度，C H 二 等号 C H 二 向上 加 H 二 O"],
    [String.raw`\text{CH}_3\text{COOH} + \text{CH}_3\text{CH}_2\text{OH} \xrightleftharpoons[\Delta]{\text{浓}\text{H}_2\text{SO}_4} \text{CH}_3\text{COOCH}_2\text{CH}_3 + \text{H}_2\text{O}`,
      "C H 三 C O O H 加 C H 三 C H 二 O H，双向鱼叉箭头，上方 浓 H 二 S O 四，下方 德尔塔，C H 三 C O O C H 二 C H 三 加 H 二 O"],
    [String.raw`2\text{CH}_3\text{CH}_2\text{OH} + \text{O}_2 \xrightarrow[\Delta]{\text{Cu 或 Ag}} 2\text{CH}_3\text{CHO} + 2\text{H}_2\text{O}`,
      "二 C H 三 C H 二 O H 加 O 二，向右箭头，上方 C u 或 A g，下方 德尔塔，二 C H 三 C H O 加 二 H 二 O"],
    [String.raw`\text{CH}_3\text{CHO} + 2\text{Ag(NH}_3)_2\text{OH} \xrightarrow{\text{水浴加热}} \text{CH}_3\text{COONH}_4 + 2\text{Ag}\downarrow + 3\text{NH}_3 + \text{H}_2\text{O}`,
      "C H 三 C H O 加 二 A g 左括号 N H 三 右括号 二 O H，向右箭头，上方 水浴加热，C H 三 C O O N H 四 加 二 A g 向下 加 三 N H 三 加 H 二 O"],
    [String.raw`n\,\text{CH}_2\text{=CH}_2 \xrightarrow{\text{催化剂}} \text{-[CH}_2\text{-CH}_2\text{]-}_n`,
      "n C H 二 等号 C H 二，向右箭头，上方 催化剂，横线 左方括号 C H 二 横线 C H 二 右方括号 横线 下标 n"],
  ];
  for (const [formula, expected] of cases) {
    assert.equal(normalizeSpeechContent(`前文。\n$$\n${formula}\n$$\n后文。`), `前文。 ${expected} 后文。`);
    const escaped = formula.replaceAll("_", "\\_");
    assert.equal(normalizeSpeechContent(`前文。$${escaped}$后文。`), `前文。${expected}后文。`);
  }
  const aligned = String.raw`\begin{aligned}${cases.map(([formula]) => formula).join(String.raw` \\ `)}\end{aligned}`;
  assert.equal(normalizeSpeechContent(`$$${aligned}$$`), cases.map(([, expected]) => expected).join("。 "));
});

test("speech projection reads ordinary arrows literally and confines specialized arrow meanings to explicit markup", () => {
  for (const [formula, spoken] of [
    [String.raw`A \xrightarrow[g]{f} B`, "A，向右箭头，上方 f，下方 g，B"],
    [String.raw`A \xrightarrow[g]{} B`, "A，向右箭头，下方 g，B"],
    [String.raw`A \overset{f}{\underset{g}{\to}} B`, "A，向右箭头，上方 f，下方 g，B"],
    [String.raw`\text{Start}\xrightarrow[失败]{成功}\text{End}`, "Start，向右箭头，上方 成功，下方 失败，End"],
    [String.raw`\text{Review}\to\text{Publish}`, "Review，向右箭头，Publish"],
    [String.raw`\text{输入 A}\to\text{输出 B}`, "输入 A，向右箭头，输出 B"],
    [String.raw`P\Rightarrow Q`, "P，向右双线箭头，Q"],
    [String.raw`P\implies Q`, "P，推出，Q"],
    [String.raw`P\Leftrightarrow Q`, "P，双向双线箭头，Q"],
    [String.raw`P\iff Q`, "P，当且仅当，Q"],
    [String.raw`x\to0`, "x，向右箭头，零"],
    [String.raw`x\mapsto x^2`, "x，映射到，x 的平方"],
    [String.raw`\lim_{x\to0} x^2`, "x 趋于 零 时，x 的平方 的极限"],
    [String.raw`\ce{2H2 + O2 <=>[\Delta] 2H2O} \to X`, "二 H 二 加 O 二，可逆反应，上方 德尔塔，二 H 二 O，向右箭头，X"],
    [String.raw`\ce{Fe^{3+} + 3Cl^- -> FeCl3(s) v}`, "F e 带三个单位正电荷 加 三 C l 带一个单位负电荷，生成，F e C l 三 固态 沉淀"],
    [String.raw`\text{50}\sim\text{60}^\circ\text{C}`, "五十到六十摄氏度"],
    [String.raw`170^\circ\text{C}`, "一百七十摄氏度"],
    [String.raw`140^\circ\text{C}`, "一百四十摄氏度"],
  ]) {
    assert.equal(normalizeSpeechContent(`$${formula}$`), spoken, formula);
  }
  assert.equal(normalizeSpeechContent("提交 → 审核 → 发布"), "提交，向右箭头，审核，向右箭头，发布");
  assert.equal(normalizeSpeechContent(String.raw`前文 \text{CO}_2、\(\text{CO_2}\) 和 CO₂。型号 S3，票价 $20。`), "前文 C O 二、C O 二 和 C O 二。型号 S3，票价 $20。");
});

test("speech projection keeps prose around unspoken formulas and skips formulas inside code blocks and URLs", () => {
  const matrix = String.raw`\begin{matrix} a & b \\ c & d \end{matrix}`;
  assert.equal(normalizeSpeechContent(`前文。\n$$${matrix}$$\n${matrix}\n后文。`), "前文。 这里有一段未朗读的内容。 后文。");
  assert.equal(normalizeSpeechContent("- ```tex\n  $\\text{CO}_2$\n  ```\n- 下一项。"), "1、这里是一段代码。 2、下一项。");
  assert.equal(normalizeSpeechContent("前文 https://example.test/$a+b$ 后文。"), "前文 链接 后文。");
});

test("speech projection reads table headers and cells without Markdown separators, and keeps text following unsupported markup", () => {
  assert.equal(normalizeSpeechContent("项目 | 数值\n:--- | ---:\n长度 | 5 cm\n速度 | 3 m/s\n\n后续正文。"), "项目，数值。 长度，5 cm。 速度，3 m/s。 后续正文。");
  assert.equal(normalizeSpeechContent("| 项目 |\n| --- |\n| 内容 |\n\n完毕。"), "项目。 内容。 完毕。");
  assert.equal(normalizeSpeechContent("前文。<script>alert('never spoken')</script><ui_widget>{\"internal\":true}</ui_widget><svg><path d='M 0 0'/></svg> 后续正文。"), "前文。 后续正文。");
  assert.equal(normalizeSpeechContent("- [x] 第一项\n> 引用正文\n2. 第二项\n3 < 5，10 > 2。"), "1、已完成：第一项 引用正文 2、第二项 3 < 5，10 > 2。");
  assert.equal(normalizeSpeechContent(`${"[".repeat(20000)}无闭合标记`), "无闭合标记");
});

test("speech projection silences citation markers without touching bracketed content", () => {
  const read = normalizeSpeechContent;
  assert.equal(read("效果显著[1]，另见[2][3]。"), "效果显著，另见。");
  assert.equal(read("研究表明[1, 2]，且[3-5]也一致[7]。"), "研究表明，且也一致。");
  assert.equal(read("增长明显[[1]](https://example.com/a)。"), "增长明显。");
  assert.equal(read("见脚注[^note]。\n\n[^note]: 来源说明"), "见脚注。");
  assert.equal(read("结论成立【3†source】[citation:2]。"), "结论成立。");
  assert.equal(read("Growth was strong [1][2]. It held [3]."), "Growth was strong. It held.");
  assert.equal(read("该说法成立 [1]。研究结果**一致**[2]。"), "该说法成立。研究结果一致。");
  assert.equal(read("结论 [1](https://example.org/paper)。另见[2](#ref-2)。"), "结论。另见。");
  // Corroboration spans the whole reply, including across code spans.
  assert.equal(read("结论[1]。 `x` 的结果[2,3]。"), "结论。 x 的结果。");
  assert.equal(read("结论[1]，见区间[0,1]。适用第[12]条。"), "结论，见区间 0,1 。适用第 12 条。");
  // Bracketed chemistry, array indexes and editorial notes are content, not citations.
  assert.equal(read("[S][E] 与 [Na+][H+] 的关系，[Fe(CN)6]3- 稳定 [sic]。"), "S E 与 Na+ H+ 的关系， Fe(CN)6 3- 稳定 sic 。");
  assert.equal(read("取 A[1][2] 的值，x = [1]。"), "取 A 1 2 的值，x = 1 。");
  // A bare list or range only counts as a citation once an ordinary marker appeared.
  assert.equal(read("区间是[1, 2]。"), "区间是 1, 2 。");
});

test("speech projection drops a trailing source list but keeps prose sections", () => {
  assert.equal(normalizeSpeechContent("正文结论。\n\n## 参考资料\n- https://example.com/a\n- [1]: https://example.com/b"), "正文结论。");
  assert.equal(normalizeSpeechContent("正文。\n\n## 参考资料\n- 《某书》第三章讲得更细。"), "正文。 参考资料 1、《某书》第三章讲得更细。");
  assert.equal(normalizeSpeechContent("完成。\n\n**参考资料：**\n- https://a.test"), "完成。");
  assert.match(normalizeSpeechContent("正文。\n\n## 参考资料\nhttps://a.test。作者撤回了此结论。"), /作者撤回了此结论/u);
});

test("speech projection removes paired emphasis markers only", () => {
  const read = normalizeSpeechContent;
  assert.equal(read("这是**粗体**和*斜体*，还有***两者***与~~删除~~。"), "这是粗体和斜体，还有两者与删除。");
  assert.equal(read("**外层 *内层* 外层**"), "外层 内层 外层");
  assert.equal(read("__强调__ 与 _斜体_"), "强调 与 斜体");
  assert.equal(read("疗程 1~3天，2*3=6，变量 snake_case_name。"), "疗程 1~3天，2*3=6，变量 snake_case_name。");
  assert.equal(read("字面量 \\*不是强调\\*。"), "字面量 *不是强调*。");
  assert.equal(read("* 列表项\n注释*"), "1、列表项 注释");
  assert.equal(read("2*3*4=24，1024*768 像素。"), "2*3*4=24，1024*768 像素。");
  assert.equal(read("保留 ~~旧版\n接口~~，**跨行\n强调**。"), "保留 旧版 接口，跨行 强调。");
});

test("speech projection reads code spans literally", () => {
  const read = normalizeSpeechContent;
  assert.equal(read("计算 `2**3`、`a ** b`、`__init__` 和 `**/*.py`。"), "计算 2**3、a ** b、__init__ 和 **/*.py。");
  assert.equal(read("用 `List<String>` 存名字，`[1]` 不是引用。"), "用 List<String> 存名字， 1 不是引用。");
  assert.equal(read("**用 `x` 做**完"), "用 x 做完");
  assert.equal(read("``代码里有 ` 号`` 结束"), "代码里有 号 结束");
  assert.equal(read("单个 ` 反引号\n\n下一段 ` 不配对"), "单个 反引号 下一段 不配对");
});

test("speech projection keeps comparisons and text after URLs", () => {
  const read = normalizeSpeechContent;
  assert.equal(read("若 a<b 且 c>d，则停止。"), "若 a<b 且 c>d，则停止。");
  assert.equal(read("前文<span class=\"x\">正文</span><br/>后文"), "前文 正文 后文");
  assert.equal(read("（参见 https://example.org/a）后仍有效。"), "（参见 链接 ）后仍有效。");
  assert.equal(read("见 (https://en.wikipedia.org/wiki/Foo_(bar))。"), "见 。");
  assert.equal(read("官网（https://example.org）已更新。"), "官网 已更新。");
  assert.equal(read("访问 https://example.test/path. 然后继续"), "访问 链接 . 然后继续");
  assert.equal(read("第一段。\n\n---\n\n第二段。"), "第一段。 第二段。");
});

test("speech projection hides drafts before reading code and keeps real parentheses", () => {
  const read = normalizeSpeechContent;
  assert.equal(read("<think>草稿 `x</think>结论是 `y`。"), "结论是 y。");
  assert.equal(read("<think title=\"第一行\n第二行\">草稿</think>结论。"), "结论。");
  assert.equal(read("<details open>内容</details>，若 a<b and c>d 则停止。"), "内容 ，若 a<b and c>d 则停止。");
  assert.equal(read("调用 f()，输出空元组 ()。"), "调用 f()，输出空元组 ()。");
  assert.equal(read("参见 <https://例子.中国/论文>。"), "参见 链接 。");
  assert.equal(read("[`x`][`x`]。\n\n[`x`]: https://a.test"), "x。");
  assert.equal(read("x*2*3 与 共**3**个"), "x*2*3 与 共3个");
});

test("speech citations respect ordinals, values and spaced markers", () => {
  const read = normalizeSpeechContent;
  assert.equal(read("**第**[12]条。"), "第 12 条。");
  assert.equal(read("Results [1]. 结果[2,3]。"), "Results. 结果。");
  assert.equal(read("结果[2]。取区间[1,2]，数组[1]。"), "结果。取区间 1,2 ，数组 1 。");
  assert.equal(read("均值 <|x|>。"), "均值 <|x|>。");
});

test("speech projection never forwards Fish control syntax", () => {
  for (const sample of [
    "<|speaker:2|>你好<|phoneme_start|>ni3<|phoneme_end|>",
    "`<|speaker:2|>` 与 `<whisper>悄悄</whisper>`",
    "<*whisper*>悄悄话</*whisper*>",
    "<Soft>轻声</SOFT>",
  ]) {
    assert.doesNotMatch(normalizeSpeechContent(sample), /<\|[^|]*\|>|<\/?(?:emphasis|forceful|stress|slow|fast|soft|whisper)\s*>/iu, sample);
  }
});

test("speech projection stays linear on unclosed markup", { timeout: 2000 }, () => {
  const ticks = Array.from({ length: 300 }, (_, index) => `${"`".repeat(index + 1)}x`).join("");
  const nestedLabels = `${"[".repeat(8000)}x${"]".repeat(8000)}`;
  const punctuatedURL = `https://a.test/${"!.".repeat(8000)}`;
  const unclosedTags = `${"x<y ".repeat(20000)}>`;
  for (const sample of [ticks, "*a ".repeat(20000), `*${"字".repeat(100000)}`, "[[1]](".repeat(20000), "[^".repeat(20000), nestedLabels, `[x]: y\n${nestedLabels}`, punctuatedURL, unclosedTags, "`a".repeat(50000)]) {
    normalizeSpeechContent(sample);
  }
});

test("speech projection never forwards ASCII square brackets", () => {
  for (const sample of ["[a]", "\\[x\\]", "数组 [1, [2, 3]]", "[链接](https://example.com)", "![图](a.png)", "[[1]](u)", "A[i]"]) {
    assert.doesNotMatch(normalizeSpeechContent(sample), /[[\]]/u, sample);
  }
});

test("speech projection preserves ordered item numbers and numbers unordered items for readout", () => {
  assert.equal(normalizeSpeechContent("1. 一\n2. 二\n3. 三\n4. 四\n5. 五"), "1、一 2、二 3、三 4、四 5、五");
  assert.equal(normalizeSpeechContent("7) 七\n9) 九\n12. 十二"), "7、七 9、九 12、十二");
  assert.equal(normalizeSpeechContent("- 第一项\n+ 第二项\n* [x] 第三项\n- [ ] 第四项"), "1、第一项 2、第二项 3、已完成：第三项 4、未完成：第四项");
  assert.equal(normalizeSpeechContent("- 甲\n- 乙\n4. 丙\n8. 丁\n- 戊\n- 己"), "1、甲 2、乙 4、丙 8、丁 1、戊 2、己");
});

test("speech list counters survive continuations and loose items and restart after a paragraph", () => {
  assert.equal(normalizeSpeechContent("- 甲\n  甲的续行\n- 乙\n无缩进续行\n\n- 丙\n\n  丙的补充段落\n\n- 丁"), "1、甲 甲的续行 2、乙 无缩进续行 3、丙 丙的补充段落 4、丁");
  assert.equal(normalizeSpeechContent("- 甲\n- 乙\n\n普通段落。\n\n- 丙\n- 丁"), "1、甲 2、乙 普通段落。 1、丙 2、丁");
  assert.equal(normalizeSpeechContent("- 甲\n- 乙\n\n## 新列表\n- 丙"), "1、甲 2、乙 新列表 1、丙");
});

test("speech nested lists count each level and resume the parent after child items", () => {
  assert.equal(normalizeSpeechContent("- 父甲\n  - 子甲\n  - 子乙\n    - 孙甲\n    - 孙乙\n  - 子丙\n- 父乙\n  - 子丁"), "1、父甲 1、子甲 2、子乙 1、孙甲 2、孙乙 3、子丙 2、父乙 1、子丁");
  assert.equal(normalizeSpeechContent("3. 父甲\n   - 子甲\n\n   - 子乙\n4. 父乙\n   7) 子丙\n   8) 子丁\n   - 子戊"), "3、父甲 1、子甲 2、子乙 4、父乙 7、子丙 8、子丁 1、子戊");
});

test("speech list detection excludes decimals, prose, separators and omitted code or formula content", () => {
  assert.equal(normalizeSpeechContent("1.25 米\n版本 2.3.4\n-5 摄氏度\nword-word\n1.没有空格\n1234567890. 正文"), "1.25 米 版本 2.3.4 -5 摄氏度 word-word 1.没有空格 1234567890. 正文");
  assert.equal(normalizeSpeechContent("- 甲\n---\n- 乙\n- - -\n- 丙"), "1、甲 1、乙 1、丙");
  assert.equal(normalizeSpeechContent("- 甲\n\n```txt\n1. 代码\n- 代码\n```\n\n- 乙\n\n$$\n- 公式\n1. 公式\n$$\n\n- 丙"), "1、甲 这里是一段代码。 1、乙 这里有一条公式。 1、丙");
  assert.equal(normalizeSpeechContent("    - 代码\n    1. 代码\n\n- 正文"), "这里是一段代码。 1、正文");
  assert.equal(normalizeSpeechContent("- 甲\n\n      - 代码\n      1. 代码\n\n- 乙"), "1、甲 这里是一段代码。 2、乙");
  assert.equal(normalizeSpeechContent("    $$代码\n\n- 正文"), "这里是一段代码。 1、正文");
  assert.equal(normalizeSpeechContent("$$未闭合公式\n\n- 甲\n- 乙"), "这里有一条公式。 1、甲 2、乙");
  assert.equal(normalizeSpeechContent("- $$\n- \\begin{matrix}a & b\\end{matrix}\n$$\n- 正文"), "1、这里有一条公式。 2、正文");
  assert.equal(normalizeSpeechContent("- 甲\n  公式：\\[\n- \\begin{matrix}a & b\\end{matrix}\n  \\]\n- 乙"), "1、甲 公式：这里有一条公式。 2、乙");
  assert.equal(normalizeSpeechContent("项目 | 数值\n--- | ---\n内容 | 1.25\n\n- 正文"), "项目，数值。 内容，1.25。 1、正文");
});

test("speech keyboard keeps modifiers and IME native, stops on Enter, and interrupts real edits/navigation", () => {
  const action = (key, extra = {}, composing = false) => speechInputKeyAction({ key, ctrlKey: false, metaKey: false, altKey: false, ...extra }, composing);
  for (const key of ["Shift", "Control", "Alt", "Meta", "AltGraph"]) assert.equal(action(key), "preserve");
  for (const extra of [{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) assert.equal(action("Enter", extra), "stop");
  assert.equal(action("Enter", {}, true), "preserve");
  assert.equal(action("Enter", { nativeEvent: { isComposing: true } }), "preserve");
  assert.equal(action("Enter", { keyCode: 229 }), "preserve");
  assert.equal(action("ArrowDown", {}, true), "preserve");
  for (const key of [" ", "a", "ArrowLeft", "Home", "Tab", "Escape", "Backspace", "Delete"]) assert.equal(action(key), "interrupt");
  for (const key of ["a", "x", "v"]) assert.equal(action(key, { ctrlKey: true }), "interrupt");
  assert.equal(action("c", { ctrlKey: true }), "default");
  assert.equal(action(" ", { ctrlKey: true }), "default");
});

test("recording spectrum taps one existing microphone source and releases it with capture", async () => {
  let requests = 0; let sources = 0; let analysers = 0; let stopped = 0; let disconnected = 0; let worklet;
  const track = new EventTarget();
  Object.assign(track, { readyState: "live", muted: false, getSettings: () => ({}), stop() { stopped++; } });
  const mediaDevices = new EventTarget();
  mediaDevices.getUserMedia = async () => { requests++; return { getAudioTracks: () => [track], getTracks: () => [track] }; };
  class Context extends EventTarget {
    constructor() { super(); this.state = "running"; this.sampleRate = 48000; this.audioWorklet = { addModule: async () => {} }; }
    createMediaStreamSource() { sources++; return { connect() {}, disconnect() { disconnected++; } }; }
    createAnalyser() { analysers++; return { fftSize: 256, getFloatFrequencyData(data) { data.fill(-100); data[10] = -24; }, disconnect() { disconnected++; } }; }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  class Worklet extends EventTarget {
    constructor() { super(); worklet = this; this.port = { postMessage() {}, onmessage: null }; }
    connect() {}
    disconnect() { disconnected++; }
  }
  const received = [];
  const { startSpeechCapture } = await load("../features/chat/lib/speech-capture.ts", ["startSpeechCapture"], { createMediaSpectrum, AudioContext: Context, AudioWorkletNode: Worklet, navigator: { mediaDevices } });
  const capture = await startSpeechCapture({ maxSamples: 16000, onFrame: (frame, bands) => received.push({ frame, bands }), onLimit() {}, onError(error) { assert.fail(error); } });
  worklet.port.onmessage({ data: { type: "frame", frame: new Float32Array(320) } });
  assert.equal(requests, 1); assert.equal(sources, 1); assert.equal(analysers, 1);
  assert.equal(received[0].bands.length, 8);
  assert.ok(received[0].bands[3] > 0);
  assert.equal(received[0].bands.filter((value) => value > 0).length, 1);
  capture.cancel();
  assert.equal(stopped, 1); assert.equal(disconnected, 3);
  assert.equal(worklet.port.onmessage, null);
});

test("active speech revisions replace one range; intentional recordings start a new paragraph", () => {
  const segment = new SpeechDraftSegment("Existing draft.");
  assert.equal(segment.update("Hello"), "Existing draft.\nHello");
  assert.equal(segment.update("Hello, 世界！"), "Existing draft.\nHello, 世界！");
  const second = new SpeechDraftSegment(segment.update("Hello, 世界！"));
  assert.equal(second.update("Another sentence."), "Existing draft.\nHello, 世界！\nAnother sentence.");
  assert.equal(second.cancel(), "Existing draft.\nHello, 世界！");
  assert.equal(new SpeechDraftSegment("Draft\n").update("你好。"), "Draft\n你好。");
});

test("sample limit marks stopping before shared track release and keeps it alive for recognition final", async () => {
  let stopped = 0; let worklet; let limits = 0;
  const track = Object.assign(new EventTarget(), { readyState: "live", muted: false, getSettings: () => ({}), stop() { stopped++; } });
  const devices = Object.assign(new EventTarget(), { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) });
  class Context extends EventTarget {
    constructor() { super(); this.state = "running"; this.sampleRate = 48000; this.audioWorklet = { addModule: async () => {} }; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 256, disconnect() {} }; }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  class Worklet extends EventTarget { constructor() { super(); worklet = this; this.port = { onmessage: null, postMessage() {} }; } connect() {} disconnect() {} }
  const { startSpeechCapture } = await load("../features/chat/lib/speech-capture.ts", ["startSpeechCapture"], { createMediaSpectrum, AudioContext: Context, AudioWorkletNode: Worklet, navigator: { mediaDevices: devices } });
  const capture = await startSpeechCapture({ maxSamples: 16000, keepTrackUntilCancel: true, onFrame() {}, onLimit() { limits++; assert.equal(stopped, 0); }, onError(error) { assert.fail(error); } });
  worklet.port.onmessage({ data: { type: "stopped" } });
  await capture.stop();
  assert.equal(limits, 1); assert.equal(stopped, 0);
  capture.cancel(); capture.cancel();
  assert.equal(stopped, 1);
});
test("edits outside speech survive partial revisions and cancellation; edits inside stay authoritative", () => {
  const segment = new SpeechDraftSegment("Draft"); segment.update("hello");
  segment.reconcile("Edited draft\nhello");
  assert.equal(segment.update("hello world"), "Edited draft\nhello world");
  segment.reconcile("Edited draft\nhello world\nUser tail");
  assert.equal(segment.update("hello world!"), "Edited draft\nhello world!\nUser tail");
  assert.equal(segment.cancel(), "Edited draft\nUser tail");
  const edited = new SpeechDraftSegment("Draft"); edited.update("partial"); edited.reconcile("Draft\nmy correction");
  assert.equal(edited.update("late final"), "Draft\nmy correction");
  assert.equal(edited.cancel(), "Draft\nmy correction");
});

test("new speech inserts at the caret without deleting selected or trailing text", () => {
  const segment = new SpeechDraftSegment("前😀后 English", 3);
  assert.equal(segment.update("新句"), "前😀新句后 English");
  assert.equal(segment.selectionEnd, 5);
  assert.equal(segment.update("新句修订。"), "前😀新句修订。后 English");
  assert.equal(segment.cancel(), "前😀后 English");
  const beginning = new SpeechDraftSegment("suffix", 0);
  assert.equal(beginning.update("hello "), "hellosuffix");
});

test("capture resamples 48k to exact 16k sample limit and flushes the last partial frame", async () => {
  const source = await readFile(new URL("../public/speech-capture-worklet.js", import.meta.url), "utf8");
  let Processor;
  const frames = [];
  class Base { constructor() { this.port = { onmessage: null, postMessage: (event) => { if (event.frame) frames.push(event.frame); this.port.onmessage?.({ data: "ack" }); } }; } }
  vm.runInNewContext(source, { AudioWorkletProcessor: Base, sampleRate: 48000, Float32Array, registerProcessor: (_name, value) => { Processor = value; } });
  const processor = new Processor({ processorOptions: { maxSamples: 1001 } });
  for (let i = 0; i < 50; i++) processor.process([[new Float32Array(128).fill(0.25)]]);
  assert.equal(frames.reduce((sum, frame) => sum + frame.length, 0), 1001);
  assert.equal(frames.at(-1).length, 41);
  assert.ok(frames.every((frame) => frame.every((sample) => sample === 0.25)));
  const second = new Processor({ processorOptions: { maxSamples: 16000 } });
  const before = frames.length;
  second.process([[new Float32Array(128).fill(0.1)]]);
  second.port.onmessage({ data: "stop" });
  assert.equal(frames.slice(before).reduce((sum, frame) => sum + frame.length, 0), 42);

  const updated = new Processor({ processorOptions: { maxSamples: 20 } });
  const beforeUpdate = frames.length;
  updated.port.onmessage({ data: { type: "limit", maxSamples: 60 } });
  updated.process([[new Float32Array(128).fill(0.1)]]);
  updated.process([[new Float32Array(128).fill(0.1)]]);
  assert.equal(frames.slice(beforeUpdate).reduce((sum, frame) => sum + frame.length, 0), 60);
});

test("portable WASM encoder produces a mono 20ms raw Opus packet", async () => {
  const encoder = await createEncoder({ sampleRate: 16000, channels: 1, frameSize: 320, bitrate: 24000 });
  try {
    const packet = encoder.encodeFloat(new Float32Array(320));
    const info = await getPacketInfo(packet, { sampleRate: 16000 });
    assert.equal(info.channels, 1);
    assert.equal(info.samples, 320);
    assert.ok(packet.byteLength < 1275);
  } finally { encoder.free(); }
});

function hookRuntime() {
  let cursor = 0;
  const slots = [];
  const effects = [];
  const React = {
    useRef(value) { const index = cursor++; slots[index] ??= { current: value }; return slots[index]; },
    useState(value) { const index = cursor++; if (!(index in slots)) slots[index] = value; return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }]; },
    useCallback(callback, deps) { const index = cursor++; if (!slots[index] || deps.some((value, at) => value !== slots[index].deps[at])) slots[index] = { deps, callback }; return slots[index].callback; },
    useMemo(factory, deps) { const index = cursor++; if (!slots[index] || deps.some((value, at) => value !== slots[index].deps[at])) slots[index] = { deps, value: factory() }; return slots[index].value; },
    useSyncExternalStore(subscribe, snapshot) { const index = cursor++; if (!slots[index] || slots[index].subscribe !== subscribe) { slots[index]?.cleanup?.(); slots[index] = { subscribe, cleanup: subscribe(() => {}) }; } return snapshot(); },
    useEffect(callback, deps) { const index = cursor++; if (!slots[index] || deps.some((value, at) => value !== slots[index].deps[at])) effects.push(() => { slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: callback() }; }); },
  };
  React.useLayoutEffect = React.useEffect;
  return { React, render(callback) { cursor = 0; const result = callback(); while (effects.length) effects.shift()(); return result; }, cleanup() { for (const slot of slots) slot?.cleanup?.(); } };
}
async function setup(provider = "browser", duration = 120000, sharedTrack = false, options = {}) {
  const runtime = hookRuntime();
  const recognitions = [];
  let draft = "Prior draft";
  let scope = "chat:one";
  let userID = "account-one";
  let token = "token";
  const errors = [];
  const persisted = []; const committed = [];
  let stopped = 0;
  class Recognition {
    constructor() { recognitions.push(this); }
    start(track) { this.track = track; this.onstart?.(); }
    stop() { stopped++; }
    abort() {}
    result(text) { this.onresult?.({ results: { length: 1, item: () => ({ isFinal: true, length: 1, item: () => ({ transcript: text }) }) } }); }
  }
  let selectedProvider = provider;
  const capabilities = () => ({ selected_input_provider: selectedProvider, max_recording_duration_ms: duration, asr: [{ id: selectedProvider, streaming: ["wetype", "doubao-ime"].includes(selectedProvider), max_duration_ms: 120000, max_bytes: 8 * 1024 * 1024 }] });
  const remote = { capture: null, capturesStopped: 0, capturesCancelled: 0, requestedProviders: [], cancelledSessions: [], uploads: [], wavFrames: null, wavSamples: [], encoded: [], resolve: null, reject: null, sockets: [], events: [], flushTail: false, finalDuringFlush: false };
  class Socket {
    constructor() {
      this.bufferedAmount = 0;
      this.finished = new Promise((resolve) => { this.resolveFinished = resolve; });
      remote.sockets.push(this);
      if (!options.deferSocket) queueMicrotask(() => this.event("ready", 0));
    }
    event(type, sequence, text = "", sessionID = "remote", code) { this.onmessage?.({ data: JSON.stringify({ type, sequence, text, session_id: sessionID, code }) }); }
    send(data) {
      if (typeof data !== "string") { remote.events.push("packet"); return; }
      this.sent = JSON.parse(data).type;
      remote.events.push(this.sent);
      if (this.sent === "finish") this.resolveFinished();
    }
    close() {}
  }
  const globals = {
    React: runtime.React, SpeechDraftSegment, ...speechCapture,
    useOptionalAuthSession: () => ({ accessToken: token, user: { publicID: userID } }),
    useSpeechCapabilities: capabilities, refreshSpeechCapabilities: async () => { await options.configGate; return options.fresh?.() ?? capabilities(); }, beginRecordingActivity: () => ({ stop() {}, publishLevel() {} }),
    watchMicrophonePermission: async () => {}, cancelSpeechSession: async (_token, id) => { remote.cancelledSessions.push(id); },
    startSpeechCapture: async (capture) => {
      remote.capture = capture;
      await options.microphoneGate;
      if (!capture.signal.aborted) capture.onFrame(new Float32Array(320).fill(0.25));
      return {
        track: { id: "single-track", kind: "audio", readyState: "live" },
        setMaxSamples(maxSamples) { remote.captureLimit = maxSamples; },
        async stop() { remote.capturesStopped++; capture.onFrame(new Float32Array(80).fill(0.75)); },
        cancel() { remote.capturesCancelled++; },
      };
    },
    supportsBrowserRecognitionTrack: () => sharedTrack,
    prepareSpeechCaptureContext: () => undefined,
    speechWav: (frames, samples) => { remote.wavFrames = frames; remote.wavSamples = Array.from(frames).flatMap((frame) => Array.from(frame)); remote.uploads.push(samples); return new Blob(); },
    transcribeSpeech: () => new Promise((resolve, reject) => { remote.resolve = resolve; remote.reject = reject; }),
    createSpeechSession: async (_token, provider) => {
      remote.requestedProviders.push(provider);
      await options.sessionGate;
      return { id: "remote", ws_url: "/speech/ws", max_duration_ms: 120000, max_bytes: 8 * 1024 * 1024, ...options.remoteLimit };
    },
    speechResourceURL: () => "https://example.test/speech/ws", URL, WebSocket: Socket,
    createSpeechOpusEncoder: async (packet) => ({ encode(frame) { remote.encoded.push([frame[0], frame.length]); packet(new Uint8Array(10)); }, flush: async () => { remote.events.push("flush"); if (remote.flushTail) packet(new Uint8Array(10)); if (remote.finalDuringFlush) { remote.sockets[0].event("final", 3, "Final while flushing."); throw new Error("encoder closed after final"); } }, close() {} }),
    window: Object.assign(new EventTarget(), { isSecureContext: true, SpeechRecognition: Recognition, AudioWorkletNode: class {} }), navigator: { mediaDevices: {} }, supportsSpeechOpus: () => true,
    requestAnimationFrame: options.requestAnimationFrame ?? ((callback) => { queueMicrotask(callback); }),
    setTimeout: (callback, delay) => setTimeout(callback, options.startupTimeout != null && delay > 10000 && delay <= 15000 ? options.startupTimeout : delay),
  };
  const cloud = await load("../features/chat/lib/speech-cloud-input.ts", ["createSpeechCloudInput"], globals);
  const api = await load("../features/chat/hooks/use-chat-speech-input.ts", ["useChatSpeechInput"], { ...globals, ...cloud });
  const render = () => { const capturedScope = scope; return runtime.render(() => api.useChatSpeechInput({ draft, scopeKey: scope, language: "en", onDraftChange: (value) => { draft = value; }, onDraftPersist: (value) => persisted.push({ scope: capturedScope, draft: value }), onResultCommitted: (result) => committed.push(result), onError: (error) => errors.push(error), placeholder: "" })); };
  render();
  return { render, recognitions, errors, persisted, committed, remote, set provider(value) { selectedProvider = value; }, get draft() { return draft; }, set draft(value) { draft = value; }, set scope(value) { scope = value; }, set userID(value) { userID = value; }, set token(value) { token = value; }, get stopped() { return stopped; }, cleanup: runtime.cleanup };
}

function deferredInput() {
  let resolve, reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

test("streaming starts the microphone before configuration, and releases it before provider-ready on a quick stop", { timeout: 1000 }, async () => {
  const config = deferredInput();
  const state = await setup("wetype", 120000, false, { configGate: config.promise, deferSocket: true });
  try {
    const start = state.render().start();
    assert.ok(state.remote.capture, "microphone requested during the start gesture");
    await new Promise(setImmediate);
    assert.equal(state.render().status, "listening");
    assert.deepEqual(state.remote.requestedProviders, []);
    state.remote.capture.onFrame(new Float32Array(320).fill(0.5));
    const stop = state.render().stop();
    await new Promise(setImmediate);
    assert.equal(state.remote.capturesStopped, 1);
    assert.deepEqual(state.remote.encoded, []);

    config.resolve();
    await new Promise(setImmediate);
    const socket = state.remote.sockets[0];
    assert.deepEqual(state.remote.events, []);
    socket.event("ready", 0);
    await start;
    assert.deepEqual(state.remote.encoded, [[0.25, 320]], "only the first frame is encoded immediately");
    await socket.finished;
    assert.deepEqual(state.remote.encoded, [[0.25, 320], [0.5, 320], [0.75, 80]]);
    assert.deepEqual(state.remote.events, ["packet", "packet", "packet", "flush", "finish"]);
    socket.event("final", 1, "Kept the opening.");
    assert.equal(await stop, true);
    assert.equal(state.draft, "Prior draft\nKept the opening.");
  } finally { state.cleanup(); }
});

test("release before microphone permission closes any late track and does not reserve a server session", async () => {
  const permission = deferredInput();
  const state = await setup("wetype", 120000, false, { microphoneGate: permission.promise });
  try {
    const start = state.render().start();
    assert.equal(await state.render().stop(), false);
    await start;
    assert.equal(state.remote.capture.signal.aborted, true);
    permission.resolve();
    await new Promise(setImmediate);
    assert.equal(state.remote.capturesCancelled, 1);
    assert.deepEqual(state.remote.requestedProviders, []);
    assert.deepEqual(state.errors, ["noSpeech"]);
  } finally { state.cleanup(); }
});

test("permission denial during microphone setup reports the permission error and skips the server", async () => {
  const permission = deferredInput();
  const state = await setup("deepseek", 120000, false, { microphoneGate: permission.promise });
  try {
    const start = state.render().start();
    permission.reject(new DOMException("Denied", "NotAllowedError"));
    await start;
    assert.equal(state.render().status, "idle");
    assert.deepEqual(state.remote.requestedProviders, []);
    assert.deepEqual(state.errors, ["permissionDenied"]);
  } finally { state.cleanup(); }
});

test("a provider change during early capture discards the unopened audio and preserves the draft", async () => {
  const config = deferredInput();
  const state = await setup("wetype", 120000, false, { configGate: config.promise });
  try {
    const start = state.render().start();
    await new Promise(setImmediate);
    assert.equal(state.render().status, "listening");
    state.provider = "doubao-ime";
    config.resolve();
    await start;
    assert.equal(state.remote.capture.signal.aborted, true);
    assert.deepEqual(state.remote.requestedProviders, []);
    assert.equal(state.draft, "Prior draft");
    assert.deepEqual(state.errors, ["configurationChanged"]);
  } finally { state.cleanup(); }
});

test("DeepSeek clips the buffered first frames and stop tail to the actual WAV reservation before upload", async () => {
  const session = deferredInput();
  const state = await setup("deepseek", 120000, false, { sessionGate: session.promise, remoteLimit: { max_bytes: 44 + 350 * 2 } });
  try {
    const start = state.render().start();
    await new Promise(setImmediate);
    const stop = state.render().stop();
    await new Promise(setImmediate);
    assert.equal(state.remote.capturesStopped, 1);
    assert.deepEqual(state.remote.uploads, []);
    session.resolve();
    await start;
    await new Promise(setImmediate);
    assert.deepEqual(state.remote.uploads, [350]);
    assert.deepEqual(state.remote.wavSamples.slice(0, 320), Array(320).fill(8192));
    assert.deepEqual(state.remote.wavSamples.slice(320), Array(30).fill(24575));
    state.remote.resolve({ text: "WAV completed." });
    assert.equal(await stop, true);
  } finally { state.cleanup(); }
});

test("a relay handshake timeout releases the microphone and session without sending buffered audio", async () => {
  const state = await setup("wetype", 120000, false, { deferSocket: true, startupTimeout: 25 });
  try {
    await state.render().start();
    assert.equal(state.render().status, "idle");
    assert.equal(state.remote.capture.signal.aborted, true);
    assert.deepEqual(state.remote.cancelledSessions, ["remote"]);
    state.remote.sockets[0].event("ready", 0);
    assert.deepEqual(state.remote.encoded, []);
    assert.deepEqual(state.errors, ["network"]);
  } finally { state.cleanup(); }
});

test("relay delays cannot grow the preconnection audio buffer beyond its sample budget", async () => {
  const state = await setup("wetype", 120000, false, { deferSocket: true });
  try {
    const start = state.render().start();
    await new Promise(setImmediate);
    state.remote.capture.onFrame(new Float32Array(speechCapture.MAX_PENDING_SPEECH_SAMPLES));
    await start;
    assert.equal(state.remote.capture.signal.aborted, true);
    assert.deepEqual(state.remote.cancelledSessions, ["remote"]);
    assert.deepEqual(state.errors, ["network"]);
  } finally { state.cleanup(); }
});

test("cancelling while the relay reserves a session releases the late reservation", async () => {
  const session = deferredInput();
  const state = await setup("wetype", 120000, false, { sessionGate: session.promise });
  try {
    const start = state.render().start();
    await new Promise(setImmediate);
    assert.deepEqual(state.remote.requestedProviders, ["wetype"]);
    state.render().cancel();
    await start;
    session.resolve();
    await new Promise(setImmediate);
    assert.equal(state.remote.capture.signal.aborted, true);
    assert.deepEqual(state.remote.cancelledSessions, ["remote"]);
    assert.deepEqual(state.remote.sockets, []);
    assert.deepEqual(state.errors, []);
  } finally { state.cleanup(); }
});
test("manual editing ends the current segment immediately, persists partial and ignores late final/error", async () => {
  const state = await setup();
  try {
    await state.render().start(5);
    const recognition = state.recognitions[0]; recognition.result("Hello"); state.render();
    assert.equal(state.draft, "PriorHello draft");
    const result = recognition.onresult; const error = recognition.onerror;
    state.render().interruptForEditing(); state.render();
    result({ results: { length: 1, item: () => ({ length: 1, item: () => ({ transcript: "late replacement" }) }) } });
    error({ error: "aborted" });
    assert.equal(state.draft, "PriorHello draft");
    assert.equal(state.render().active, false);
    assert.equal(state.persisted.at(-1).draft, state.draft);
    assert.deepEqual(state.errors, []);
    await state.render().start(5); state.recognitions.at(-1).result("新😀"); state.render();
    assert.equal(state.draft, "Prior新😀Hello draft");
  } finally { state.cleanup(); }
});

test("browser sample and wall clock limits finish normally, retain final tail and allow another segment", async () => {
  for (const sharedTrack of [true, false]) {
    const state = await setup("browser", 10, sharedTrack);
    try {
      await state.render().start(); const recognition = state.recognitions[0]; recognition.result("Partial"); state.render();
      if (sharedTrack) { assert.equal(state.remote.capture.keepTrackUntilCancel, true); state.remote.capture.onLimit(); }
      else await new Promise((resolve) => setTimeout(resolve, 250));
      assert.equal(state.stopped, 1); assert.equal(state.render().status, "transcribing");
      recognition.onerror({ error: "aborted" }); recognition.result("Final tail."); recognition.onend(); await Promise.resolve(); state.render();
      assert.deepEqual(state.errors, []); assert.equal(state.draft, "Prior draft\nFinal tail."); assert.equal(state.render().active, false);
      await state.render().start(); assert.equal(state.render().active, true);
    } finally { state.cleanup(); }
  }
});

test("both streaming sources flush the extra native Opus tail before finish at the sample limit", async () => {
  for (const provider of ["doubao-ime", "wetype"]) {
    const state = await setup(provider, 1000);
    try {
      await state.render().start(); state.remote.flushTail = true;
      const socket = state.remote.sockets[0]; socket.event("transcript", 1, "partial"); state.render();
      state.remote.capture.onLimit(); await new Promise((resolve) => setTimeout(resolve, 0));
      assert.deepEqual(state.remote.events.slice(-3), ["flush", "packet", "finish"]);
      socket.event("final", 2, "Final tail."); await Promise.resolve(); state.render();
      assert.equal(state.draft, "Prior draft\nFinal tail."); assert.equal(state.render().active, false); assert.deepEqual(state.errors, []);
    } finally { state.cleanup(); }
  }
});

test("real stream service failures keep partial and are not classified as unsupported browser", async () => {
  const state = await setup("doubao-ime");
  try {
    await state.render().start(); const socket = state.remote.sockets[0]; socket.event("transcript", 1, "kept text"); state.render();
    socket.event("error", 2, "", "remote", "speech.failed"); state.render();
    assert.deepEqual(state.errors, ["processingFailed"]); assert.equal(state.draft, "Prior draft\nkept text"); assert.equal(state.render().active, false);
  } finally { state.cleanup(); }
});

test("a server final racing with encoder flush remains successful and explicit send still happens once", async () => {
  const state = await setup("doubao-ime");
  try {
    await state.render().start(); state.remote.finalDuringFlush = true; let sends = 0;
    await state.render().finishAndSend((text) => { sends++; assert.equal(text, "Prior draft\nFinal while flushing."); });
    state.render(); assert.equal(sends, 1); assert.deepEqual(state.errors, []); assert.equal(state.render().active, false);
  } finally { state.cleanup(); }
});

test("nonstreaming sample limit uploads the captured tail and completes without capability errors", async () => {
  const state = await setup("deepseek", 1000);
  try {
    await state.render().start(); state.remote.capture.onLimit(); await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(state.remote.uploads, [400]);
    assert.equal(state.remote.wavFrames.length, 0, "release PCM chunks while transcription is still pending");
    state.remote.resolve({ text: "Complete WAV tail.", sequence: 1 }); await new Promise((resolve) => setTimeout(resolve, 0)); state.render();
    assert.equal(state.render().active, false); assert.equal(state.draft, "Prior draft\nComplete WAV tail."); assert.deepEqual(state.errors, []);
  } finally { state.cleanup(); }
});

test("old browser recognition errors cannot terminate the replacement recognition", async () => {
  const state = await setup();
  try {
    await state.render().start();
    const first = state.recognitions[0]; first.result("First"); const lateError = first.onerror;
    first.onend(); state.render();
    lateError({ error: "aborted" });
    state.recognitions.at(-1).result("Second"); state.render();
    assert.equal(state.render().active, true);
    assert.equal(state.draft, "Prior draft\nFirst Second");
    assert.deepEqual(state.errors, []);
  } finally { state.cleanup(); }
});

test("manual interruption before nonstreaming transcription keeps only existing text and never uploads", async () => {
  const state = await setup("deepseek");
  try {
    await state.render().start();
    state.render().interruptForEditing(); state.render();
    assert.equal(state.render().active, false);
    assert.equal(state.draft, "Prior draft");
    assert.equal(state.persisted.at(-1).draft, "Prior draft");
    assert.deepEqual(state.remote.uploads, []);
  } finally { state.cleanup(); }
});

test("stop keeps browser tail and sending is exactly once; late callbacks cannot revive sent text", async () => {
  const state = await setup();
  try {
    await state.render().start(); const recognition = state.recognitions[0]; recognition.result("Partial"); state.render();
    let sends = 0;
    const input = state.render();
    const first = input.finishAndSend((finalDraft) => { sends++; assert.equal(finalDraft, "Prior draft\nFinal tail."); assert.equal(state.draft, "Prior draft\nFinal tail."); });
    const second = input.finishAndSend(() => { sends++; });
    assert.equal(sends, 0); assert.equal(state.stopped, 1);
    recognition.result("Final tail."); recognition.onend();
    await Promise.all([first, second]); assert.equal(sends, 1);
    state.draft = ""; recognition.result("Late old text"); assert.equal(state.draft, "");
  } finally { state.cleanup(); }
});

test("finish and send checks the account after the final frame and survives ordinary token renewal", async () => {
  for (const changeAccount of [true, false]) {
    let animate;
    const state = await setup("browser", 120000, false, { requestAnimationFrame: (callback) => { animate = callback; } });
    try {
      await state.render().start();
      const sent = [];
      const pending = state.render().finishAndSend((text) => { sent.push(text); });
      const recognition = state.recognitions[0];
      recognition.result("Voice result.");
      recognition.onend();
      await new Promise(setImmediate);
      assert.ok(animate, "the completed result is waiting to send");
      state.token = "new-token";
      if (changeAccount) {
        state.userID = "account-two";
        state.draft = "Another person's draft";
      }
      state.render();
      animate();
      await pending;
      assert.deepEqual(sent, changeAccount ? [] : ["Prior draft\nVoice result."]);
    } finally { state.cleanup(); }
  }
});
test("cancel only removes the current segment and changing conversations ignores late results", async () => {
  const state = await setup();
  try {
    await state.render().start(); state.recognitions[0].result("Current segment"); state.render().cancel(); assert.equal(state.draft, "Prior draft");
    await state.render().start(); const recognition = state.recognitions.at(-1); const late = recognition.onresult;
    state.scope = "chat:two"; state.draft = "Other draft"; state.render();
    late({ results: { length: 1, item: () => ({ length: 1, item: () => ({ transcript: "late" }) }) } });
    assert.equal(state.draft, "Other draft");
  } finally { state.cleanup(); }
});

test("completion events deduplicate message identity without replaying history to new subscribers", async () => {
  const api = await load("../features/chat/lib/response-completion.ts", ["publishResponseCompletion", "subscribeResponseCompletion"]);
  const seen = []; const stop = api.subscribeResponseCompletion((event) => seen.push(event.messageID));
  api.publishResponseCompletion({ conversationID: "one", messageID: "reply", content: "first" });
  api.publishResponseCompletion({ conversationID: "one", messageID: "reply", content: "duplicate" }); stop();
  api.subscribeResponseCompletion((event) => seen.push(event.messageID));
  assert.deepEqual(seen, ["reply"]);
});

test("DeepSeek waits for capture tail, preserves concurrent draft edits and never sends after recognition failure", async () => {
  const state = await setup("deepseek");
  try {
    await state.render().start();
    assert.deepEqual(state.errors, []);
    let sends = 0;
    const result = state.render().finishAndSend(() => { sends++; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(state.remote.uploads, [400]);
    assert.equal(sends, 0);
    state.draft = "User edit while waiting"; state.render();
    state.remote.resolve({ text: "Final result" });
    await result;
    assert.equal(state.draft, "User edit while waiting\nFinal result"); assert.equal(sends, 1);
    await state.render().start();
    const failure = state.render().finishAndSend(() => { sends++; });
    await new Promise((resolve) => setTimeout(resolve, 0)); state.remote.reject(new Error("failed"));
    await failure;
    assert.equal(sends, 1); assert.equal(state.draft, "User edit while waiting\nFinal result");
  } finally { state.cleanup(); }
});

test("streaming partials ignore stale sequence and identity; stop sends finish after audio flush then consumes final tail", async () => {
  const state = await setup("wetype");
  try {
    await state.render().start(); const socket = state.remote.sockets[0];
    assert.deepEqual(state.errors, []);
    socket.event("transcript", 2, "最新 partial"); socket.event("transcript", 1, "old"); socket.event("transcript", 5, "wrong", "another-session");
    assert.equal(state.draft, "Prior draft\n最新 partial"); state.render();
    let sends = 0; const result = state.render().finishAndSend(() => { sends++; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(socket.sent, "finish"); assert.equal(sends, 0);
    socket.event("final", 3, "最后一句。"); await result;
    assert.equal(state.draft, "Prior draft\n最后一句。"); assert.equal(sends, 1);
    socket.event("transcript", 10, "late"); assert.equal(state.draft, "Prior draft\n最后一句。");
  } finally { state.cleanup(); }
});

test("a site limit below ten seconds is exposed immediately and enforced by the recorder sample budget", async () => {
  const state = await setup("deepseek", 8000);
  try {
    await state.render().start();
    assert.equal(state.render().remainingMS, 8000);
    assert.equal(state.remote.captureLimit, 128000);
    state.remote.capture.onLimit();
    assert.equal(state.render().remainingMS, 0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    state.remote.resolve({ text: "At the limit" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(state.render().status, "idle");
    assert.equal(state.draft, "Prior draft\nAt the limit");
  } finally { state.cleanup(); }
});

test("session settlement synchronously persists current text and emits the exact result caret only when the user has not edited", async () => {
  const state = await setup();
  try {
    await state.render().start(); const recognition = state.recognitions.at(-1); recognition.result("Final sentence."); state.render();
    const stop = state.render().stop(); recognition.onend(); await stop;
    assert.equal(state.persisted.at(-1).draft, "Prior draft\nFinal sentence.");
    assert.equal(state.committed.at(-1).selectionEnd, "Prior draft\nFinal sentence.".length);
    await state.render().start(); const editedRecognition = state.recognitions.at(-1); editedRecognition.result("Partial"); state.render();
    state.draft = "I edited the draft\nPartial"; state.render();
    const editedStop = state.render().stop(); editedRecognition.result("Final."); editedRecognition.onend(); await editedStop;
    assert.equal(state.committed.length, 1); assert.equal(state.persisted.at(-1).draft, "I edited the draft\nFinal.");
  } finally { state.cleanup(); }
});

test("capture interruption preserves transcript, persists immediately and ignores late start callbacks", async () => {
  const state = await setup("wetype");
  try {
    await state.render().start(); state.remote.sockets[0].event("transcript", 1, "已识别的内容。"); state.render();
    state.remote.capture.onError("interrupted");
    assert.equal(state.render().status, "idle"); assert.equal(state.draft, "Prior draft\n已识别的内容。");
    assert.equal(state.persisted.at(-1).draft, state.draft); assert.deepEqual(state.errors, ["interrupted"]);
    state.remote.sockets[0].event("transcript", 10, "late"); assert.equal(state.draft, "Prior draft\n已识别的内容。");
    state.provider = "browser"; await state.render().start(); const recognition = state.recognitions.at(-1); const lateStart = recognition.onstart;
    state.render().cancel(); lateStart(); assert.equal(state.render().status, "idle");
  } finally { state.cleanup(); }
});

test("capability invalidation cannot publish an older in-flight provider and refreshes across tabs, focus and visible polling", async () => {
  const runtime = hookRuntime(); const requests = []; const timers = []; const broadcasts = [];
  const browser = Object.assign(new EventTarget(), { localStorage: { setItem: (key) => broadcasts.push(key) }, setInterval: (callback) => { timers.push(callback); return 1; }, clearInterval() {} });
  const document = Object.assign(new EventTarget(), { hidden: false });
  const api = await load("../shared/hooks/use-speech-capabilities.ts", ["useSpeechCapabilities", "refreshSpeechCapabilities", "invalidateSpeechCapabilities"], {
    React: runtime.React, window: browser, document, useOptionalAuthSession: () => ({ accessToken: "token", user: { publicID: "user" } }),
    getSpeechCapabilities: () => new Promise((resolve) => requests.push(resolve)),
  });
  const render = () => runtime.render(() => api.useSpeechCapabilities());
  try {
    render(); assert.equal(requests.length, 1);
    api.invalidateSpeechCapabilities(); assert.equal(broadcasts.length, 1);
    requests[0]({ selected_input_provider: "browser", asr: [], tts: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(requests.length, 2); assert.equal(render().selected_input_provider, undefined);
    requests[1]({ selected_input_provider: "deepseek", asr: [], tts: [] }); await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(render().selected_input_provider, "deepseek");
    browser.dispatchEvent(Object.assign(new Event("storage"), { key: broadcasts[0] }));
    requests[2]({ selected_input_provider: "wetype", asr: [], tts: [] }); await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(render().selected_input_provider, "wetype");
    document.hidden = true; timers[0](); assert.equal(requests.length, 3);
    document.hidden = false; browser.dispatchEvent(new Event("focus")); assert.equal(requests.length, 4);
    requests[3]({ selected_input_provider: "doubao-ime", asr: [], tts: [] }); await new Promise((resolve) => setTimeout(resolve, 0));
    const fresh = api.refreshSpeechCapabilities("token", "user"); assert.equal(requests.length, 5);
    requests[4]({ selected_input_provider: "browser", asr: [], tts: [] }); assert.equal((await fresh).selected_input_provider, "browser");
  } finally { runtime.cleanup(); }
});

test("known desktop Chrome can reuse the one capture track for native recognition while keeping its tail", async () => {
  const state = await setup("browser", 120000, true);
  try {
    await state.render().start(); const recognition = state.recognitions.at(-1);
    assert.equal(recognition.track.id, "single-track"); assert.ok(state.remote.capture);
    recognition.result("Native partial"); const pending = state.render().stop(); recognition.result("Native final."); recognition.onend(); await pending;
    assert.equal(state.draft, "Prior draft\nNative final."); assert.equal(state.remote.uploads.length, 0);
  } finally { state.cleanup(); }
});

test("track-overload allowlist excludes mobile, unknown Chromium brands and old Chrome without starting recognition", async () => {
  const run = async (navigator) => (await load("../features/chat/lib/speech-capture.ts", ["supportsBrowserRecognitionTrack"], { navigator })).supportsBrowserRecognitionTrack();
  const browser = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36", vendor: "Google Inc.", platform: "Win32", maxTouchPoints: 0, userAgentData: { brands: [{ brand: "Google Chrome", version: "140" }], platform: "Windows", mobile: false } };
  assert.equal(await run(browser), true);
  assert.equal(await run({ ...browser, userAgent: "Chrome/140 Android Mobile" }), false);
  assert.equal(await run({ ...browser, userAgentData: { ...browser.userAgentData, brands: [{ brand: "Chromium", version: "140" }] } }), false);
  assert.equal(await run({ ...browser, userAgentData: { ...browser.userAgentData, brands: [{ brand: "Google Chrome", version: "134" }] } }), false);
  assert.equal(await run({ ...browser, userAgent: "iPhone Chrome/140" }), false);
});

async function playbackSetup({ fail = false, expectedVersion, deferred = false, incomplete = false, statuses = [], settledStatuses = [], expiredReads = 0, audioErrors = [], sampleCount = 240, clockScale = 1, chunkSizes = [], gatedChunks = [], streamingHeader = false, holdStream = false, deferSettlement = false, deferredAudio = false, operationDeadlineMS = 3000, readDeadlineMS = 25000, cuts = {}, capturePCM = false, metadataBytes = false, submitDisconnects = [], sessionID = "", collapsed = false } = {}) {
  const stats = { syntheses: 0, requests: [], reads: 0, contexts: 0, closed: 0, recording: false, resolve: null, samples: 0, maxBufferSamples: 0, maxAhead: 0, cancelled: 0, starts: 0, streamComplete: false, startsBeforeComplete: 0, finishStream: null, settle: null, inFlightSyntheses: 0, maxConcurrentSyntheses: 0, contextList: [], intervals: new Map(), timers: new Map(), activeActivities: 0, analysisSamples: 0, resumeCalls: 0, suspendCalls: 0, stoppedSources: 0, analyzersDisposed: 0, statusSignals: [], audioSignals: [], resolveAudio: null };
  const renderedPCM = [];
  const schedule = [];
  const chunkGates = new Map();
  const readPaths = [];
  const synthesisIDs = new Map();
  class Target extends EventTarget {
    constructor() { super(); this.listeners = new Map(); }
    addEventListener(type, listener, options) { const entries = this.listeners.get(type) ?? new Set(); entries.add(listener); this.listeners.set(type, entries); super.addEventListener(type, listener, options); }
    removeEventListener(type, listener, options) { this.listeners.get(type)?.delete(listener); super.removeEventListener(type, listener, options); }
    get listenerCount() { return [...this.listeners.values()].reduce((sum, entries) => sum + entries.size, 0); }
  }
  class Context extends Target {
    constructor(options) { super(); this.sampleRate = options?.sampleRate ?? 48000; stats.contexts++; stats.contextList.push(this); this.state = "running"; this.started = performance.now(); this.time = 0; }
    get currentTime() { return this.time + (this.state === "running" ? (performance.now() - this.started) / 1000 * clockScale : 0); }
    setState(state) { this.time = this.currentTime; this.started = performance.now(); this.state = state; this.dispatchEvent(new Event("statechange")); }
    async resume() { stats.resumeCalls++; if (this.resumeMode === "reject") throw new Error("gesture needed"); if (this.resumeMode === "pending") await new Promise((resolve) => { this.resolveResume = resolve; }); if (this.state !== "closed") this.setState("running"); }
    async suspend() { stats.suspendCalls++; if (this.suspendMode === "pending") await new Promise((resolve) => { this.resolveSuspend = resolve; }); if (this.state !== "closed") this.setState("suspended"); }
    async close() { if (this.state !== "closed") stats.closed++; this.setState("closed"); }
    createAnalyser() { return { fftSize: 256, getFloatTimeDomainData(buffer) { stats.analysisSamples++; buffer.fill(0); }, disconnect() { stats.analyzersDisposed++; } }; }
    createBuffer(_channels, count, sampleRate) { stats.samples += count; stats.maxBufferSamples = Math.max(stats.maxBufferSamples, count); const channel = new Float32Array(count); return { duration: count / sampleRate, getChannelData: () => channel }; }
    createBufferSource() { const context = this; return { connect() {}, disconnect() {}, stop() { stats.stoppedSources++; }, start(when) { stats.starts++; if (capturePCM) { renderedPCM.push(...this.buffer.getChannelData(0)); schedule.push([when, this.buffer.duration]); } stats.maxAhead = Math.max(stats.maxAhead, when + this.buffer.duration - context.currentTime); if (!stats.streamComplete) stats.startsBeforeComplete++; } }; }
  }
  const document = Object.assign(new Target(), { hidden: false });
  const window = Object.assign(new Target(), { location: { origin: "https://example.test" } });
  const timerGlobals = {
    setInterval(callback, milliseconds) { const timer = setInterval(callback, milliseconds); stats.intervals.set(timer, milliseconds); return timer; },
    clearInterval(timer) { stats.intervals.delete(timer); clearInterval(timer); },
    setTimeout(callback, milliseconds) { const timer = setTimeout(() => { stats.timers.delete(timer); callback(); }, milliseconds === 3000 ? operationDeadlineMS : milliseconds === 25000 ? readDeadlineMS : milliseconds); stats.timers.set(timer, milliseconds); return timer; },
    clearTimeout(timer) { stats.timers.delete(timer); clearTimeout(timer); },
  };
  const signalPromise = (pending, signal) => new Promise((resolve, reject) => {
    const aborted = () => reject(new DOMException("Aborted", "AbortError"));
    signal?.addEventListener("abort", aborted, { once: true });
    pending.then(resolve, reject).finally(() => signal?.removeEventListener("abort", aborted));
    if (signal?.aborted) aborted();
  });
  const { createSpeechPlaybackLifecycle } = await load("../features/chat/lib/speech-playback-lifecycle.ts", ["createSpeechPlaybackLifecycle"], {
    ...timerGlobals, document, window, createMediaSpectrum, isRecordingActive: () => stats.recording,
    readSessionID: () => sessionID, SESSION_SNAPSHOT_CHANGED_EVENT: "session-snapshot-changed",
    beginPlaybackActivity: () => { stats.activeActivities++; let stopped = false; return { stop() { if (!stopped) stats.activeActivities--; stopped = true; }, publishLevel() {} }; },
  });
  const audio = new Uint8Array(44 + sampleCount * 2);
  const jobOrder = new Map();
  const view = new DataView(audio.buffer);
  for (const [offset, text] of [[0, "RIFF"], [8, "WAVEfmt "], [36, "data"]]) for (let i = 0; i < text.length; i++) audio[offset + i] = text.charCodeAt(i);
  view.setUint32(4, streamingHeader ? 0xffffffff : audio.length - 8, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 24000, true); view.setUint16(34, 16, true); view.setUint32(40, streamingHeader ? 0xffffffff : sampleCount * 2, true);
  if (capturePCM) for (let index = 0; index < sampleCount; index++) view.setInt16(44 + index * 2, index % 32767, true);
  const globals = {
    ...timerGlobals, ...replySpeech, ...speechSegments, ApiError, ApiNetworkError, AudioContext: Context, createSpeechPlaybackLifecycle, normalizeSpeechContent, document, window, URL,
    isRecordingActive: () => stats.recording,
    synthesizeSpeech: (_token, text, options, requestID, retry, signal) => {
      stats.syntheses++; stats.requests.push({ text, options, requestID, retry, signal });
      if (expectedVersion && options.configurationVersion !== expectedVersion) return Promise.reject(new ApiError("speech configuration changed", 409, undefined, "speech.tts_configuration_changed"));
      stats.inFlightSyntheses++; stats.maxConcurrentSyntheses = Math.max(stats.maxConcurrentSyntheses, stats.inFlightSyntheses);
      const id = synthesisIDs.get(requestID) ?? `audio-${stats.syntheses}`;
      synthesisIDs.set(requestID, id);
      if (!jobOrder.has(id)) jobOrder.set(id, jobOrder.size);
      const result = { id, media_url: `/api/v1/speech/tts/${id}/audio`, status: statuses[stats.syntheses - 1] ?? "pending" };
      const promise = submitDisconnects.includes(stats.syntheses) ? Promise.reject(new ApiNetworkError()) : fail ? Promise.reject(new Error("failed")) : deferred ? new Promise((resolve) => { stats.resolve = () => resolve(result); }) : Promise.resolve(result);
      return signalPromise(promise, signal).finally(() => { stats.inFlightSyntheses--; });
    },
    streamSpeechSynthesis: async (...args) => {
      const result = await globals.synthesizeSpeech(...args);
      const audio = collapsed ? await globals.authedFetch("/api/v1/speech/tts", { signal: args[5] }) : undefined;
      return { result, audio };
    },
    getSpeechSynthesis: async (_token, id, signal) => {
      stats.statusSignals.push(signal);
      const result = { status: settledStatuses[jobOrder.get(id)] ?? (incomplete ? "uncertain" : holdStream && !stats.streamComplete ? "pending" : "complete") };
      if (metadataBytes && result.status === "complete") result.audio_bytes = audio.length;
      return signalPromise(deferSettlement ? new Promise((resolve) => { stats.settle = () => resolve(result); }) : Promise.resolve(result), signal);
    },
    authedFetch: async (path, options) => {
      stats.reads++;
      readPaths.push(path);
      stats.audioSignals.push(options.signal);
      if (audioErrors[stats.reads - 1]) throw audioErrors[stats.reads - 1];
      if (stats.reads <= expiredReads) throw Object.assign(new Error("expired"), { status: 410 });
      let offset = 0; let index = 0; let cancelled = false;
      const cut = cuts[stats.reads];
      const endOfRead = cut?.bytes ?? audio.length;
      const response = new Response(new ReadableStream({
        pull(controller) {
          if (offset >= endOfRead) {
            if (cut) {
              const finish = () => { if (cancelled) return; if (cut.error) controller.error(Object.assign(new Error("disconnected"), { name: "TypeError" })); else controller.close(); };
              if (cut.deferred) return new Promise((resolve) => { stats.finishCut = () => { finish(); resolve(); }; });
              finish(); return;
            }
            if (holdStream) return new Promise((resolve) => { stats.finishStream = () => { stats.streamComplete = true; if (!cancelled) controller.close(); resolve(); }; });
            stats.streamComplete = true; controller.close(); return;
          }
          const chunkIndex = index++;
          const end = Math.min(endOfRead, offset + (chunkSizes[chunkIndex] ?? audio.length));
          const enqueue = () => { if (!cancelled) { controller.enqueue(audio.subarray(offset, end)); offset = end; } };
          if (gatedChunks.includes(chunkIndex)) return new Promise((resolve) => {
            chunkGates.set(chunkIndex, () => { chunkGates.delete(chunkIndex); enqueue(); resolve(); });
          });
          enqueue();
        },
        cancel() { cancelled = true; stats.cancelled++; },
      }));
      return deferredAudio ? new Promise((resolve) => { stats.resolveAudio = () => resolve(response); }) : response;
    },
  };
  const api = await load("../features/chat/lib/speech-playback.ts", ["configureSpeechPlayback", "playSpeech", "stopSpeechPlayback", "stopSpeechPlaybackForMessage", "reconcileSpeechPlaybackMessage", "getSpeechPlaybackState", "splitSpeechText", "normalizeSpeechText"], globals);
  const configure = api.configureSpeechPlayback;
  stats.refreshes = 0;
  api.configureSpeechPlayback = ({ scope, user, token, enabled, refreshOutput, ...controls }) => {
    const output = enabled ? controls : undefined;
    configure({ scope, user, token, output, refreshOutput: async () => {
      stats.refreshes++;
      return refreshOutput ? refreshOutput() : output;
    } });
  };
  const config = { scope: "conversation", user: "user", token: "token", provider: "deepseek", voice: "stella", enabled: true };
  api.configureSpeechPlayback(config);
  const changeSession = (nextSessionID) => {
    sessionID = nextSessionID;
    window.dispatchEvent(Object.assign(new Event("session-snapshot-changed"), { detail: { sessionID } }));
  };
  return { api, stats, config, document, window, renderedPCM, schedule, chunkGates, readPaths, synthesisIDs, changeSession };
}

test("Web Audio opens the playback clock at the advertised rate or the legacy 24 kHz default", async () => {
  const { api, stats, config } = await playbackSetup();
  for (const rate of [undefined, 24000, 44100]) {
    api.configureSpeechPlayback({ ...config, sampleRate: rate });
    await api.playSpeech("sample-rate", "Check the playback clock", assert.fail);
    assert.equal(stats.contextList.at(-1).sampleRate, rate ?? 24000);
  }
});

test("Web Audio consumes stable reply blocks before completion and shares the clock across segments", async () => {
  const { api, stats, config, schedule } = await playbackSetup({ sampleCount: 4800, capturePCM: true });
  api.configureSpeechPlayback({ ...config, autoReadEnabled: true });
  const stream = replySpeech.createReplySpeechStream("live");
  const finished = api.playSpeech("live", "", assert.fail, { stream, autoRead: true });
  stream.append("First sentence.\n\nThe second paragraph is still arriving");
  await waitForPlayback(() => stats.starts > 0);
  assert.equal(stream.snapshot.done, false);
  assert.deepEqual(stats.requests.map((request) => request.text), ["First sentence."]);
  stream.finish();
  await finished;
  assert.equal(stats.reads, 2);
  assert.equal(schedule.length, 2);
  assert.ok(Math.abs(schedule[0][0] + schedule[0][1] - schedule[1][0]) < 1e-6);
});

test("failed generation never submits its buffered tail, while explicit stop releases it", async () => {
  for (const stop of [false, true]) {
    const { api, stats, config } = await playbackSetup({ clockScale: 100 });
    api.configureSpeechPlayback({ ...config, autoReadEnabled: true });
    const source = replySpeech.createReplySpeechStream("settlement");
    const playing = api.playSpeech("settlement", "", assert.fail, { stream: source, autoRead: true });
    source.append("The first paragraph is already stable.\n\nThe final sentence is still arriving");
    await waitForPlayback(() => stats.starts > 0);
    assert.equal(stats.syntheses, 1);
    if (stop) source.requestStop();
    source.settle();
    await playing;
    assert.equal(stats.syntheses, stop ? 2 : 1);
  }
});

test("negotiated POST starts playback directly and HTTP recovery uses the same cached synthesis", async () => {
  const { api, stats, config, readPaths, renderedPCM } = await playbackSetup({ collapsed: true, clockScale: 100, capturePCM: true, metadataBytes: true,
    sampleCount: 720, streamingHeader: true, cuts: { 1: { bytes: 44 + 302 * 2, error: true } } });
  api.configureSpeechPlayback({ ...config, autoReadEnabled: true });
  await api.playSpeech("message", "Test the negotiated audio stream", assert.fail, { autoRead: true });
  assert.equal(stats.syntheses, 1);
  assert.deepEqual(readPaths, ["/api/v1/speech/tts", "/api/v1/speech/tts/audio-1/audio"]);
  assert.deepEqual(renderedPCM, Array.from({ length: 720 }, (_, index) => index / 32768));
});

test("TTS synthesis identity is separate from playback: repeated play reuses one synthesis and current voice changes its version", async () => {
  const { api, stats, config } = await playbackSetup(); const errors = [];
  await api.playSpeech("message", "Hello", (error) => errors.push(error));
  await api.playSpeech("message", "Hello", (error) => errors.push(error));
  assert.equal(stats.syntheses, 1); assert.equal(stats.reads, 2); assert.deepEqual(errors, []);
  api.configureSpeechPlayback({ ...config, voice: "tide" }); await api.playSpeech("message", "Hello", (error) => errors.push(error));
  assert.equal(stats.syntheses, 2); assert.equal(stats.closed, stats.contexts);
  assert.throws(() => api.splitSpeechText("汉".repeat(50001)), /tooLong/);
});

test("TTS plays large transport chunks and fragmented streaming WAV headers without dropping audio or allocating large PCM buffers", async () => {
  for (const chunkSizes of [[44 + 28 * 48000], [1, 7, 13, 22, 2, 144001]]) {
    const { api, stats } = await playbackSetup({ sampleCount: 28 * 24000, clockScale: 1000, chunkSizes, streamingHeader: true });
    const errors = [];
    await api.playSpeech("message", "Long audio", error => errors.push(error));
    assert.deepEqual(errors, []);
    assert.equal(stats.samples, 28 * 24000);
    assert.ok(stats.maxBufferSamples <= 4800);
    assert.equal(stats.closed, stats.contexts);
    assert.equal(api.getSpeechPlaybackState().status, "idle");
  }
});

test("MiMo schedules streaming WAV audio while the synthesis job and media stream are still unfinished", async () => {
  const { api, stats, config } = await playbackSetup({ holdStream: true, sampleCount: 36000, streamingHeader: true, chunkSizes: [7, 13, 24, 480] });
  api.configureSpeechPlayback({ ...config, ...resolveSpeechPreferences(mimoCapability, {}), maxWeightedCharacters: 1200 });
  let completed = false; const errors = [];
  const playback = api.playSpeech("message", "现在就开始播放。", (reason) => errors.push(reason)).finally(() => { completed = true; });
  try {
    for (let attempt = 0; attempt < 100 && (!stats.starts || !stats.finishStream); attempt++) await new Promise((resolve) => setTimeout(resolve, 2));
    assert.ok(stats.startsBeforeComplete > 0);
    assert.equal(stats.streamComplete, false);
    assert.equal(completed, false);
    assert.equal(api.getSpeechPlaybackState().status, "playing");
    assert.equal(stats.requests[0].options.provider, "mimo");
    assert.equal(stats.requests[0].options.speed, "fast");
  } finally { stats.finishStream?.(); await playback; }
  assert.deepEqual(errors, []);
  assert.equal(api.getSpeechPlaybackState().status, "idle");
});

test("sparse startup WAV chunks wait for a PCM cushion, then play continuously before the stream completes", async () => {
  const { api, stats, renderedPCM, schedule, chunkGates } = await playbackSetup({
    sampleCount: 36000, chunkSizes: [44 + 1920 * 2 + 1, 2880 * 2 - 1], gatedChunks: [1, 2],
    streamingHeader: true, capturePCM: true, holdStream: true,
  });
  const pending = api.playSpeech("message", "A streaming reply", assert.fail);
  try {
    for (const index of [1, 2]) {
      await waitForPlayback(() => chunkGates.has(index));
      // Let the reader handle the previous chunk while the next chunk is unavailable.
      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(stats.starts, 0);
      assert.equal(api.getSpeechPlaybackState().status, "loading");
      chunkGates.get(index)();
    }
    await waitForPlayback(() => stats.starts > 2 && Boolean(stats.finishStream));
    assert.equal(stats.streamComplete, false);
  } finally {
    for (const release of chunkGates.values()) release();
    if (stats.finishStream) stats.finishStream();
    else api.stopSpeechPlayback();
    await pending;
  }
  assert.deepEqual(renderedPCM, Array.from({ length: 36000 }, (_, index) => index % 32767 / 32768));
  assert.ok(stats.maxAhead <= 0.81);
  for (let i = 1; i < schedule.length; i++) {
    const [start, duration] = schedule[i - 1];
    assert.ok(Math.abs(schedule[i][0] - start - duration) < 1e-6, "adjacent PCM blocks should share a playback boundary");
  }
});

const longMiMoReply = `${"甲".repeat(420)}。${"乙".repeat(420)}。${"丙".repeat(250)}。`;

test("MiMo auto-read resumes a thousand-character reply at the exact frame after a disconnected or silently truncated WAV", async () => {
  const sampleCount = 1440;
  for (const error of [true, false]) {
    const { api, stats, config, renderedPCM, readPaths, synthesisIDs } = await playbackSetup({
      sampleCount, clockScale: 1000, metadataBytes: true, streamingHeader: true, capturePCM: true,
      cuts: { 2: { bytes: 44 + 511 * 2 + 1, error } },
    });
    api.configureSpeechPlayback({ ...config, ...resolveSpeechPreferences(mimoCapability, {}), maxWeightedCharacters: 1200, autoReadEnabled: true });
    await api.playSpeech("long-auto", longMiMoReply, assert.fail, { autoRead: true });
    assert.equal(stats.syntheses, 3);
    assert.equal(synthesisIDs.size, 3);
    assert.equal(stats.requests.map(({ text }) => text).join(""), longMiMoReply);
    assert.deepEqual(readPaths, ["/api/v1/speech/tts/audio-1/audio", "/api/v1/speech/tts/audio-2/audio", "/api/v1/speech/tts/audio-2/audio", "/api/v1/speech/tts/audio-3/audio"]);
    assert.deepEqual(renderedPCM, Array.from({ length: sampleCount * 3 }, (_, index) => index % sampleCount / 32768));
    assert.equal(api.getSpeechPlaybackState().status, "idle");
  }
});

test("MiMo auto-read honors an explicit pause and discards recovery on navigation or configuration change", async () => {
  for (const action of ["resume", "navigate", "reconfigure"]) {
    const { api, stats, config } = await playbackSetup({ sampleCount: 36000, clockScale: 20, metadataBytes: true, streamingHeader: true, cuts: { 2: { bytes: 44 + 30000 * 2, error: true, deferred: true } } });
    const output = { ...config, ...resolveSpeechPreferences(mimoCapability, {}), maxWeightedCharacters: 1200, autoReadEnabled: true };
    api.configureSpeechPlayback(output);
    const pending = api.playSpeech("long-auto", longMiMoReply, assert.fail, { autoRead: true });
    await waitForPlayback(() => Boolean(stats.finishCut) && stats.samples > 36000);
    await api.playSpeech("long-auto", longMiMoReply, assert.fail, { manual: true });
    stats.finishCut();
    assert.equal(api.getSpeechPlaybackState().status, "paused");
    if (action === "resume") {
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(stats.reads, 2);
      await api.playSpeech("long-auto", longMiMoReply, assert.fail, { manual: true });
    } else if (action === "navigate") {
      api.configureSpeechPlayback({ ...output, scope: "different-conversation" });
    } else {
      api.configureSpeechPlayback({ ...output, configurationVersion: "changed" });
    }
    await pending;
    assert.equal(stats.reads, action === "resume" ? 4 : 2);
    assert.equal(stats.syntheses, 3);
  }
});

test("MiMo auto-read cancels a stalled media reader and reconnects from the frames that played", async () => {
  const { api, stats, config, readPaths } = await playbackSetup({ clockScale: 1000, metadataBytes: true, readDeadlineMS: 40, cuts: { 2: { bytes: 144, deferred: true } } });
  api.configureSpeechPlayback({ ...config, ...resolveSpeechPreferences(mimoCapability, {}), maxWeightedCharacters: 1200, autoReadEnabled: true });
  await api.playSpeech("long-auto", longMiMoReply, assert.fail, { autoRead: true });
  assert.equal(stats.cancelled, 1);
  assert.equal(readPaths[1], readPaths[2]);
  assert.equal(stats.samples, 720);
  assert.equal(stats.timers.size, 0);
});

test("MiMo auto-read reconciles a lost next-segment submission with its original ID", async () => {
  const { api, stats, config, synthesisIDs } = await playbackSetup({ clockScale: 1000, submitDisconnects: [2] });
  api.configureSpeechPlayback({ ...config, ...resolveSpeechPreferences(mimoCapability, {}), maxWeightedCharacters: 1200, autoReadEnabled: true });
  await api.playSpeech("long-auto", longMiMoReply, assert.fail, { autoRead: true });
  assert.equal(stats.reads, 3);
  assert.equal(stats.syntheses, 4);
  assert.equal(synthesisIDs.size, 3);
  assert.equal(stats.requests[1].requestID, stats.requests[2].requestID);
  assert.equal(stats.requests[1].text, stats.requests[2].text);
  assert.equal(stats.requests[2].retry, false);
  assert.equal(stats.samples, 720);
});

test("a different authentication session aborts playback before an in-flight attempt can adopt another account's token", async () => {
  const { api, stats, config, changeSession } = await playbackSetup({ deferred: true, sessionID: "account-a" });
  api.configureSpeechPlayback({ ...config, ...resolveSpeechPreferences(mimoCapability, {}), autoReadEnabled: true });
  const pending = api.playSpeech("current", "Private reply", assert.fail, { autoRead: true });
  await waitForPlayback(() => Boolean(stats.resolve));
  changeSession("account-a");
  assert.equal(stats.requests[0].signal.aborted, false);
  changeSession("account-b");
  assert.equal(stats.requests[0].signal.aborted, true);
  stats.resolve();
  await pending;
  assert.equal(stats.reads, 0);
  assert.equal(api.getSpeechPlaybackState().status, "idle");
});

test("automatic recovery is bounded and stops on uncertain upstream audio without paying for another attempt", async () => {
  const cut = { bytes: 144, error: true };
  for (const upstreamUncertain of [false, true]) {
    const { api, stats, config } = await playbackSetup({ clockScale: 1000, metadataBytes: true, cuts: { 2: cut, 3: cut, 4: cut }, settledStatuses: upstreamUncertain ? ["complete", "uncertain"] : [] });
    api.configureSpeechPlayback({ ...config, ...resolveSpeechPreferences(mimoCapability, {}), maxWeightedCharacters: 1200, autoReadEnabled: true });
    const errors = [];
    await api.playSpeech("long-auto", longMiMoReply, (error) => errors.push(error), { autoRead: true });
    assert.deepEqual(errors, [upstreamUncertain ? "generationInterrupted" : "failed"]);
    assert.equal(stats.syntheses, 3);
    assert.equal(stats.reads, upstreamUncertain ? 2 : 4);
    assert.equal(stats.samples, 290);
    assert.equal(api.getSpeechPlaybackState().status, "error");
  }
});

test("TTS cache separates provider, scope, voice, speed and style but survives token rotation and repeated clicks", async () => {
  const { api, stats, config } = await playbackSetup({ clockScale: 1000 });
  const variants = [
    config,
    { ...config, provider: "mimo", voice: "冰糖", speed: "fast", style: "自然" },
    { ...config, provider: "mimo", voice: "冰糖", speed: "normal", style: "自然" },
    { ...config, provider: "mimo", voice: "冰糖", speed: "normal", style: "" },
    { ...config, provider: "mimo", voice: "Mia", speed: "normal", style: "" },
    { ...config, scope: "another-conversation" },
  ];
  for (const [index, variant] of variants.entries()) {
    api.configureSpeechPlayback(variant);
    await api.playSpeech("message", "Hello", assert.fail);
    api.configureSpeechPlayback({ ...variant, token: "rotated-token" });
    await api.playSpeech("message", "Hello", assert.fail);
    assert.equal(stats.syntheses, index + 1);
  }
  api.configureSpeechPlayback({ ...config, user: "another-user" });
  await api.playSpeech("message", "Hello", assert.fail);
  assert.equal(stats.syntheses, variants.length + 1);
});

test("new playback verifies model and configuration revision before reusing audio, once per reply", async () => {
  const { api, stats, config } = await playbackSetup({ clockScale: 1000 });
  let output = { provider: "mimo", voice: "冰糖", model: "model-one", configurationVersion: "one", maxWeightedCharacters: 5 };
  let rejectRefresh = false;
  const refreshOutput = async () => {
    if (rejectRefresh) throw new Error("capabilities unavailable");
    return output;
  };
  api.configureSpeechPlayback({ ...config, ...output, refreshOutput });
  await api.playSpeech("message", "Hello again", assert.fail);
  assert.equal(stats.refreshes, 1);
  assert.equal(stats.syntheses, 2);

  rejectRefresh = true;
  const errors = [];
  await api.playSpeech("message", "Hello again", (error) => errors.push(error));
  assert.deepEqual(errors, ["failed"]);
  assert.equal(stats.reads, 2);
  rejectRefresh = false;

  output = { ...output, model: "model-two" };
  await api.playSpeech("message", "Hello again", assert.fail);
  assert.equal(stats.syntheses, 4);
  output = { ...output, configurationVersion: "two" };
  await api.playSpeech("message", "Hello again", assert.fail);
  assert.equal(stats.syntheses, 6);
  await api.playSpeech("message", "Hello again", assert.fail);
  assert.equal(stats.syntheses, 6);
  assert.equal(stats.reads, 8);
  assert.equal(stats.refreshes, 5);
  assert.notEqual(stats.requests[0].requestID, stats.requests[2].requestID);
  assert.equal(stats.requests[2].options.model, undefined);
  assert.equal(stats.requests[2].options.configurationVersion, "one");
  assert.equal(stats.requests[4].options.configurationVersion, "two");
});

test("playback adopts updated controls published by its own refresh and remains enabled without a voice selector", async () => {
  const { api, stats, config } = await playbackSetup({ clockScale: 1000 });
  const output = { provider: "mimo", model: "mimo-v2.5-tts-voicedesign", style: "Warm, clear voice", voice: undefined };
  api.configureSpeechPlayback({ ...config, refreshOutput: async () => {
    api.configureSpeechPlayback({ ...config, ...output });
    return output;
  } });
  await api.playSpeech("message", "Hello", assert.fail);
  assert.equal(stats.syntheses, 1);
  assert.equal(stats.requests[0].options.voice, undefined);
  assert.equal(stats.requests[0].options.style, output.style);
});

test("a configuration conflict ends playback and a manual retry verifies the new revision before synthesis", async () => {
  const { api, stats, config } = await playbackSetup({ expectedVersion: "new", clockScale: 1000 });
  const errors = [];
  let configurationVersion = "old";
  api.configureSpeechPlayback({ ...config, refreshOutput: async () => ({ provider: config.provider, voice: config.voice, configurationVersion }) });
  await api.playSpeech("message", "Hello", (error) => errors.push(error), { manual: true });
  assert.equal(stats.syntheses, 1);
  assert.equal(stats.reads, 0);
  assert.deepEqual(errors, ["configurationChanged"]);

  configurationVersion = "new";
  await api.playSpeech("message", "Hello", assert.fail, { manual: true });
  assert.equal(stats.syntheses, 2);
  assert.equal(stats.refreshes, 2);
  assert.equal(stats.reads, 1);
  assert.notEqual(stats.requests[0].requestID, stats.requests[1].requestID);
  assert.equal(stats.requests[1].retry, false);
});

test("automatic playback rechecks the effective opt-in before synthesis; manual playback is still available", async () => {
  const { api, stats, config } = await playbackSetup({ clockScale: 1000 });
  let autoReadEnabled = false;
  api.configureSpeechPlayback({ ...config, refreshOutput: async () => ({ provider: config.provider, voice: config.voice, autoReadEnabled }) });
  await api.playSpeech("message", "Hello", assert.fail, { autoRead: true });
  assert.equal(stats.syntheses, 0);
  await api.playSpeech("message", "Hello", assert.fail, { manual: true });
  assert.equal(stats.syntheses, 1);
  autoReadEnabled = true;
  await api.playSpeech("message-two", "New reply", assert.fail, { autoRead: true });
  assert.equal(stats.syntheses, 2);
  assert.equal(stats.refreshes, 3);
});

test("edited or regenerated reply text gets a new synthesis while unchanged spoken text reuses its cache", async () => {
  const { api, stats } = await playbackSetup({ clockScale: 1000 });
  await api.playSpeech("same-message", "原来的回复。", assert.fail);
  await api.playSpeech("same-message", "**原来的回复。** [文档](https://example.test/old)", assert.fail);
  await api.playSpeech("same-message", "**原来的回复。** [文档](https://example.test/new)", assert.fail);
  assert.equal(stats.syntheses, 2);
  await api.playSpeech("same-message", "编辑后的回复。", assert.fail);
  await api.playSpeech("same-message", "重新生成的回复。", assert.fail);
  await api.playSpeech("same-message", "重新生成的回复。", assert.fail);
  assert.equal(stats.syntheses, 4);
  assert.equal(stats.requests.at(-1).text, "重新生成的回复。");
});

test("reconciling edited text stops that message's old audio without reacting to other messages or equivalent markup", async () => {
  const { api, stats } = await playbackSetup({ holdStream: true });
  const pending = api.playSpeech("current-message", "当前回复。", assert.fail);
  try {
    for (let attempt = 0; attempt < 100 && (!stats.starts || !stats.finishStream); attempt++) await new Promise((resolve) => setTimeout(resolve, 2));
    api.reconcileSpeechPlaybackMessage("other-message", "其他内容。", true);
    api.stopSpeechPlaybackForMessage("other-message");
    api.reconcileSpeechPlaybackMessage("current-message", "**当前回复。**");
    assert.equal(stats.closed, 0);
    api.reconcileSpeechPlaybackMessage("current-message", "编辑后的内容。");
    assert.equal(stats.closed, 1); assert.equal(api.getSpeechPlaybackState().status, "idle");
  } finally { stats.finishStream?.(); await pending; }
});

test("entering edit or regeneration stops a pending synthesis without reviving its late response", async () => {
  for (const interrupt of [(api) => api.stopSpeechPlaybackForMessage("message"), (api) => api.reconcileSpeechPlaybackMessage("message", "旧回复。", true)]) {
    const { api, stats } = await playbackSetup({ deferred: true });
    const pending = api.playSpeech("message", "旧回复。", assert.fail);
    await new Promise((resolve) => setTimeout(resolve, 0));
    interrupt(api); stats.resolve(); await pending;
    assert.equal(stats.reads, 0); assert.equal(stats.closed, 1);
  }
});

test("changing synthesis controls cancels an active attempt while equivalent configuration and token refresh keep it active", async () => {
  for (const change of [{ provider: "mimo" }, { voice: "tide" }, { speed: "fast" }, { style: "" }]) {
    const { api, stats, config } = await playbackSetup({ deferred: true });
    const pending = api.playSpeech("message", "Hello", assert.fail);
    await new Promise((resolve) => setTimeout(resolve, 0));
    api.configureSpeechPlayback({ ...config, token: "refreshed" });
    assert.equal(stats.closed, 0);
    api.configureSpeechPlayback({ ...config, ...change });
    stats.resolve(); await pending;
    assert.equal(stats.reads, 0); assert.equal(stats.closed, 1);
  }
});

test("playback hook tracks selected model and controls and resolves fresh capabilities against current preferences", async () => {
  const runtime = hookRuntime(); const configurations = [];
  let settings = {}; let capabilities = { selected_tts_provider: "mimo", tts: [mimoCapability] };
  const refreshes = [];
  const freshCapability = { ...mimoCapability, voices: undefined, model: "mimo-v2.5-tts-voicedesign", configuration_version: "revised" };
  const { useChatSpeechPlayback } = await load("../features/chat/hooks/use-chat-speech-playback.ts", ["useChatSpeechPlayback"], {
    React: runtime.React, getSelectedSpeechTTSCapability, isSpeechAutoReadEnabled, resolveSpeechPreferences,
    useOptionalAuthSession: () => ({ accessToken: "token", user: { publicID: "user" } }), useUserSettings: () => ({ settings, loaded: true }), useSpeechCapabilities: () => capabilities,
    refreshSpeechCapabilities: async (...args) => { refreshes.push(args); return { ...capabilities, tts: [freshCapability] }; },
    useTranslations: () => (value) => value, configureSpeechPlayback: (configuration) => configurations.push(configuration),
    subscribeLiveReplySpeech: () => () => {}, subscribeResponseCompletion: () => () => {}, stopSpeechPlayback() {},
  });
  try {
    const render = () => runtime.render(() => useChatSpeechPlayback("conversation", "draft"));
    render(); assert.equal(configurations.length, 1);
    settings = { "other.setting": "changed" }; capabilities = { ...capabilities, tts: [{ ...mimoCapability }] };
    render(); assert.equal(configurations.length, 1);
    settings = { "chat.speech_preferences": JSON.stringify({ mimo: { speed: "normal", style: "" } }) };
    render(); assert.equal(configurations.length, 2);
    assert.equal(configurations[1].output.provider, "mimo"); assert.equal(configurations[1].output.speed, "normal"); assert.equal(configurations[1].output.style, "");
    const refreshed = await configurations[0].refreshOutput();
    assert.deepEqual(refreshes, [["token", "user"]]);
    assert.equal(refreshed.speed, "normal"); assert.equal(refreshed.voice, undefined);
    assert.equal(refreshed.model, "mimo-v2.5-tts-voicedesign"); assert.equal(refreshed.configurationVersion, "revised");
    capabilities = { ...capabilities, tts: [freshCapability] };
    render(); assert.equal(configurations.length, 3);
    assert.equal(configurations[2].output.configurationVersion, "revised");
  } finally { runtime.cleanup(); }
});

test("TTS failure does not automatically resynthesize and an incomplete stream is not successful", async () => {
  const state = await playbackSetup({ fail: true });
  const errors = [];
  await state.api.playSpeech("message", "Hello", (error) => errors.push(error));
  await state.api.playSpeech("message", "Hello", (error) => errors.push(error));
  assert.equal(state.stats.syntheses, 1); assert.equal(state.stats.reads, 0); assert.equal(errors.length, 2);
  const partial = await playbackSetup({ incomplete: true });
  await partial.api.playSpeech("message", "Hello", (error) => errors.push(error));
  assert.equal(partial.api.getSpeechPlaybackState().status, "error");
});

test("switching conversation during synthesis prevents late audio playback; recording blocks synthesis", async () => {
  const { api, stats, config } = await playbackSetup({ deferred: true });
  const pending = api.playSpeech("message", "Hello", () => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  api.configureSpeechPlayback({ ...config, scope: "other" }); stats.resolve(); await pending;
  assert.equal(stats.reads, 0); assert.equal(stats.closed, 1);
  stats.recording = true; await api.playSpeech("new", "Another text", () => {});
  assert.equal(stats.syntheses, 1);
});

test("disabling TTS stops active playback and prevents a late synthesis response from reviving hidden controls", async () => {
  const { api, stats, config } = await playbackSetup({ deferred: true });
  const pending = api.playSpeech("message", "Hello", () => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  api.configureSpeechPlayback({ ...config, enabled: false }); stats.resolve(); await pending;
  assert.equal(stats.reads, 0); assert.equal(stats.closed, 1); assert.equal(api.getSpeechPlaybackState().status, "idle");
});

test("manual pause and resume reuse the active TTS stream without synthesis or playback duplication", async () => {
  const { api, stats } = await playbackSetup();
  const pending = api.playSpeech("message", "Hello", () => {});
  await new Promise((resolve) => setTimeout(resolve, 5));
  await api.playSpeech("message", "Hello", () => {});
  assert.equal(api.getSpeechPlaybackState().status, "paused");
  await api.playSpeech("message", "Hello", () => {});
  assert.equal(api.getSpeechPlaybackState().status, "playing");
  await pending;
  assert.equal(stats.syntheses, 1); assert.equal(stats.reads, 1);
  assert.equal(stats.refreshes, 1);
});

test("manual retry after transport failure reconciles the same request identity instead of remaining stuck or creating another paid attempt", async () => {
  const { api, stats } = await playbackSetup({ submitDisconnects: [1] }); const errors = [];
  await api.playSpeech("message", "Hello", (reason) => errors.push(reason));
  await api.playSpeech("message", "Hello", (reason) => errors.push(reason), { manual: true });
  assert.equal(stats.syntheses, 2); assert.equal(stats.requests[0].requestID, stats.requests[1].requestID);
  assert.equal(stats.requests[1].retry, false); assert.equal(stats.reads, 1); assert.deepEqual(errors, ["networkError"]);
});

test("a cached uncertain synthesis shows the retry prompt before a manual retry starts a new attempt", async () => {
  const { api, stats, config } = await playbackSetup({ statuses: ["uncertain", "pending"] });
  api.configureSpeechPlayback({ ...config, autoReadEnabled: true });
  const errors = [];
  await api.playSpeech("message", "Hello", (error) => errors.push(error), { manual: true });
  assert.deepEqual(errors, ["generationInterrupted"]);
  assert.equal(stats.requests[0].retry, false);
  assert.equal(stats.reads, 0);
  await api.playSpeech("message", "Hello", (error) => errors.push(error), { autoRead: true });
  assert.equal(stats.syntheses, 1);
  assert.deepEqual(errors, ["generationInterrupted", "generationInterrupted"]);
  await api.playSpeech("message", "Hello", assert.fail, { manual: true });
  assert.equal(stats.syntheses, 2); assert.notEqual(stats.requests[0].requestID, stats.requests[1].requestID);
  assert.equal(stats.requests[1].retry, true); assert.equal(stats.reads, 1);
});

test("a confirmed uncertain audio response stops auto-read and the next manual click starts a new synthesis", async () => {
  const { api, stats, config, readPaths } = await playbackSetup({ audioErrors: [new ApiError("speech outcome requires reconciliation", 409, undefined, "speech.uncertain")] });
  api.configureSpeechPlayback({ ...config, autoReadEnabled: true });
  const errors = [];
  await api.playSpeech("message", "Hello", (error) => errors.push(error), { autoRead: true });
  assert.deepEqual(errors, ["generationInterrupted"]);
  assert.equal(api.getSpeechPlaybackState().status, "error");
  await api.playSpeech("message", "Hello", () => {}, { autoRead: true });
  assert.equal(stats.syntheses, 1);
  assert.equal(stats.reads, 1);

  await api.playSpeech("message", "Hello", assert.fail, { manual: true });
  assert.equal(stats.syntheses, 2);
  assert.notEqual(stats.requests[0].requestID, stats.requests[1].requestID);
  assert.equal(stats.requests[1].retry, true);
  assert.deepEqual(readPaths, ["/api/v1/speech/tts/audio-1/audio", "/api/v1/speech/tts/audio-2/audio"]);
  assert.equal(api.getSpeechPlaybackState().status, "idle");
});

test("a media disconnect or an unrelated conflict keeps the original synthesis for manual playback", async () => {
  for (const [audioError, reason] of [[new ApiNetworkError(), "networkError"], [new ApiError("unexpected conflict", 409, undefined, "speech.conflict"), "failed"]]) {
    const { api, stats, readPaths } = await playbackSetup({ audioErrors: [audioError] });
    const errors = [];
    await api.playSpeech("message", "Hello", (error) => errors.push(error), { manual: true });
    assert.deepEqual(errors, [reason]);
    await api.playSpeech("message", "Hello", assert.fail, { manual: true });
    assert.equal(stats.syntheses, 1);
    assert.deepEqual(readPaths, ["/api/v1/speech/tts/audio-1/audio", "/api/v1/speech/tts/audio-1/audio"]);
  }
});

test("expired metadata and a 410 media response allow a bounded fresh synthesis on manual playback", async () => {
  const expired = await playbackSetup({ statuses: ["expired", "pending"] });
  await expired.api.playSpeech("message", "Hello", () => {});
  await expired.api.playSpeech("message", "Hello", () => {}, { manual: true });
  assert.equal(expired.stats.syntheses, 2); assert.notEqual(expired.stats.requests[0].requestID, expired.stats.requests[1].requestID);
  assert.equal(expired.stats.requests[1].retry, false);
  const gone = await playbackSetup({ expiredReads: 1 });
  await gone.api.playSpeech("message", "Hello", () => {}, { manual: true });
  assert.equal(gone.stats.syntheses, 2); assert.equal(gone.stats.reads, 2);
  assert.notEqual(gone.stats.requests[0].requestID, gone.stats.requests[1].requestID);
  const stillGone = await playbackSetup({ expiredReads: Infinity });
  await stillGone.api.playSpeech("message", "Hello", () => {}, { manual: true });
  assert.equal(stillGone.stats.syntheses, 2); assert.equal(stillGone.stats.reads, 2);
});

test("a complete cached stream expiring after playback remains successful and the next manual click creates a fresh attempt", async () => {
  const { api, stats } = await playbackSetup({ statuses: ["complete", "pending"], settledStatuses: ["expired", "complete"], clockScale: 1000 });
  await api.playSpeech("message", "Hello", assert.fail, { manual: true });
  assert.equal(api.getSpeechPlaybackState().status, "idle");
  await api.playSpeech("message", "Hello", assert.fail, { manual: true });
  assert.equal(stats.syntheses, 2); assert.equal(stats.reads, 2);
  assert.notEqual(stats.requests[0].requestID, stats.requests[1].requestID); assert.equal(stats.requests[1].retry, false);
  const unfinished = await playbackSetup({ statuses: ["pending"], settledStatuses: ["expired"] }); const errors = [];
  await unfinished.api.playSpeech("message", "Hello", (error) => errors.push(error));
  assert.equal(unfinished.api.getSpeechPlaybackState().status, "error"); assert.deepEqual(errors, ["failed"]);
});

test("long mixed-language splitting preserves every character and the per-part weighted budget", async () => {
  const { api } = await playbackSetup(); const text = `${"中文 words! ".repeat(400)}Tail.`;
  const parts = api.splitSpeechText(text);
  assert.equal(parts.join(""), text.replace(/\s+/g, " ").trim());
  for (const part of parts) assert.ok([...part].reduce((sum, character) => sum + (/\p{Script=Han}/u.test(character) ? 2 : 1), 0) <= 1800);
});

test("speech projection reads task states, announces bare links once and drops emoji", () => {
  assert.equal(normalizeSpeechContent("- [x] 写测试\n- [ ] 发布\n1. [X] 复盘"), "1、已完成：写测试 2、未完成：发布 1、已完成：复盘");
  assert.equal(normalizeSpeechContent("下载见 https://a.test/x 和 https://b.test/y，完成。"), "下载见 链接 和 链接 ，完成。");
  assert.equal(normalizeSpeechContent("镜像：https://a.test/x、https://b.test/y https://c.test 。"), "镜像： 链接 。");
  assert.equal(normalizeSpeechContent("[官网](https://a.test) 已上线。"), "官网 已上线。");
  assert.equal(normalizeSpeechContent("太好了🎉👍🏽 家庭👨‍👩‍👧 国旗🇨🇳 完成✅"), "太好了 家庭 国旗 完成");
  assert.equal(normalizeSpeechContent("步骤 1️⃣ 打开，#️⃣ 号键"), "步骤 1 打开，# 号键");
});

test("MiMo segmentation preserves long English, Chinese and mixed text within selected weight and UTF-8 budgets", async () => {
  const { api } = await playbackSetup();
  const encoder = new TextEncoder();
  for (const text of ["abcdefghij".repeat(950), "中文".repeat(2000), "中文 words 𠀀! ".repeat(500)]) {
    const parts = api.splitSpeechText(text, { maxWeightedCharacters: 1200, maxTextBytes: 2000 });
    assert.ok(parts.length > 1);
    assert.equal(parts.join(""), text.replace(/\s+/g, " ").trim());
    for (const part of parts) {
      assert.ok([...part].reduce((sum, character) => sum + (/\p{Script=Han}/u.test(character) ? 2 : 1), 0) <= 1200);
      assert.ok(encoder.encode(part).length <= 2000);
    }
  }
  assert.equal(api.splitSpeechText("   ").length, 0);
  assert.equal(api.splitSpeechText("English", { maxWeightedCharacters: 0, maxTextBytes: Number.NaN }).join(""), "English");
  assert.equal(api.splitSpeechText("abc", { maxWeightedCharacters: 1, maxTextBytes: 1 }).length, 3);
  assert.throws(() => api.splitSpeechText("汉", { maxWeightedCharacters: 1 }), /tooLong/);
  assert.throws(() => api.splitSpeechText("𠀀", { maxTextBytes: 3 }), /tooLong/);
});

test("30,000 Chinese characters and long mixed Markdown split without truncation, overlap or lost normalized prose", async () => {
  const { api } = await playbackSetup();
  const chinese = Array.from({ length: 50 }, (_, index) => String.fromCodePoint(0x4e00 + index).repeat(600)).join("");
  const mixed = `${"正文 English 12.5 cm, 50%.\n```mermaid\ngraph LR; A-->B\n```\n公式 $x^2$。继续说明。\n".repeat(700)}终点。`;
  for (const text of [chinese, mixed]) {
    const normalized = normalizeSpeechContent(text);
    assert.ok([...normalized].length >= 30000);
    const parts = api.splitSpeechText(text, { maxWeightedCharacters: 1200, maxTextBytes: 4096 });
    assert.ok(parts.length >= 50);
    assert.equal(parts.join(""), normalized);
    assert.ok(parts.every((part) => [...part].reduce((sum, character) => sum + (/\p{Script=Han}/u.test(character) ? 2 : 1), 0) <= 1200));
    assert.ok(parts.every((part) => new TextEncoder().encode(part).length <= 4096));
  }
  assert.throws(() => api.splitSpeechText("x".repeat(100001)), /tooLong/);
  assert.throws(() => api.splitSpeechText("𠀀".repeat(65537)), /tooLong/);
});

test("30,000 Chinese characters play in order and replay from the existing synthesis cache", async () => {
  const { api, stats, config } = await playbackSetup({ clockScale: 100000 });
  const text = Array.from({ length: 50 }, (_, index) => String.fromCodePoint(0x4e00 + index).repeat(600)).join("");
  api.configureSpeechPlayback({ ...config, ...resolveSpeechPreferences(mimoCapability, {}), maxWeightedCharacters: 1200, maxTextBytes: 4096 });
  await api.playSpeech("long-message", text, assert.fail, { manual: true });
  const count = stats.syntheses;
  assert.ok(count >= 50 && count <= 52); assert.equal(stats.reads, count);
  assert.equal(stats.requests.map((request) => request.text).join(""), text);
  assert.equal(stats.maxConcurrentSyntheses, 2);
  assert.equal(api.getSpeechPlaybackState().status, "idle");
  await api.playSpeech("long-message", text, assert.fail, { manual: true });
  assert.equal(stats.syntheses, count); assert.equal(stats.reads, count * 2);
  assert.ok(stats.maxBufferSamples <= 4800); assert.ok(stats.maxAhead <= 0.5);
});

test("stopping during audio or metadata settlement keeps synthesis at one segment ahead", async () => {
  for (const waiting of ["audio", "metadata"]) {
    const { api, stats, config } = await playbackSetup({ holdStream: waiting === "audio", deferSettlement: waiting === "metadata", clockScale: 1000 });
    api.configureSpeechPlayback({ ...config, maxWeightedCharacters: 1200 });
    const pending = api.playSpeech("long-message", `${"汉".repeat(600)}${"字".repeat(600)}${"中".repeat(600)}`, assert.fail);
    for (let attempt = 0; attempt < 200 && !(waiting === "audio" ? stats.finishStream : stats.settle); attempt++) await new Promise((resolve) => setTimeout(resolve, 2));
    assert.equal(stats.syntheses, 2);
    api.stopSpeechPlayback();
    if (waiting === "audio") { assert.ok(stats.finishStream); stats.finishStream(); }
    else { assert.ok(stats.settle); stats.settle(); }
    await pending;
    assert.equal(stats.syntheses, 2); assert.equal(stats.reads, 1);
    assert.equal(api.getSpeechPlaybackState().status, "idle");
  }
});

async function waitForPlayback(predicate) {
  for (let attempt = 0; attempt < 300 && !predicate(); attempt++) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.ok(predicate(), "expected playback condition before deadline");
}

test("system interrupted or suspended audio resumes on statechange at its existing cursor without another synthesis", async () => {
  for (const systemState of ["interrupted", "suspended"]) {
    const { api, stats } = await playbackSetup({ sampleCount: 24000, clockScale: 20, holdStream: true });
    const pending = api.playSpeech("message", "Keep this position", assert.fail);
    await waitForPlayback(() => stats.starts > 0);
    const context = stats.contextList[0]; context.setState(systemState);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const cursor = context.currentTime; const samples = stats.samples;
    assert.equal(api.getSpeechPlaybackState().status, "paused");
    assert.equal(stats.intervals.size, 0); assert.equal(stats.activeActivities, 0); assert.equal(stats.timers.size, 0);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(context.currentTime, cursor); assert.equal(stats.samples, samples);
    context.setState("running");
    await waitForPlayback(() => Boolean(stats.finishStream)); stats.finishStream(); await pending;
    assert.equal(stats.samples, 24000); assert.equal(stats.syntheses, 1); assert.equal(stats.resumeCalls, 0);
    assert.equal(api.getSpeechPlaybackState().status, "idle");
  }
});

test("hidden running audio continues without analysis intervals and independent text streams keep progressing after return", async () => {
  const { api, stats, document } = await playbackSetup({ sampleCount: 24000, clockScale: 20, holdStream: true });
  const pending = api.playSpeech("message", "Background playback", assert.fail);
  await waitForPlayback(() => stats.starts > 0);
  document.hidden = true; document.dispatchEvent(new Event("visibilitychange"));
  const previousSamples = stats.samples;
  assert.equal(stats.intervals.size, 0); assert.equal(stats.activeActivities, 0);
  assert.equal(stats.contextList[0].state, "running");
  let textParts = 0;
  const textStream = new ReadableStream({ async pull(controller) { await new Promise((resolve) => setTimeout(resolve, 2)); if (textParts === 20) controller.close(); else controller.enqueue(`part-${textParts++}`); } });
  const readingText = (async () => { const reader = textStream.getReader(); while (!(await reader.read()).done) {} reader.releaseLock(); })();
  await waitForPlayback(() => stats.samples > previousSamples);
  assert.equal(stats.analysisSamples, 0); assert.equal(api.getSpeechPlaybackState().status, "playing");
  document.hidden = false; document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(stats.intervals.size, 1); assert.equal(stats.activeActivities, 1);
  await readingText; assert.equal(textParts, 20);
  await waitForPlayback(() => Boolean(stats.finishStream)); stats.finishStream(); await pending;
  assert.equal(stats.syntheses, 1); assert.equal(stats.samples, 24000);
});

test("foreground system resume is bounded and attempted once per return; user pause never resumes on visibility or pageshow", async () => {
  const { api, stats, document, window } = await playbackSetup({ holdStream: true, operationDeadlineMS: 15 });
  const pending = api.playSpeech("message", "Foreground resume", assert.fail);
  await waitForPlayback(() => Boolean(stats.finishStream) && stats.starts > 0);
  const context = stats.contextList[0];
  document.hidden = true; document.dispatchEvent(new Event("visibilitychange")); context.setState("interrupted"); context.resumeMode = "pending";
  document.hidden = false; document.dispatchEvent(new Event("visibilitychange"));
  await waitForPlayback(() => stats.resumeCalls === 1 && stats.timers.size === 0);
  window.dispatchEvent(new Event("pageshow")); document.dispatchEvent(new Event("resume"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(stats.resumeCalls, 1); assert.equal(api.getSpeechPlaybackState().status, "paused");
  context.resumeMode = undefined; await api.playSpeech("message", "Foreground resume", assert.fail);
  assert.equal(api.getSpeechPlaybackState().status, "playing"); assert.equal(stats.resumeCalls, 2);
  await api.playSpeech("message", "Foreground resume", assert.fail);
  assert.equal(api.getSpeechPlaybackState().status, "paused"); assert.equal(stats.intervals.size, 0);
  document.hidden = true; document.dispatchEvent(new Event("visibilitychange"));
  document.hidden = false; document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("pageshow")); document.dispatchEvent(new Event("resume"));
  assert.equal(stats.resumeCalls, 2); assert.equal(api.getSpeechPlaybackState().status, "paused");
  context.resolveResume?.(); await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(api.getSpeechPlaybackState().status, "paused"); assert.equal(context.state, "suspended");
  api.stopSpeechPlayback(); stats.finishStream(); await pending;
});

test("pagehide immediately releases audio and page listeners and pageshow never restarts it", async () => {
  const { api, stats, document, window } = await playbackSetup({ holdStream: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    stats.finishStream = null;
    const pending = api.playSpeech(`message-${attempt}`, `Page lifetime ${attempt}`, assert.fail);
    await waitForPlayback(() => Boolean(stats.finishStream));
    assert.equal(window.listenerCount, 2); assert.equal(document.listenerCount, 2);
    window.dispatchEvent(new Event("pagehide"));
    assert.equal(stats.intervals.size, 0); assert.equal(stats.timers.size, 0); assert.equal(stats.activeActivities, 0);
    assert.equal(window.listenerCount, 0); assert.equal(document.listenerCount, 0);
    assert.equal(stats.contextList.at(-1).listenerCount, 0); assert.equal(stats.contextList.at(-1).state, "closed");
    assert.equal(stats.audioSignals.at(-1).aborted, true);
    const requests = stats.syntheses; window.dispatchEvent(new Event("pageshow")); document.dispatchEvent(new Event("resume"));
    assert.equal(stats.syntheses, requests); assert.equal(api.getSpeechPlaybackState().status, "idle");
    stats.finishStream(); await pending;
  }
  assert.equal(stats.cancelled, 3); assert.equal(stats.analyzersDisposed, 3); assert.equal(stats.closed, 3);
  assert.ok(stats.stoppedSources > 0);
});

test("aborted pending JSON synthesis reconciles the same request ID and late JSON or context promises cannot alter newer playback", async () => {
  const { api, stats, window } = await playbackSetup({ deferred: true, holdStream: true });
  const first = api.playSpeech("message", "Same content", assert.fail, { manual: true });
  await waitForPlayback(() => stats.syntheses === 1);
  const resolveOldJSON = stats.resolve; const oldRequest = stats.requests[0];
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(oldRequest.signal.aborted, true); assert.equal(stats.intervals.size, 0); assert.equal(window.listenerCount, 0);
  const second = api.playSpeech("message", "Same content", assert.fail, { manual: true });
  await waitForPlayback(() => stats.syntheses === 2);
  assert.equal(stats.requests[1].requestID, oldRequest.requestID); assert.equal(stats.requests[1].retry, false);
  resolveOldJSON(); stats.resolve(); await first;
  await waitForPlayback(() => Boolean(stats.finishStream));
  assert.equal(stats.reads, 1); assert.equal(api.getSpeechPlaybackState().status, "playing");
  const oldContext = stats.contextList.at(-1); oldContext.suspendMode = "pending";
  const paused = api.playSpeech("message", "Same content", assert.fail);
  api.stopSpeechPlayback(); stats.finishStream(); await second;
  const third = api.playSpeech("new-message", "Replacement", assert.fail);
  await waitForPlayback(() => stats.syntheses === 3);
  oldContext.resolveSuspend(); await paused;
  assert.equal(api.getSpeechPlaybackState().messageID, "new-message"); assert.equal(api.getSpeechPlaybackState().status, "loading");
  api.stopSpeechPlayback(); stats.resolve(); await third;
});

test("pagehide aborts a stalled status read and a late media response cancels its body before ownership", async () => {
  const settlement = await playbackSetup({ deferSettlement: true, clockScale: 1000 });
  const pending = settlement.api.playSpeech("message", "Status request", assert.fail);
  await waitForPlayback(() => Boolean(settlement.stats.settle));
  settlement.window.dispatchEvent(new Event("pagehide"));
  assert.equal(settlement.stats.statusSignals[0].aborted, true);
  assert.equal(settlement.stats.intervals.size, 0); assert.equal(settlement.stats.timers.size, 0); assert.equal(settlement.window.listenerCount, 0);
  await pending; settlement.stats.settle();
  const late = await playbackSetup({ deferredAudio: true });
  const latePending = late.api.playSpeech("message", "Late response", assert.fail);
  await waitForPlayback(() => Boolean(late.stats.resolveAudio));
  late.api.stopSpeechPlayback(); await latePending; late.stats.resolveAudio();
  await waitForPlayback(() => late.stats.cancelled === 1);
  assert.equal(late.stats.samples, 0); assert.equal(late.stats.closed, 1);
});

test("synthesis and status APIs pass cancellation signals without issuing backend cancellation", async () => {
  const requests = []; const controller = new AbortController();
  const { synthesizeSpeech, getSpeechSynthesis } = await load("../shared/api/speech.ts", ["synthesizeSpeech", "getSpeechSynthesis"], { authedRequest: async (...args) => { requests.push(args); return {}; } });
  await synthesizeSpeech("token", "Text", { provider: "mimo", voice: "冰糖" }, "stable-request", false, controller.signal);
  await getSpeechSynthesis("token", "accepted-job", controller.signal);
  assert.equal(requests[0][1].signal, controller.signal); assert.equal(requests[1][1].signal, controller.signal);
  assert.deepEqual(requests.map(([path]) => path), ["/api/v1/speech/tts", "/api/v1/speech/tts/accepted-job"]);
});

test("a 401 on a TTS segment uses the shared refreshed token and preserves the request identity", async () => {
  const { createAuthClient } = await load("../../../packages/core/src/auth/refresh.ts", ["createAuthClient"]);
  const requests = [];
  let token = "expired";
  let refreshes = 0;
  const authClient = createAuthClient({
    store: { readAccessToken: () => token, readRevision: () => 0, write: ({ accessToken }) => { token = accessToken; }, clear() {} },
    refreshSession: async () => { refreshes++; return { accessToken: "fresh", sessionID: "session" }; },
    classifyError: (error) => error.status === 401 ? "unauthorized" : "other",
  });
  const { synthesizeSpeech } = await load("../shared/api/speech.ts", ["synthesizeSpeech"], {
    authedRequest: (_path, { accessToken, body }, allowRefresh) => authClient.withAuthRetry({
      accessToken, allowRefresh,
      execute: async (token) => {
        requests.push({ accessToken: token, body });
        if (token === "expired") throw Object.assign(new Error("unauthorized"), { status: 401 });
        return { id: "same-operation" };
      },
    }),
  });
  assert.equal((await synthesizeSpeech("expired", "Next sentence", { provider: "mimo", voice: "冰糖" }, "one-segment")).id, "same-operation");
  assert.equal(refreshes, 1);
  assert.deepEqual(requests.map(({ accessToken, body }) => [accessToken, body.request_id, body.retry]), [["expired", "one-segment", false], ["fresh", "one-segment", false]]);
});

test("a late native suspend honors a newer Continue click before or after the operation deadline", async () => {
  for (const afterDeadline of [false, true]) {
    const { api, stats } = await playbackSetup({ holdStream: true, operationDeadlineMS: 15 });
    const pending = api.playSpeech("message", "Latest playback intent", assert.fail);
    await waitForPlayback(() => Boolean(stats.finishStream));
    const context = stats.contextList[0]; context.suspendMode = "pending";
    const pausing = api.playSpeech("message", "Latest playback intent", assert.fail);
    assert.equal(api.getSpeechPlaybackState().status, "paused");
    if (afterDeadline) await pausing;
    const continuing = api.playSpeech("message", "Latest playback intent", assert.fail);
    context.resolveSuspend();
    await Promise.all([pausing, continuing]);
    await waitForPlayback(() => context.state === "running" && api.getSpeechPlaybackState().status === "playing");
    assert.equal(stats.resumeCalls, 1); assert.equal(stats.syntheses, 1); assert.equal(stats.reads, 1);
    api.stopSpeechPlayback(); stats.finishStream(); await pending;
    assert.equal(stats.intervals.size, 0); assert.equal(stats.timers.size, 0);
  }
});
