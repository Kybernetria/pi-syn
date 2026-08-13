import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decodeOptimizer } from '../hill.js';
import { optimizer } from '../optimizer.js';
import { PiRequester } from './ai/requester.ts';
import { atomicWrite, loadCheckpoint, migrateCheckpoint, migratedCheckpointPath, modelIdentity, resolveConfiguration, stableHash, validateCheckpointGeometry, validateResume } from './checkpoint.ts';
import { runConversation } from './conversation/runner.ts';
import { SeededRng } from './conversation/scheduler.ts';
import { combinePrompt, dedupePrompt, generateSiPrompt, jostleBootstrapPrompt, jostleDeltaPrompt, replenishPrompt, scoreSiPrompt, signSiPrompt } from './prompts/preparation.ts';
import { renderMarkdown } from './reporting/markdown.ts';
import { metricReport } from './reporting/metrics.ts';
import { CHECKPOINT_SCHEMA_VERSION, DEFAULT_CONFIG, type RequestPurpose, type RunState, type SyntegrationConfig } from './state.ts';

export type ProgressEvent = { type: 'status' | 'message' | 'artifact'; text: string };
export type SyntegrationOptions = {
  triggerQuestion: string; bios: string[]; outputDir?: string; model?: any; thinkingLevel?: any; resumePath?: string; signal?: AbortSignal;
  config?: Partial<SyntegrationConfig>; allowChangedInputs?: boolean; onProgress?: (event: ProgressEvent) => void | Promise<void>;
};

type Ask = (prompt: string, purpose: RequestPurpose, cap: number, options?: Record<string, any>) => Promise<string>;
export async function runSyntegration(options: SyntegrationOptions) {
  const outputDir = options.outputDir ?? join(process.cwd(), 'out'); mkdirSync(outputDir, { recursive: true });
  const emit = async (type: ProgressEvent['type'], text: string) => { await options.onProgress?.({ type, text }); };
  const raw = options.resumePath ? loadCheckpoint(options.resumePath) : undefined;
  const config = resolveConfiguration(raw?.configuration, options.config);
  const seedState = new SeededRng(config.seed).state();
  const runId = raw?.runId ?? new Date().toISOString().replace(/[:.]/g, '-');
  let state: RunState = raw ? migrateCheckpoint(raw, options.resumePath) : {
    schemaVersion: CHECKPOINT_SCHEMA_VERSION, runId, triggerQuestion: options.triggerQuestion.trim(), phase: 'starting', biosHash: stableHash(options.bios),
    modelIdentity: modelIdentity(options.model), configuration: config, configurationHash: stableHash(config), rngState: seedState, convos: [], topicMemories: {}, participantTopicMemories: {}, requestMetrics: [], counters: { retries: 0, malformedOutputs: 0, rollovers: 0 },
  };
  state.configuration = config;
  state.configurationHash ??= stableHash(config);
  if (config.cacheRetention) process.env.PI_CACHE_RETENTION = config.cacheRetention;
  const migrated = Boolean(raw && raw.schemaVersion !== CHECKPOINT_SCHEMA_VERSION);
  const baseResume = options.resumePath ? (migrated ? migratedCheckpointPath(options.resumePath) : options.resumePath) : undefined;
  const checkpointPath = baseResume ?? join(outputDir, `syntegration-${runId}.partial.json`);
  const checkpointMdPath = checkpointPath.replace(/\.partial\.json$/, '.partial.md');
  const finalJsonPath = checkpointPath.replace(/\.partial\.json$/, '.json');
  const finalMdPath = checkpointPath.replace(/\.partial\.json$/, '.md');
  const save = async (phase: string) => {
    state.phase = phase; state.updatedAt = new Date().toISOString();
    atomicWrite(checkpointPath, JSON.stringify(state, null, 2)); atomicWrite(checkpointMdPath, renderMarkdown(state));
    const totals = metricReport(state.requestMetrics).totals;
    const maxContext = Math.max(0, ...state.requestMetrics.map(m => m.contextPercent ?? 0));
    await emit('status', `${phase} | requests ${totals.requests} | cost $${totals.cost.toFixed(4)} | context max ${maxContext.toFixed(1)}% | cache hit ${(totals.cacheHitRatio * 100).toFixed(1)}% | checkpoint ${state.updatedAt}`);
    await emit('artifact', `Checkpoint: ${checkpointPath}`);
  };
  const requester = new PiRequester({ model: options.model, thinkingLevel: options.thinkingLevel, signal: options.signal, onMetric: metric => { state.requestMetrics.push(metric); state.counters.retries += metric.retryCount ?? 0; } });
  try {
    // The identity is read from a created session, not from the requested model
    // descriptor. This also establishes the provenance used for resume checks.
    const actualModelIdentity = await requester.resolveModelIdentity(options.bios[0]);
    if (raw) {
      validateResume(state, { bios: options.bios, triggerQuestion: options.triggerQuestion || undefined, model: options.model, effectiveModelIdentity: actualModelIdentity, configuration: config, allowChangedInputs: options.allowChangedInputs });
    } else {
      state.modelIdentity = actualModelIdentity;
    }
  } catch (error) {
    await requester.dispose();
    throw error;
  }
  await requester.disposePrefix('__syntegration:model-identity');
  if (!raw || options.allowChangedInputs || !state.biosHash) state.biosHash = stableHash(options.bios);
  if (!raw || options.allowChangedInputs || !state.configurationHash) state.configurationHash = stableHash(config);
  const ask: Ask = async (prompt, purpose, cap, extra = {}) => {
    await emit('status', `AI request: ${purpose}`);
    const characterId = extra.characterId;
    return requester.request(prompt, { purpose, sessionKey: extra.sessionKey ?? `${purpose}:${state.runId}`, maxOutputTokens: cap, oneShot: extra.oneShot ?? true, ...extra,
      characterBio: extra.characterBio ?? (typeof characterId === 'number' ? options.bios[characterId] : undefined) });
  };
  try {
    await prepare(state, options.bios, ask, requester, emit, save);
    // Validate both fresh optimizer output and resumed state immediately before
    // geometry starts driving conversation execution.
    validateCheckpointGeometry(state);
    await emit('status', `Schedule created. Running ${config.iterations * 12} bounded conversations...`);
    if (state.activeConversation) {
      const a = state.activeConversation;
      await runConversation(a.sessionIndex, a.polarity, a.iteration, { state, requester, bios: options.bios, save, emit });
    }
    const complete = new Set(state.convos.map(c => `${c.iteration}:${c.index}`));
    for (let iteration = 0; iteration < config.iterations; iteration++) for (let sessionIndex = 0; sessionIndex < 6; sessionIndex++) for (let polarity = 0; polarity < 2; polarity++) {
      const topic = state.schedule![sessionIndex][polarity]; if (complete.has(`${iteration}:${topic}`)) continue;
      await emit('status', `Iteration ${iteration + 1}/${config.iterations}, room ${sessionIndex + 1}${polarity ? 'B' : 'A'}, topic ${topic + 1}`);
      await runConversation(sessionIndex, polarity, iteration, { state, requester, bios: options.bios, save, emit });
      complete.add(`${iteration}:${topic}`);
    }
    state.phase = 'complete'; state.updatedAt = new Date().toISOString(); atomicWrite(finalJsonPath, JSON.stringify(state, null, 2)); atomicWrite(finalMdPath, renderMarkdown(state));
    await emit('artifact', `Wrote ${finalJsonPath}`); await emit('artifact', `Wrote ${finalMdPath}`);
    return { jsonPath: finalJsonPath, mdPath: finalMdPath, checkpointPath, checkpointMdPath, result: state };
  } finally { await requester.dispose(); }
}

async function prepare(state: RunState, bios: string[], ask: Ask, requester: PiRequester, emit: any, save: any) {
  if (!state.sis) {
    state.sis = await mapLimit(bios, state.configuration.concurrency, async (bio, i) => {
      await emit('status', `Character #${i} generating SIs...`);
      let out = await ask(generateSiPrompt(bio, state.triggerQuestion), 'generate-si', 500, { sessionKey: `prep:${state.runId}:generate:${i}`, characterId: i }); let lines = statementLines(out).slice(0, 3);
      if (lines.length < 3) { state.counters.malformedOutputs++; out = await ask(`${generateSiPrompt(bio, state.triggerQuestion)}\nPrevious output contained a question or did not contain exactly 3 declarative statements. Return exactly 3 declarative lines.`, 'generate-si', 500, { sessionKey: `prep:${state.runId}:generate-retry:${i}`, characterId: i }); lines = statementLines(out).slice(0, 3); }
      return lines;
    });
    if (state.sis.flat().length < 12) throw new Error('Fewer than 12 parseable statements were generated.'); state.flatSis = state.sis.flat(); await save('generated-sis');
  }
  if (!state.sisForSign) {
    const consolidated = await consolidateStatements(state.flatSis ?? state.sis.flat(), state, ask);
    state.sisForSign = consolidated.map(x => x.text); state.siProvenance = consolidated; state.fixedSimilars = consolidated.filter(x => x.sourceIndexes.length > 1).map(x => x.text);
    await save('deduped-sis');
  }
  if (!state.signsByCharacter) {
    const bootstrapped = await runProblemJostle(state, bios, ask, save, emit);
    state.signsByCharacter = await mapLimit(bios, state.configuration.concurrency, async (bio, i) => {
      const key = `jostle:${state.runId}:character-${i}`;
      const seen = new Set(state.jostleSeenByCharacter?.[i] ?? []);
      const unseen = state.jostleContributions!.filter(c => c.speakerId !== i && !seen.has(c.id));
      const bootstrap = bootstrapped.has(i) ? '' : `${jostleBootstrapPrompt(bio, state.triggerQuestion, state.sisForSign!)}\n\nProblem-jostle transcript:\n${formatJostle(state.jostleContributions!)}\n\n`;
      const delta = bootstrapped.has(i) && unseen.length ? `${jostleDeltaPrompt(unseen)}\n\n` : '';
      const raw = await ask(`${bootstrap}${delta}${signSiPrompt('', state.triggerQuestion, state.sisForSign!)}`, 'sign-si', 500, { sessionKey: key, characterId: i, oneShot: false });
      return parseNumbers(raw).map(x => x - 1).filter(x => x >= 0 && x < state.sisForSign!.length).slice(0, 15);
    });
    await requester.disposePrefix(`jostle:${state.runId}:`); await save('signed-sis');
  }
  if (!state.top12) { const tally: Record<number, number> = {}; for (const signs of state.signsByCharacter) for (const x of signs) tally[x] = (tally[x] ?? 0) + 1;
    const sorted = Object.entries(tally).map(([key, n]) => ({ key: Number(key), tally: n })).sort((a, b) => b.tally - a.tally || a.key - b.key); const used = new Set(sorted.map(x => x.key));
    for (let i = 0; sorted.length < 12 && i < state.sisForSign.length; i++) if (!used.has(i)) sorted.push({ key: i, tally: 0 }); if (sorted.length < 12) throw new Error('Need at least 12 statements.'); state.top12 = sorted.slice(0, 12); await save('selected-top12'); }
  if (!state.schedule) {
    state.scoresByCharacter = await mapLimit(bios, state.configuration.concurrency, async (bio, i) => { const raw = await ask(scoreSiPrompt(bio, state.top12!.map(x => state.sisForSign![x.key])), 'score-si', 100, { sessionKey: `prep:${state.runId}:score:${i}`, characterId: i }); let scores = parseNumbers(raw).slice(0, 12).map(x => Math.max(1, Math.min(10, x))); if (scores.length !== 12) { state.counters.malformedOutputs++; scores = Array.from({ length: 12 }, (_, j) => scores[j] ?? 5); } return scores; });
    state.optimizerRows = await optimizer(state.scoresByCharacter, { seed: state.configuration.seed, iterations: state.configuration.optimizerIterations, restarts: state.configuration.optimizerRestarts }); const decoded = decodeOptimizer(state.optimizerRows); state.schedule = decoded.schedule; state.topicParticipants = decoded.topicParticipants; await save('scheduled');
  }
}
type ConsolidatedStatement = { text: string; sourceIndexes: number[] };
async function consolidateStatements(rawStatements: string[], state: RunState, ask: Ask): Promise<ConsolidatedStatement[]> {
  const byText = new Map<string, ConsolidatedStatement>();
  rawStatements.forEach((text, sourceIndex) => { if (!isDeclarativeStatement(text)) return; const key = normalizeStatement(text); const existing = byText.get(key); if (existing) existing.sourceIndexes.push(sourceIndex); else byText.set(key, { text: text.trim(), sourceIndexes: [sourceIndex] }); });
  let candidates = [...byText.values()]; state.similars = [];
  for (let round = 0; round < 8; round++) {
    const raw = await ask(dedupePrompt(candidates.map(x => x.text)), 'dedupe', 500, { sessionKey: `oneshot:${state.runId}:dedupe:${round}` });
    const groups = sanitizeGroups(raw.split('\n').map(parseNumbers).map(xs => xs.map(x => x - 1)), candidates.length);
    if (!groups.length) {
      if (candidates.length >= 12) return candidates;
      const needed = Math.max(3, 12 - candidates.length);
      const replenished = statementLines(await ask(replenishPrompt(state.triggerQuestion, candidates.map(x => x.text), needed), 'replenish-si', 500, { sessionKey: `oneshot:${state.runId}:replenish:${round}` }));
      for (const text of replenished) if (!candidates.some(x => normalizeStatement(x.text) === normalizeStatement(text))) candidates.push({ text, sourceIndexes: [] });
      continue;
    }
    state.similars.push(...groups.map(group => group.flatMap(index => candidates[index].sourceIndexes)));
    const grouped = new Set(groups.flat()); const combined: ConsolidatedStatement[] = [];
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
      const group = groups[groupIndex], originals = group.map(index => candidates[index]);
      let output = await ask(combinePrompt(originals.map(x => x.text)), 'combine-si', 500, { sessionKey: `oneshot:${state.runId}:combine:${round}:${groupIndex}` });
      let statement = statementLines(output)[0];
      if (!statement) { state.counters.malformedOutputs++; output = await ask(`${combinePrompt(originals.map(x => x.text))}\nThe previous result was a question or malformed. Return one declarative statement and no other text.`, 'combine-si', 500, { sessionKey: `oneshot:${state.runId}:combine-repair:${round}:${groupIndex}` }); statement = statementLines(output)[0]; }
      if (!statement) throw new Error('Consolidation repeatedly returned a question or malformed SI.');
      combined.push({ text: statement, sourceIndexes: [...new Set(originals.flatMap(x => x.sourceIndexes))] });
    }
    candidates = [...combined, ...candidates.filter((_x, index) => !grouped.has(index))];
  }
  throw new Error(`SI consolidation did not converge to at least 12 distinct declarative statements (currently ${candidates.length}).`);
}

async function runProblemJostle(state: RunState, bios: string[], ask: Ask, save: (phase: string) => Promise<void>, emit: any) {
  state.jostleContributions ??= []; state.jostleSeenByCharacter ??= {};
  const bootstrapped = new Set<number>();
  while (state.jostleContributions.length < state.configuration.jostleTurns) {
    const turn = state.jostleContributions.length, speakerId = turn % bios.length, key = `jostle:${state.runId}:character-${speakerId}`;
    const seen = new Set(state.jostleSeenByCharacter[speakerId] ?? []);
    const firstInProcess = !bootstrapped.has(speakerId);
    const unseen = firstInProcess ? [] : state.jostleContributions.filter(c => !seen.has(c.id));
    const recovery = firstInProcess && state.jostleContributions.length ? `\n\nProblem-jostle transcript reconstructed from the checkpoint:\n${formatJostle(state.jostleContributions)}` : '';
    const prompt = `${firstInProcess ? jostleBootstrapPrompt(bios[speakerId], state.triggerQuestion, state.sisForSign!) + recovery + '\n\n' : ''}${jostleDeltaPrompt(unseen)}`;
    bootstrapped.add(speakerId);
    let response = (await ask(prompt, 'jostle-turn', 500, { sessionKey: key, characterId: speakerId, phase: 'problem-jostle', turn, oneShot: false })).trim();
    if (!response) { state.counters.malformedOutputs++; response = (await ask('Your previous contribution was empty. Discuss why you would or would not sign specific SI numbers in at most 3 sentences.', 'jostle-turn', 500, { sessionKey: key, characterId: speakerId, phase: 'problem-jostle', turn, oneShot: false })).trim(); }
    if (!response) throw new Error(`Character #${speakerId} returned an empty problem-jostle contribution twice.`);
    state.jostleSeenByCharacter[speakerId] = state.jostleContributions.filter(c => c.speakerId !== speakerId).map(c => c.id);
    const contribution = { id: `J-C${String(turn + 1).padStart(3, '0')}`, turn, speakerId, text: response };
    state.jostleContributions.push(contribution);
    state.jostleSeenByCharacter[speakerId] = state.jostleContributions.map(c => c.id); await emit('message', `[${contribution.id}] #${speakerId}: ${response}`); await save(`problem-jostle-turn-${turn + 1}`);
  }
  await save('problem-jostle-complete'); return bootstrapped;
}
function formatJostle(contributions: NonNullable<RunState['jostleContributions']>) { return contributions.map(c => `[${c.id}] #${c.speakerId}: ${c.text}`).join('\n'); }
function normalizeStatement(text: string) { return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
export function isDeclarativeStatement(text: string) { const clean = text.trim(); return clean.length > 0 && !clean.endsWith('?') && !/^(can|could|should|would|will|do|does|did|is|are|am|was|were|have|has|may|might|must)\b/i.test(clean) && !/^(who|what|when|where|why|how)\s+(is|are|can|could|should|would|will|do|does|did|have|has)\b/i.test(clean); }

async function mapLimit<T, R>(items: T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length); let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(items.length, Math.floor(concurrency) || 1)) }, async () => { while (true) { const index = next++; if (index >= items.length) return; out[index] = await fn(items[index], index); } });
  await Promise.all(workers); return out;
}
function parseNumbers(text: string) { return [...text.matchAll(/\d+/g)].map(x => Number(x[0])); }
function statementLines(text: string) { return text.split('\n').map(x => x.trim().replace(/^[-*•]\s+|^\d+[.)]\s+/, '')).filter(x => x && !x.startsWith('```') && isDeclarativeStatement(x)); }
function sanitizeGroups(groups: number[][], count: number) { const used = new Set<number>(), out: number[][] = []; for (const raw of groups) { const group = [...new Set(raw)].filter(x => x >= 0 && x < count); if (group.length < 2 || group.length > 5 || group.some(x => used.has(x))) continue; out.push(group); group.forEach(x => used.add(x)); } return used.size > count * .35 ? [] : out; }
