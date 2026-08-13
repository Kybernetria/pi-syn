import {
  AuthStorage, createAgentSession, DefaultResourceLoader, getAgentDir,
  ModelRegistry, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import type { RequestMetric, RequestPurpose } from '../state.ts';
import { modelIdentity } from '../checkpoint.ts';

type SessionState = { session: any; buffer: string; unsubscribe?: () => void; compactions: number; retries: number; maxOutputTokens: number; modelIdentity: string };
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
export type RequestOptions = {
  purpose: RequestPurpose; sessionKey: string; maxOutputTokens: number; characterBio?: string;
  characterId?: number; topicId?: number; iteration?: number; phase?: string; turn?: number;
  oneShot?: boolean; malformedOutput?: boolean; timeoutMs?: number; signal?: AbortSignal;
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
  private actualModelIdentity?: string;
  private options: { model?: any; thinkingLevel?: any; signal?: AbortSignal; onMetric: (metric: RequestMetric) => void; onContext?: (key: string, percent: number) => void };
  constructor(options: { model?: any; thinkingLevel?: any; signal?: AbortSignal; onMetric: (metric: RequestMetric) => void; onContext?: (key: string, percent: number) => void }) { this.options = options; }

  async request(prompt: string, options: RequestOptions): Promise<string> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error(`Invalid model request timeout: ${String(timeoutMs)}`);
    const signal = options.signal ?? this.options.signal;
    if (signal?.aborted) throw new Error(`Model request cancelled before session creation (${options.purpose})`);
    const key = options.oneShot ? `${options.sessionKey}:oneshot:${crypto.randomUUID()}` : options.sessionKey;
    const state = await this.getSession(key, options.characterBio, options.maxOutputTokens);
    state.buffer = '';
    const before = state.session.getSessionStats();
    const beforeAssistant = assistantMessages(state.session).length;
    const beforeRetries = state.retries;
    const started = performance.now();
    let timedOut = false;
    let cancelled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let removeAbortListener: (() => void) | undefined;
    try {
      const promptPromise = state.session.prompt(prompt, { expandPromptTemplates: false });
      // The SDK has no AbortSignal prompt option. Abort the session on timeout and
      // discard it so a late provider response cannot contaminate a later request.
      promptPromise.catch(() => undefined);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Model request timed out after ${timeoutMs}ms (${options.purpose})`));
        }, timeoutMs);
      });
      const cancelPromise = signal ? new Promise<never>((_, reject) => {
        const onAbort = () => { cancelled = true; reject(new Error(`Model request cancelled (${options.purpose})`)); };
        if (signal.aborted) onAbort();
        else { signal.addEventListener('abort', onAbort, { once: true }); removeAbortListener = () => signal.removeEventListener('abort', onAbort); }
      }) : undefined;
      await Promise.race([promptPromise, timeoutPromise, ...(cancelPromise ? [cancelPromise] : [])]);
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
    } catch (error) {
      if (timedOut || cancelled) {
        // Abort is best effort, but never allow cleanup to hide the timeout/cancellation.
        await Promise.race([Promise.resolve(state.session.abort?.()), new Promise(resolve => setTimeout(resolve, 1000))]).catch(() => undefined);
        await this.disposeKey(key);
      }
      throw error;
    } finally {
      removeAbortListener?.();
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (options.oneShot) await this.disposeKey(key);
    }
  }

  /** Create a real session and return the identity selected by the SDK. */
  async resolveModelIdentity(characterBio?: string) {
    const state = await this.getSession('__syntegration:model-identity', characterBio, 1);
    this.registerModelIdentity(state.modelIdentity);
    return state.modelIdentity;
  }

  effectiveModelIdentity() { return this.actualModelIdentity ?? 'unknown'; }

  private registerModelIdentity(selectedIdentity: string) {
    if (this.actualModelIdentity && this.actualModelIdentity !== selectedIdentity) {
      throw new Error(`Model identity changed during syntegration (${this.actualModelIdentity} -> ${selectedIdentity}); refusing to continue.`);
    }
    this.actualModelIdentity ??= selectedIdentity;
  }

  async disposePrefix(prefix: string) { for (const key of [...this.sessions.keys()]) if (key.startsWith(prefix)) await this.disposeKey(key); }
  async dispose() { for (const key of [...this.sessions.keys()]) await this.disposeKey(key); }
  private async disposeKey(key: string) {
    const pending = this.sessions.get(key);
    if (!pending) return;
    this.sessions.delete(key);
    const state = await pending.catch(() => undefined);
    if (!state) return;
    state.unsubscribe?.(); state.session.dispose();
  }
  private async getSession(key: string, bio: string | undefined, cap: number) {
    let pending = this.sessions.get(key);
    if (!pending) {
      pending = this.createSession(key, bio, cap);
      this.sessions.set(key, pending);
    }
    let state: SessionState;
    try { state = await pending; }
    catch (error) {
      if (this.sessions.get(key) === pending) this.sessions.delete(key);
      throw error;
    }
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
    const result = await createAgentSession({ cwd: process.cwd(), agentDir: getAgentDir(), model,
      thinkingLevel: this.options.thinkingLevel, authStorage: this.authStorage, modelRegistry: this.modelRegistry, resourceLoader: loader,
      sessionManager: SessionManager.inMemory(process.cwd()), settingsManager, noTools: 'all' });
    const session = result.session;
    if (!session?.model) {
      session?.dispose?.();
      throw new Error('No Pi model is selected/available. Select a model with /model or authenticate with /login.');
    }
    const selectedIdentity = modelIdentity(session.model);
    if (selectedIdentity === 'unknown') {
      session.dispose?.();
      throw new Error(`Unable to verify the actual model identity for session ${key}.`);
    }
    try {
      this.registerModelIdentity(selectedIdentity);
    } catch (error) {
      session.dispose?.();
      throw error;
    }
    if (result.modelFallbackMessage) console.warn(`[syntegration:${key}] ${result.modelFallbackMessage}`);
    const state: SessionState = { session, buffer: '', compactions: 0, retries: 0, maxOutputTokens: cap, modelIdentity: selectedIdentity };
    try {
      state.unsubscribe = session.subscribe((event: any) => {
        if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') state.buffer += event.assistantMessageEvent.delta;
        if (event.type === 'compaction_start') state.compactions++;
        if (event.type === 'auto_retry_start') state.retries++;
      });
    } catch (error) {
      session.dispose?.();
      throw error;
    }
    return state;
  }
}
