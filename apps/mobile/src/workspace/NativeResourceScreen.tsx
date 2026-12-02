import type { ConversationProjectResponse } from "@deeix/api-contract";
import type { MobileSession } from "../session/types";
import { NativeConversationHistory } from "./resources/conversation-history";
import { NativeFiles } from "./resources/files";
import { NativeKnowledgeBases } from "./resources/knowledge-bases";
import { NativeLibrary } from "./resources/library";
import { NativeProjects } from "./resources/projects";
import type { NativeResourceRoute } from "./workspaceRoutes";

export function NativeResourceScreen({ route, session, onBack, onConversation, onNewConversation }: {
  route: NativeResourceRoute; session: MobileSession; onBack: () => void;
  onConversation: (id: string, project?: ConversationProjectResponse) => void;
  onNewConversation: (project: ConversationProjectResponse) => void;
}) {
  switch (route.area) {
    case "recent":
      return <NativeConversationHistory key={String(route.starred)} session={session} starredOnly={route.starred}
        onConversation={onConversation} />;
    case "files":
      return <NativeFiles key={route.fileID ?? "files"} session={session} initialFileID={route.fileID} />;
    case "knowledge-bases":
      return <NativeKnowledgeBases session={session} />;
    case "library":
      return <NativeLibrary session={session} />;
    case "projects":
      return <NativeProjects key={route.projectID ?? (route.create ? "create" : "projects")} session={session} initialProjectID={route.projectID} initialCreate={route.create}
        onBack={onBack} onConversation={onConversation} onNewConversation={onNewConversation} />;
  }
}
