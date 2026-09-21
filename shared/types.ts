export type Kind = "agent" | "skill" | "tool" | "mcp" | "memory" | "provider";
export type Resource<T = any> = {
  id: string;
  workspaceId: string;
  kind: Kind;
  name: string;
  data: T;
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
};
export type AgentConfig = {
  description: string;
  prompt: string;
  color: string;
  providerId: string;
  model: string;
  skillIds: string[];
  toolIds: string[];
  mcpIds: string[];
  memoryEnabled: boolean;
  memoryWrite: boolean;
  maxTurns: number;
  maxTokens: number;
  timeoutSeconds: number;
  approvalTimeoutSeconds: number;
  autoApprove: string[];
  subAgentIds: string[];
  reasoningLevel:
    | "off"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max";
  temperature: number;
  status: "draft" | "ready";
};
export type SkillConfig = {
  description: string;
  body: string;
  frontmatter: Record<string, any>;
  files: { path: string; size: number; type: string }[];
  version: string;
  digest: string;
};
export type Session = {
  id: string;
  agentId: string;
  name: string;
  archived: number;
  createdAt: number;
  updatedAt: number;
  activeRun: string | null;
};
export type ChatMessage = {
  id: string;
  role: string;
  content: string;
  data: any;
  runId: string;
  createdAt: number;
};
export type Run = {
  id: string;
  sessionId: string;
  status: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  turns: number;
  toolCalls: number;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
};
export type Workspace = {
  id: string;
  name: string;
  role: "owner" | "editor" | "viewer";
};
export type Bootstrap = {
  user: { id: string; name: string; email: string };
  workspaces: Workspace[];
  workspace: Workspace;
  resources: Resource[];
  sessions: Session[];
  runs: Run[];
  settings: {
    sandboxUrl: string;
    hasSandboxKey: boolean;
    allowPrivateIntegrations: boolean;
  };
};
export const defaultAgent: AgentConfig = {
  description: "",
  prompt:
    "你是一名专业、可靠的营销分析助手。\n\n先理解用户的目标，再选择合适的技能和工具。\n所有结论都要有数据或明确的依据，区分事实、推测和建议。\n缺少信息时直接说明，不编造数据。涉及外部写入时先解释影响并遵循工具审批。",
  color: "blue",
  providerId: "demo",
  model: "",
  skillIds: [],
  toolIds: [],
  mcpIds: [],
  memoryEnabled: true,
  memoryWrite: false,
  maxTurns: 12,
  maxTokens: 4096,
  timeoutSeconds: 180,
  approvalTimeoutSeconds: 300,
  autoApprove: [],
  subAgentIds: [],
  reasoningLevel: "off" as const,
  temperature: 0.3,
  status: "draft",
};
export type OpenRouterModel = {
  id: string;
  name: string;
  contextWindow: number;
};
