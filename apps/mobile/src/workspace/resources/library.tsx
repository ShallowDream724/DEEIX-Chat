import type { PromptPresetResponse, SkillDataResponse, SkillResponse, SkillSummaryResponse, WritePromptPresetRequest, WriteSkillRequest } from "@deeix/api-contract";
import { useCallback, useState } from "react";
import { Alert } from "react-native";
import type { MobileSession } from "../../session/types";
import {
  CollectionState, ResourceButton, ResourceContent, ResourceInput, ResourcePanel, ResourceRow, ResourceSwitch, ResourceText,
  ResourceToolbar, resourceQuery, resourceRequest, useCollection, useResourceAction, type Page,
} from "./resource-ui";

type Kind = "skills" | "prompt-presets";
type Entry = PromptPresetResponse | SkillResponse | SkillSummaryResponse;
type Form = { id?: number; name: string; description: string; content: string; enabled: boolean; readonly?: boolean };
const empty: Form = { name: "", description: "", content: "", enabled: true };
const pageSize = 35;
const nameOf = (item: Entry) => item.trigger || item.title;
const contentOf = (item: Entry) => "content" in item ? item.content : "markdown" in item ? item.markdown : "";

export function NativeLibrary({ session }: { session: MobileSession }) {
  const [kind, setKind] = useState<Kind>("skills");
  const [builtin, setBuiltin] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<Form>();
  const action = useResourceAction();
  const base = "/" + kind;
  const ownPath = base + "/mine";
  const noun = kind === "skills" ? "技能" : "提示词";
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<Entry>>(
    session, (builtin ? base : ownPath) + resourceQuery({ page, page_size: pageSize, q: search }), signal,
  ), [session, base, ownPath, builtin, search]);
  const collection = useCollection<Entry>(load);
  const rows = builtin ? collection.rows.filter((entry) => entry.scope === "builtin") : collection.rows;
  const trigger = form?.name.trim().replace(/^\/+/, "").trim() ?? "";

  async function open(item: Entry) {
    if (action.busy) return;
    const show = (entry: Entry) => setForm({ id: entry.id, name: nameOf(entry), description: entry.description, content: contentOf(entry),
      enabled: entry.enabled, readonly: entry.scope !== "user" });
    action.clearError();
    if (kind === "skills" && !("markdown" in item)) {
      await action.run(async (signal) => {
        const { skill } = await resourceRequest<SkillDataResponse>(session, `${base}/${item.id}`, signal);
        if (!signal.aborted) show(skill);
      });
    } else show(item);
  }

  async function save() {
    if (!form || form.readonly || !trigger || !form.content.trim()) return;
    const common = { title: trigger, trigger, description: form.description.trim(), enabled: form.enabled, sortOrder: 0 };
    const payload: WritePromptPresetRequest | WriteSkillRequest = kind === "skills"
      ? { ...common, markdown: form.content.trim() } : { ...common, content: form.content.trim() };
    const success = await action.run((signal) => resourceRequest(session, form.id ? `${ownPath}/${form.id}` : ownPath,
      signal, form.id ? "PATCH" : "POST", payload));
    if (success) { setForm(undefined); if (builtin) setBuiltin(false); else collection.reload(); }
  }

  async function toggle(item: Entry, enabled: boolean) {
    if (item.scope !== "user") return;
    const success = await action.run((signal) => resourceRequest(session, `${ownPath}/${item.id}`, signal, "PATCH", { enabled }));
    if (success) collection.reload();
  }

  function deleteEntry(item: Form) {
    if (!item.id || item.readonly) return;
    Alert.alert(`删除${noun}`, `删除“${item.name}”？`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => void action.run((signal) =>
        resourceRequest(session, `${ownPath}/${item.id}`, signal, "DELETE"),
      ).then((success) => { if (success) { setForm(undefined); collection.reload(); } }) },
    ]);
  }

  return <ResourceContent>
    <ResourceToolbar>
      <ResourceButton label="技能" primary={kind === "skills"} disabled={action.busy} onPress={() => { action.clearError(); setKind("skills"); }} />
      <ResourceButton label="提示词" primary={kind === "prompt-presets"} disabled={action.busy} onPress={() => { action.clearError(); setKind("prompt-presets"); }} />
      <ResourceButton label={`新建${noun}`} disabled={action.busy} onPress={() => { action.clearError(); setForm(empty); }} />
    </ResourceToolbar>
    <ResourceInput placeholder={`搜索${noun}`} value={query} onChangeText={setQuery}
      onSubmitEditing={() => setSearch(query.trim())} returnKeyType="search" />
    <ResourceToolbar>
      <ResourceButton label="搜索" onPress={() => setSearch(query.trim())} />
      <ResourceButton label="我的" primary={!builtin} disabled={action.busy} onPress={() => setBuiltin(false)} />
      <ResourceButton label="内置" primary={builtin} disabled={action.busy} onPress={() => setBuiltin(true)} />
    </ResourceToolbar>
    {!form && action.error && <ResourceText error>{action.error}</ResourceText>}
    {rows.map((item) => <ResourceRow key={`${item.scope}-${item.id}`} title={nameOf(item)} detail={item.description || contentOf(item)}
      onPress={action.busy ? undefined : () => void open(item)}>
      {item.scope === "user" && <ResourceButton label={item.enabled ? "已启用" : "已停用"} disabled={action.busy}
        onPress={() => void toggle(item, !item.enabled)} />}
    </ResourceRow>)}
    <CollectionState busy={collection.busy} error={collection.error} empty={!rows.length && !collection.hasMore}
      emptyLabel={`暂无${noun}`} retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
    {form && <ResourcePanel title={form.readonly ? form.name : form.id ? `编辑${noun}` : `新建${noun}`}
      onClose={() => { if (!action.busy) setForm(undefined); }}>
      {form.readonly ? <>
        {form.description && <ResourceText muted>{form.description}</ResourceText>}
        <ResourceText>{form.content}</ResourceText>
      </> : <>
        <ResourceInput label="命令名称" value={form.name} autoCapitalize="none" autoCorrect={false} maxLength={64}
          onChangeText={(name) => setForm({ ...form, name })} />
        <ResourceInput label="简介" value={form.description} maxLength={256}
          onChangeText={(description) => setForm({ ...form, description })} />
        <ResourceInput label={kind === "skills" ? "技能 Markdown" : "提示词内容"} value={form.content} maxLength={10000} multiline
          onChangeText={(content) => setForm({ ...form, content })} />
        <ResourceSwitch label="在编辑器中启用" value={form.enabled} disabled={action.busy} onChange={(enabled) => setForm({ ...form, enabled })} />
        {action.error && <ResourceText error>{action.error}</ResourceText>}
        <ResourceToolbar>
          <ResourceButton label="保存" primary disabled={action.busy || !trigger || !form.content.trim()} onPress={() => void save()} />
          {form.id && <ResourceButton label="删除" danger disabled={action.busy} onPress={() => deleteEntry(form)} />}
        </ResourceToolbar>
      </>}
    </ResourcePanel>}
  </ResourceContent>;
}
