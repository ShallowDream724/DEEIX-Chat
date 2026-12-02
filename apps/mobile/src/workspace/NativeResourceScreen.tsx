import type { ConversationProjectResponse } from "@deeix/api-contract";
import type { MobileSession } from "../session/types";
import { NativeFiles } from "./resources/files";
import { NativeKnowledgeBases } from "./resources/knowledge-bases";
import { NativeLibrary } from "./resources/library";
import { NativeProjects } from "./resources/projects";
import { WorkspaceLayout } from "./workspace-layout";
import type { NativeResourceRoute } from "./workspaceRoutes";

export function NativeResourceScreen({ route, session, onBack, onConversation, onNewConversation }: {
  route: NativeResourceRoute; session: MobileSession; onBack: () => void;
  onConversation: (id: string, project: ConversationProjectResponse) => void;
  onNewConversation: (project: ConversationProjectResponse) => void;
}) {
  const english = session.user.locale === "en-US";
  switch (route.area) {
    case "files":
      return <WorkspaceLayout title={english ? "Files" : "文件"} english={english} onBack={onBack}>
        <NativeFiles key={route.fileID ?? "files"} session={session} initialFileID={route.fileID} />
      </WorkspaceLayout>;
    case "knowledge-bases":
      return <NativeKnowledgeBases session={session} onBack={onBack} />;
    case "library":
      return <WorkspaceLayout title={english ? "Library" : "指令库"} english={english} onBack={onBack}>
        <NativeLibrary session={session} />
      </WorkspaceLayout>;
    case "projects":
      return <NativeProjects key={route.projectID ?? "projects"} session={session} initialProjectID={route.projectID}
        onBack={onBack} onConversation={onConversation} onNewConversation={onNewConversation} />;
  }
}
