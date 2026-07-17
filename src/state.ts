export const CHECKPOINT_SCHEMA_VERSION = 2;

export type RequestPurpose =
  | 'generate-si' | 'replenish-si' | 'jostle-turn' | 'sign-si' | 'score-si' | 'dedupe' | 'combine-si'
  | 'participant-turn' | 'critic-turn' | 'conversation-summary' | 'memory-update'
  | 'validation-repair' | 'room-rollover';

export type RequestMetric = {
  requestId: string;
  timestamp: string;
  purpose: RequestPurpose;
  sessionKey: string;
  provider?: string;
  model?: string;
  characterId?: number;
  topicId?: number;
  iteration?: number;
  phase?: string;
  turn?: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  contextTokens?: number;
  contextWindow?: number;
  contextPercent?: number;
  compactionCount: number;
  retryCount?: number;
  malformedOutput?: boolean;
};

export type MemoryPoint = { id: string; text: string; speakerIds: number[]; sourceContributionIds: string[] };
export type ClaimMemory = MemoryPoint & { status: 'open' | 'supported' | 'challenged' | 'revised' };
export type IterationDelta = { iteration: number; summary: string; contributionIds: string[] };
export type TopicMemory = {
  topicId: number;
  si: string;
  throughIteration: number;
  summary: string;
  agreements: MemoryPoint[];
  disagreements: MemoryPoint[];
  minorityPositions: MemoryPoint[];
  openQuestions: MemoryPoint[];
  proposals: MemoryPoint[];
  claims: ClaimMemory[];
  iterationDeltas: IterationDelta[];
};
export type ParticipantTopicMemory = {
  characterId: number;
  topicId: number;
  roleHistory: Array<'participant' | 'critic'>;
  position: string;
  importantClaims: string[];
  challengedClaims: string[];
  changesOfMind: string[];
  unresolvedConcerns: string[];
  lastUpdatedIteration: number;
};
export type Contribution = {
  id: string;
  topicId: number;
  iteration: number;
  phase: 'segment1' | 'critique' | 'segment2';
  turn: number;
  speakerId: number;
  role: 'participant' | 'critic';
  text: string;
  desire?: number;
  respondsTo: string[];
  conversationalFunction?: string;
};
export type SpeakerSchedulerState = {
  participants: number[];
  counts: Record<number, number>;
  lastSpokenTurn: Record<number, number>;
  desires: Record<number, number>;
  lastSpeaker?: number;
};
export type ActiveConversationState = {
  topicId: number;
  iteration: number;
  sessionIndex: number;
  polarity: number;
  phase: 'segment1' | 'critique' | 'segment2' | 'summarizing';
  nextTurn: number;
  contributions: Contribution[];
  speakerState: SpeakerSchedulerState;
  seenContributionIdsByCharacter: Record<number, string[]>;
  bootstrappedRolesByCharacter?: Record<string, boolean>;
  rolloverSummaries?: Record<string, string>;
  rngState: string;
};
export type JostleContribution = { id: string; turn: number; speakerId: number; text: string };

export type SyntegrationConfig = {
  iterations: number;
  jostleTurns: number;
  segment1Turns: number;
  critiqueTurns: number;
  segment2Turns: number;
  contextSoftLimitPercent: number;
  contextRolloverPercent: number;
  contextEmergencyPercent: number;
  memoryTokenBudget: number;
  crossTopicMemoryBudget: number;
  schedulerMode: 'legacy-desire' | 'balanced';
  checkpointEveryTurns: number;
  concurrency: number;
  optimizerIterations: number;
  optimizerRestarts: number;
  cacheRetention?: 'short' | 'long';
  seed: string;
};
export const DEFAULT_CONFIG: SyntegrationConfig = {
  iterations: 3, jostleTurns: 60, segment1Turns: 25, critiqueTurns: 5, segment2Turns: 15,
  contextSoftLimitPercent: 50, contextRolloverPercent: 65, contextEmergencyPercent: 80,
  memoryTokenBudget: 2500, crossTopicMemoryBudget: 250,
  schedulerMode: 'balanced', checkpointEveryTurns: 1, concurrency: 1, optimizerIterations: 12000, optimizerRestarts: 4, seed: 'syntegration',
};

export type RunState = {
  schemaVersion: number;
  runId: string;
  triggerQuestion: string;
  phase: string;
  updatedAt?: string;
  biosHash: string;
  modelIdentity: string;
  configuration: SyntegrationConfig;
  configurationHash?: string;
  rngState: string;
  sis?: string[][];
  flatSis?: string[];
  similars?: number[][];
  fixedSimilars?: string[];
  sisForSign?: string[];
  siProvenance?: Array<{ text: string; sourceIndexes: number[] }>;
  jostleContributions?: JostleContribution[];
  jostleSeenByCharacter?: Record<number, string[]>;
  signsByCharacter?: number[][];
  top12?: Array<{ key: number; tally: number }>;
  scoresByCharacter?: number[][];
  optimizerRows?: any;
  schedule?: number[][];
  topicParticipants?: Array<{ participants: number[]; critics: number[] }>;
  convos: any[];
  topicMemories: Record<number, TopicMemory>;
  participantTopicMemories: Record<string, ParticipantTopicMemory>;
  activeConversation?: ActiveConversationState;
  requestMetrics: RequestMetric[];
  counters: { retries: number; malformedOutputs: number; rollovers: number };
};

export function participantMemoryKey(characterId: number, topicId: number) { return `${characterId}:${topicId}`; }
export function emptyTopicMemory(topicId: number, si: string): TopicMemory {
  return { topicId, si, throughIteration: -1, summary: '', agreements: [], disagreements: [], minorityPositions: [], openQuestions: [], proposals: [], claims: [], iterationDeltas: [] };
}
