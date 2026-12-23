export {
  createChatHook,
  type ChatUIFactoryConfig,
  type PartProps,
  type ToolProps,
  type InterruptProps,
  type LayoutProps,
  type MessageProps,
} from "@tanstack/ai-react/ui";

import { lazy } from "react";

export const AgentDevtools = import.meta.env.DEV
  ? lazy(async () => ({ default: (await import("@tanstack/react-ai-devtools")).AiDevtoolsPanel }))
  : null;
