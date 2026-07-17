import {
  AuthStorage, createAgentSession, DefaultResourceLoader, getAgentDir,
  ModelRegistry, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import type { RequestMetric, RequestPurpose } from '../state.ts';

type SessionState = { session: any; buffer: string; unsubscribe?: () => void; compactions: number; retries: number; maxOutputTokens: number };
export type RequestOptions = {
  purpose: RequestPurpose; sessionKey: string; maxOutputTokens: number; characterBio?: string;
  characterId?: number; topicId?: number; iteration?: number; phase?: string; turn?: number;
  oneShot?: boolean; malformedOutput?: boolean;
};

function text(value: any): string {
  if (!value) return ''; if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(text).join('\n');
  return text(value.text ?? value.content ?? value.message ?? value.parts);
}
function assistantMessages(session: any) { return (session.messages ?? session.agent?.state?.messages ?? []).filter((m: any) => (m.message ?? m).role === 'assistant'); }
function delta(a: any, b: any) { return Math.max(0, (b ?? 0) - (a ?? 0)); }

export class PiRequester {
  private authStorage = AuthStorage.create();
  private modelRegistry = ModelRegistry.create(this.authStorage);
  private sessions = new Map<string, Promise<SessionState>>();
  private options: { model?: any; thinkingLevel?: any; onMetric: (metric: RequestMetric) => void; onContext?: (key: string, percent: number) => void };
  constructor(options: { model?: any; thinkingLevel?: any; onMetric: (metric: RequestMetric) => void; onContext?: (key: string, percent: number) => void }) { this.options = options; }

  async request(prompt: string, options: RequestOptions): Promise<string> {
    const key = options.oneShot ? `${options.sessionKey}:oneshot:${crypto.randomUUID()}` : options.sessionKey;
    const state = await this.getSession(key, options.characterBio, options.maxOutputTokens);
    state.buffer = '';
    const before = state.session.getSessionStats();
    const beforeAssistant = assistantMessages(state.session).length;
    const beforeRetries = state.retries;
    const started = performance.now();
    try {
      await state.session.prompt(prompt, { expandPromptTemplates: false });
      const messages = assistantMessages(state.session).slice(beforeAssistant);
      const output = state.buffer.trim() || [...messages].reverse().map((m: any) => text(m.message ?? m)).find(Boolean)?.trim() || '';
      const after = state.session.getSessionStats();
      const usage = messages.reduce((sum: any, wrapped: any) => {
        const u = (wrapped.message ?? wrapped).usage;
        if (u) for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) sum[k] += u[k] ?? 0;
        sum.cost += u?.cost?.total ?? 0; return sum;
      }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
      const contextTokens = after.contextUsage?.tokens;
      const contextWindow = state.session.model?.contextWindow;
      const contextPercent = contextTokens && contextWindow ? contextTokens / contextWindow * 100 : undefined;
      this.options.onMetric({ requestId: crypto.randomUUID(), timestamp: new Date().toISOString(), purpose: options.purpose,
        sessionKey: options.sessionKey, provider: state.session.model?.provider, model: state.session.model?.id,
        characterId: options.characterId, topicId: options.topicId, iteration: options.iteration,
        phase: options.phase, turn: options.turn, latencyMs: performance.now() - started,
        inputTokens: usage.input || delta(before.tokens.input, after.tokens.input), outputTokens: usage.output || delta(before.tokens.output, after.tokens.output),
        cacheRead: usage.cacheRead || delta(before.tokens.cacheRead, after.tokens.cacheRead), cacheWrite: usage.cacheWrite || delta(before.tokens.cacheWrite, after.tokens.cacheWrite),
        cost: usage.cost || delta(before.cost, after.cost), contextTokens, contextWindow, contextPercent,
        compactionCount: state.compactions, retryCount: state.retries - beforeRetries, malformedOutput: options.malformedOutput });
      if (contextPercent !== undefined) this.options.onContext?.(options.sessionKey, contextPercent);
      return output;
    } finally {
      if (options.oneShot) await this.disposeKey(key);
    }
  }

  async disposePrefix(prefix: string) { for (const key of [...this.sessions.keys()]) if (key.startsWith(prefix)) await this.disposeKey(key); }
  async dispose() { for (const key of [...this.sessions.keys()]) await this.disposeKey(key); }
  private async disposeKey(key: string) { const pending = this.sessions.get(key); if (!pending) return; this.sessions.delete(key); const state = await pending; state.unsubscribe?.(); state.session.dispose(); }
  private async getSession(key: string, bio: string | undefined, cap: number) {
    if (!this.sessions.has(key)) this.sessions.set(key, this.createSession(key, bio, cap));
    const state = await this.sessions.get(key)!;
    if (state.maxOutputTokens !== cap) throw new Error(`Session ${key} output cap changed from ${state.maxOutputTokens} to ${cap}`);
    return state;
  }
  private async createSession(key: string, bio: string | undefined, cap: number): Promise<SessionState> {
    const settingsManager = SettingsManager.inMemory({ compaction: { enabled: true }, retry: { enabled: true, maxRetries: 5 } });
    const loader = new DefaultResourceLoader({ cwd: process.cwd(), agentDir: getAgentDir(), settingsManager,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true,
      systemPromptOverride: () => ['You are taking part in a synthetic Stafford Beer syntegration.', 'Follow requested formats exactly. Do not use tools.', bio].filter(Boolean).join('\n\n') });
    await loader.reload();
    // Pi reads maxTokens from the model on every provider request. Clone it so each purpose has a real cap.
    const selectedModel = this.options.model ?? (await this.modelRegistry.getAvailable())[0];
    const model = selectedModel ? { ...selectedModel, maxTokens: Math.min(cap, selectedModel.maxTokens ?? cap) } : undefined;
    const { session, modelFallbackMessage } = await createAgentSession({ cwd: process.cwd(), agentDir: getAgentDir(), model,
      thinkingLevel: this.options.thinkingLevel, authStorage: this.authStorage, modelRegistry: this.modelRegistry, resourceLoader: loader,
      sessionManager: SessionManager.inMemory(process.cwd()), settingsManager, noTools: 'all' });
    if (!session.model) throw new Error('No Pi model is selected/available. Select a model with /model or authenticate with /login.');
    if (modelFallbackMessage) console.warn(`[syntegration:${key}] ${modelFallbackMessage}`);
    const state: SessionState = { session, buffer: '', compactions: 0, retries: 0, maxOutputTokens: cap };
    state.unsubscribe = session.subscribe((event: any) => {
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') state.buffer += event.assistantMessageEvent.delta;
      if (event.type === 'compaction_start') state.compactions++;
      if (event.type === 'auto_retry_start') state.retries++;
    });
    return state;
  }
}
