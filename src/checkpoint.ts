import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { validateScheduleAndAssignments } from '../hill.js';
import { CHECKPOINT_SCHEMA_VERSION, DEFAULT_CONFIG, emptyTopicMemory, type RunState, type SyntegrationConfig } from './state.ts';

export function stableHash(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

/** Return the provider/model pair that was actually selected, or an explicit unknown marker. */
export function modelIdentity(model: any) {
  const provider = model?.provider;
  const id = model?.id ?? model?.name;
  return typeof provider === 'string' && provider.length > 0 && typeof id === 'string' && id.length > 0
    ? `${provider}/${id}`
    : 'unknown';
}

export function isKnownModelIdentity(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const separator = value.indexOf('/');
  const provider = value.slice(0, separator);
  const model = value.slice(separator + 1);
  return separator > 0 && separator < value.length - 1 && value !== 'pi-default' && provider !== 'unknown' && model !== 'unknown';
}

const CONFIG_LIMITS = {
  iterations: [1, 100] as const,
  jostleTurns: [0, 600] as const,
  segment1Turns: [1, 100] as const,
  critiqueTurns: [0, 100] as const,
  segment2Turns: [1, 100] as const,
  memoryTokenBudget: [1, 100_000] as const,
  crossTopicMemoryBudget: [1, 100_000] as const,
  checkpointEveryTurns: [1, 100_000] as const,
  concurrency: [1, 30] as const,
  optimizerIterations: [1, 100_000] as const,
  optimizerRestarts: [1, 32] as const,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireBoundedInteger(configuration: Record<string, unknown>, field: keyof typeof CONFIG_LIMITS) {
  const value = configuration[field];
  const [minimum, maximum] = CONFIG_LIMITS[field];
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Invalid ${field}: expected a finite integer from ${minimum} to ${maximum}, got ${String(value)}`);
  }
}

export function validateConfiguration(configuration: unknown): asserts configuration is SyntegrationConfig {
  if (!isRecord(configuration)) throw new Error('Invalid configuration: expected an object');
  for (const field of Object.keys(CONFIG_LIMITS) as Array<keyof typeof CONFIG_LIMITS>) requireBoundedInteger(configuration, field);

  for (const field of ['contextSoftLimitPercent', 'contextRolloverPercent', 'contextEmergencyPercent'] as const) {
    const value = configuration[field];
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw new Error(`Invalid ${field}: expected a finite percentage from 0 to 100, got ${String(value)}`);
    }
  }
  if (!(configuration.contextSoftLimitPercent < configuration.contextRolloverPercent &&
    configuration.contextRolloverPercent < configuration.contextEmergencyPercent)) {
    throw new Error('Invalid context percentages: expected soft < rollover < emergency');
  }
  if (configuration.schedulerMode !== 'legacy-desire' && configuration.schedulerMode !== 'balanced') {
    throw new Error(`Invalid schedulerMode: expected legacy-desire or balanced, got ${String(configuration.schedulerMode)}`);
  }
  if (configuration.cacheRetention !== undefined && configuration.cacheRetention !== 'short' && configuration.cacheRetention !== 'long') {
    throw new Error(`Invalid cacheRetention: expected short or long, got ${String(configuration.cacheRetention)}`);
  }
  if (typeof configuration.seed !== 'string' || configuration.seed.length < 1 || configuration.seed.length > 256) {
    throw new Error('Invalid seed: expected a string from 1 to 256 characters');
  }
}

export function resolveConfiguration(checkpointConfiguration: unknown, overrides: unknown): SyntegrationConfig {
  const checkpoint = checkpointConfiguration === undefined ? { ...DEFAULT_CONFIG } : checkpointConfiguration;
  if (!isRecord(checkpoint)) throw new Error('Invalid checkpoint configuration: expected an object');
  // Validate the checkpoint independently so an invalid value cannot be hidden
  // by a later command-line override.
  validateConfiguration({ ...DEFAULT_CONFIG, ...checkpoint });
  if (overrides !== undefined && !isRecord(overrides)) throw new Error('Invalid configuration overrides: expected an object');
  const configuration = { ...DEFAULT_CONFIG, ...checkpoint, ...(overrides ?? {}) };
  validateConfiguration(configuration);
  return configuration;
}

export function atomicWrite(path: string, content: string) {
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  const fd = openSync(temp, 'w');
  try { writeFileSync(fd, content, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
}

export function loadCheckpoint(path: string): any { return JSON.parse(readFileSync(path, 'utf8')); }

export function migratedCheckpointPath(path: string) {
  return path.endsWith('.partial.json')
    ? path.replace(/\.partial\.json$/, '.v2.partial.json')
    : path.replace(/\.json$/, '.v2.partial.json');
}

export function validateCheckpointGeometry(state: Pick<RunState, 'schedule' | 'topicParticipants'>) {
  const hasSchedule = state.schedule !== undefined;
  const hasAssignments = state.topicParticipants !== undefined;
  if (hasSchedule !== hasAssignments) {
    throw new Error('geometry must contain both schedule and participant assignments');
  }
  if (hasSchedule) validateScheduleAndAssignments(state.schedule, state.topicParticipants);
}

export function migrateCheckpoint(raw: any, path?: string): RunState {
  if (raw.schemaVersion === CHECKPOINT_SCHEMA_VERSION) {
    resolveConfiguration(raw.configuration, undefined);
    return raw as RunState;
  }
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
    configuration: resolveConfiguration(raw.configuration, undefined), configurationHash: raw.configurationHash, rngState: raw.rngState ?? '0', convos: raw.convos ?? [],
    topicMemories, participantTopicMemories: raw.participantTopicMemories ?? {}, requestMetrics: raw.requestMetrics ?? [],
    counters: raw.counters ?? { retries: 0, malformedOutputs: 0, rollovers: 0 },
  };
}

export function validateResume(state: RunState, input: { bios: string[]; triggerQuestion?: string; model: any; effectiveModelIdentity?: string; configuration: SyntegrationConfig; allowChangedInputs?: boolean }) {
  validateConfiguration(state.configuration);
  validateConfiguration(input.configuration);
  const errors: string[] = [];
  const modelErrors: string[] = [];
  const hash = stableHash(input.bios);
  if (typeof state.biosHash !== 'string' || !state.biosHash.trim()) errors.push('character bios cannot be verified');
  else if (state.biosHash !== hash) errors.push('character bios changed');
  if (input.triggerQuestion && state.triggerQuestion !== input.triggerQuestion) errors.push('opening question changed');
  const identity = input.effectiveModelIdentity ?? modelIdentity(input.model);
  if (!isKnownModelIdentity(state.modelIdentity) || !isKnownModelIdentity(identity)) modelErrors.push(`model identity cannot be verified (${state.modelIdentity} -> ${identity})`);
  else if (state.modelIdentity !== identity) modelErrors.push(`model changed (${state.modelIdentity} -> ${identity})`);
  if (state.configurationHash && state.configurationHash !== stableHash(input.configuration)) errors.push('configuration changed');
  try {
    validateCheckpointGeometry(state);
  } catch (error) {
    // Geometry is an invariant of the checkpoint, not a changed-input
    // warning. Never allow --allow-changed-inputs to run malformed rooms.
    throw new Error(`Cannot resume: ${String(error instanceof Error ? error.message : error)}`);
  }
  if (state.schemaVersion !== CHECKPOINT_SCHEMA_VERSION) errors.push(`unsupported schema version ${state.schemaVersion}`);
  if (modelErrors.length) throw new Error(`Cannot resume: ${modelErrors.join(', ')}`);
  if (errors.length && !input.allowChangedInputs) throw new Error(`Cannot resume: ${errors.join(', ')}. Use --allow-changed-inputs only after reviewing the checkpoint.`);
}
