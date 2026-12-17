export type Scene = 'friend' | 'group';

export type ConversationOutcome = 'replied' | 'rejected' | 'skipped' | 'shadow';
export type WarningKind = 'generation' | 'rejected' | 'tool' | 'auto';
export type AutoVerdict = 'reply' | 'silent' | 'mute' | 'error';
export type AutoOutcome = 'pending' | 'selected' | 'superseded' | 'budget' | 'busy' | 'muted' | 'direct' | 'ignored';
export type AutoReason = 'implicit_address' | 'continuation' | 'interjection' | 'sensitive' | 'mute' | 'none' | 'error';
export type AutoIntent = 'chatter' | 'share_setback' | 'share_success' | 'discussion' | 'question';

export type TabId = 'conversations' | 'warnings' | 'auto' | 'memories';

export interface ToolActivityRecord {
  name: string;
  callCount: number;
  durationMs: number;
}

export interface ConversationRecord {
  id: number;
  createdAt: number;
  selfId: number;
  scene: Scene;
  peerId: number;
  senderId: number;
  senderName: string;
  messageSeq: number;
  input: string;
  output: string;
  outcome: ConversationOutcome;
  autoReason?: AutoReason | (string & {});
  autoIntent?: AutoIntent | (string & {});
  durationMs: number;
  toolCallCount: number;
  toolDurationMs: number;
  toolActivity: ToolActivityRecord[];
}

export interface WarningRecord {
  id: number;
  createdAt: number;
  kind: WarningKind;
  message: string;
  detail?: string;
  selfId?: number;
  scene?: Scene;
  peerId?: number;
  senderId?: number;
  senderName?: string;
  messageSeq?: number;
}

export interface MemoryRecord {
  id: number;
  self_id: number;
  scene: Scene;
  peer_id: number;
  content: string;
  created_at: number;
  updated_at: number;
}

export interface AutoThresholds {
  addressed: number;
  continuation: number;
  topicFit: number;
  privateExchange: number;
  sensitive: number;
  wantsBotQuiet: number;
}

export type InterjectRule = number | { probability: number; topicFit?: number };

export interface AutoDecisionRecord {
  id: number;
  createdAt: number;
  selfId?: number;
  groupId: number;
  senderId: number;
  senderName: string;
  messageSeq: number;
  input: string;
  verdict: AutoVerdict;
  reason: AutoReason | (string & {});
  outcome: AutoOutcome;
  answers?: Record<string, number | string>;
  model?: string;
  inputTokens?: number;
  latencyMs: number;
  error?: string;
}

export interface ActivityResponse {
  version?: string;
  chatModel?: string;
  conversations: ConversationRecord[];
  warnings: WarningRecord[];
  peerNames?: Record<string, string>;
}

export interface AutoData {
  enabled: boolean;
  shadow: boolean;
  groups?: number[];
  thresholds?: AutoThresholds;
  interject?: Partial<Record<AutoIntent, InterjectRule>>;
  decisions: AutoDecisionRecord[];
}

export interface MemoriesResponse {
  enabled: boolean;
  memories: MemoryRecord[];
}

export interface DashboardData {
  version?: string;
  chatModel?: string;
  conversations: ConversationRecord[];
  warnings: WarningRecord[];
  memories: MemoryRecord[];
  memoryEnabled: boolean;
  auto: AutoData;
  peerNames: Record<string, string>;
}

export interface MessageRef {
  peerId: number;
  messageSeq: number;
}
