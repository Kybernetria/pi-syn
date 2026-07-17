import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { CHECKPOINT_SCHEMA_VERSION, DEFAULT_CONFIG, emptyTopicMemory, type RunState, type SyntegrationConfig } from './state.ts';

export function stableHash(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
export function modelIdentity(model: any) { return model ? `${model.provider ?? 'unknown'}/${model.id ?? model.name ?? 'unknown'}` : 'pi-default'; }

export function atomicWrite(path: string, content: string) {
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  const fd = openSync(temp, 'w');
  try { writeFileSync(fd, content, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
}

export function loadCheckpoint(path: string): any { return JSON.parse(readFileSync(path, 'utf8')); }

export function migrateCheckpoint(raw: any, path?: string): RunState {
  if (raw.schemaVersion === CHECKPOINT_SCHEMA_VERSION) return raw as RunState;
  if (path && existsSync(path)) copyFileSync(path, path.replace(/\.json$/, `.v1-backup.json`));
  const topicMemories: RunState['topicMemories'] = {};
  for (const convo of raw.convos ?? []) {
    const memory = topicMemories[convo.index] ?? emptyTopicMemory(convo.index, convo.si);
    memory.summary = convo.summary ?? [convo.seg1, convo.critique, convo.seg2].filter(Boolean).join('\n').slice(0, 2800);
    memory.throughIteration = Math.max(memory.throughIteration, convo.iteration ?? 0);
    memory.iterationDeltas.push({ iteration: convo.iteration ?? 0, summary: memory.summary, contributionIds: [] });
    topicMemories[convo.index] = memory;
  }
  return {
    ...raw, schemaVersion: CHECKPOINT_SCHEMA_VERSION, biosHash: raw.biosHash ?? '', modelIdentity: raw.modelIdentity ?? 'unknown',
    configuration: { ...DEFAULT_CONFIG, ...(raw.configuration ?? {}) }, configurationHash: raw.configurationHash, rngState: raw.rngState ?? '0', convos: raw.convos ?? [],
    topicMemories, participantTopicMemories: raw.participantTopicMemories ?? {}, requestMetrics: raw.requestMetrics ?? [],
    counters: raw.counters ?? { retries: 0, malformedOutputs: 0, rollovers: 0 },
  };
}

export function validateResume(state: RunState, input: { bios: string[]; triggerQuestion?: string; model: any; configuration: SyntegrationConfig; allowChangedInputs?: boolean }) {
  const errors: string[] = [];
  const hash = stableHash(input.bios);
  if (state.biosHash && state.biosHash !== hash) errors.push('character bios changed');
  if (input.triggerQuestion && state.triggerQuestion !== input.triggerQuestion) errors.push('opening question changed');
  const identity = modelIdentity(input.model);
  if (state.modelIdentity !== 'unknown' && state.modelIdentity !== 'pi-default' && identity !== 'pi-default' && state.modelIdentity !== identity) errors.push(`model changed (${state.modelIdentity} -> ${identity})`);
  if (state.configurationHash && state.configurationHash !== stableHash(input.configuration)) errors.push('configuration changed');
  if (state.schedule && (state.schedule.length !== 6 || state.schedule.some(row => !Array.isArray(row) || row.length !== 2))) errors.push('schedule is inconsistent');
  if (state.topicParticipants && state.topicParticipants.length !== 12) errors.push('participant assignments are inconsistent');
  if (state.schemaVersion !== CHECKPOINT_SCHEMA_VERSION) errors.push(`unsupported schema version ${state.schemaVersion}`);
  if (errors.length && !input.allowChangedInputs) throw new Error(`Cannot resume: ${errors.join(', ')}. Use allowChangedInputs only after reviewing the checkpoint.`);
}
