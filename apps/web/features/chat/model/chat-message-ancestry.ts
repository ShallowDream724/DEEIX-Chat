import { mapServerMessage } from "@/features/chat/model/chat-thread";
import { isReplyWithHistoryModel } from "@/features/chat/model/message-submit";
import type { ChatAreaMessage } from "@/features/chat/types/messages";
import { listMessagesPage } from "@/shared/api/conversation";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";

type MatchAncestor = (message: ChatAreaMessage, childIsContinuation: boolean) => boolean;
type AncestorResult = ChatAreaMessage | undefined | Promise<ChatAreaMessage | undefined>;

export function createChatMessageAncestry(
  messages: readonly ChatAreaMessage[],
  conversationID: string | null,
  isCurrentScope: () => boolean,
) {
  const byID = new Map(messages.map((message) => [message.publicID, message]));
  const requests = new Map<string, Promise<ChatAreaMessage | undefined>>();
  const loadedMessages: ChatAreaMessage[] = [];
  let token: ReturnType<typeof resolveAccessToken> | undefined;

  function loadParent(publicID: string, serverID: number, targetID: string) {
    let request = requests.get(publicID);
    if (!request) {
      request = (async () => {
        const accessToken = await (token ??= resolveAccessToken());
        if (!accessToken || !isCurrentScope()) return;
        // The parent ID is part of the child DTO. An exclusive cursor just
        // after it retrieves the exact ancestor even across a large branch gap.
        const { results } = await listMessagesPage(accessToken, targetID, { beforeID: serverID + 1, pageSize: 1, trace: "summary" });
        const row = results[0];
        if (!isCurrentScope() || row?.id !== serverID || row.publicID !== publicID) return;
        const message = mapServerMessage(row);
        byID.set(publicID, message);
        loadedMessages.push(message);
        return message;
      })().catch(() => undefined);
      requests.set(publicID, request);
    }
    return request;
  }

  function find(start: ChatAreaMessage | undefined, match: MatchAncestor, childIsContinuation = false, firstChild?: ChatAreaMessage): AncestorResult {
    const visited = new Set<string>();
    function walk(current: ChatAreaMessage | undefined, child: ChatAreaMessage | undefined, continuing: boolean): AncestorResult {
      while (isCurrentScope()) {
        if (!current) {
          const publicID = child?.parentPublicID;
          const serverID = child?.parentServerMessageID;
          if (!publicID || !serverID || !conversationID || visited.has(publicID)) return;
          return loadParent(publicID, serverID, conversationID).then((parent) => parent && walk(parent, child, continuing));
        }
        if (visited.has(current.publicID)) return;
        visited.add(current.publicID);
        if (match(current, continuing)) return current;
        continuing = current.role === "user" && current.branchReason === "continue";
        child = current;
        current = byID.get(current.parentPublicID ?? "");
      }
    }
    return walk(start, firstChild, childIsContinuation);
  }

  function findParent(message: ChatAreaMessage, match: MatchAncestor = () => true) {
    return find(byID.get(message.parentPublicID ?? ""), match, message.branchReason === "continue", message);
  }

  function historyModel(parentPublicID: string | null, continuing: boolean, sourcePublicID?: string | null) {
    const source = byID.get(sourcePublicID ?? "");
    const reply = source && source.parentPublicID === parentPublicID
      ? findParent(source, isReplyWithHistoryModel)
      : find(byID.get(parentPublicID ?? ""), isReplyWithHistoryModel, continuing);
    return reply instanceof Promise ? reply.then((message) => message?.platformModelName?.trim()) : reply?.platformModelName?.trim();
  }

  return { find, findParent, historyModel, loadedMessages };
}
