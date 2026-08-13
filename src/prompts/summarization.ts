import type { Contribution, MemoryPoint, ParticipantTopicMemory, TopicMemory } from '../state.ts';
import { transcript } from '../conversation/claims.ts';

export type MemoryExtractionContext = {
  topicId: number;
  iteration: number;
  participantIds: number[];
  contributions: Contribution[];
};

export type MemoryExtraction = {
  publicSummary: string;
  agreements: MemoryPoint[];
  disagreements: MemoryPoint[];
  minorityPositions: MemoryPoint[];
  openQuestions: MemoryPoint[];
  proposals: MemoryPoint[];
  claims: TopicMemory['claims'];
  participantUpdates: ParticipantTopicMemory[];
};

export function summarizationPrompt(si: string, topicId: number, iteration: number, contributions: Contribution[]) {
  return `Extract durable memory from this syntegration conversation about: ${si}\nReturn ONLY valid JSON with this exact shape:\n${JSON.stringify({ publicSummary: '400-700 token bounded rolling summary', agreements: [{ id: 'A1', text: '', speakerIds: [1], sourceContributionIds: ['T...'] }], disagreements: [], minorityPositions: [], openQuestions: [], proposals: [], claims: [{ id: 'CL1', text: '', speakerIds: [1], sourceContributionIds: ['T...'], status: 'open' }], participantUpdates: [{ characterId: 1, topicId, roleHistory: ['participant'], position: '', importantClaims: [], challengedClaims: [], changesOfMind: [], unresolvedConcerns: [], lastUpdatedIteration: iteration }] })}\nPreserve disagreement and minority positions; do not manufacture consensus. Keep publicSummary bounded and participant attribution intact.\n\nTRANSCRIPT\n${transcript(contributions)}`;
}
const MAX_MEMORY_ARRAY_ITEMS = 100;
const MAX_MEMORY_TEXT_LENGTH = 8_000;
const memoryPointFields = ['agreements', 'disagreements', 'minorityPositions', 'openQuestions', 'proposals'] as const;
const claimStatuses = new Set(['open', 'supported', 'challenged', 'revised']);

function requireString(value: unknown, name: string, maxLength = MAX_MEMORY_TEXT_LENGTH): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error(`Malformed memory extraction: ${name} must be a non-empty string of at most ${maxLength} characters`);
}
function requireBoundedArray(value: unknown, name: string): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length > MAX_MEMORY_ARRAY_ITEMS) throw new Error(`Malformed memory extraction: ${name} must be an array of at most ${MAX_MEMORY_ARRAY_ITEMS} items`);
}
function requireIntegerArray(value: unknown, name: string) {
  requireBoundedArray(value, name);
  if (value.some(item => !Number.isInteger(item) || (item as number) < 0)) throw new Error(`Malformed memory extraction: ${name} must contain non-negative integer IDs`);
}
function validateMemoryPoint(value: unknown, name: string, context?: MemoryExtractionContext) {
  if (!value || typeof value !== 'object') throw new Error(`Malformed memory extraction: ${name} contains a non-object`);
  const point = value as Record<string, unknown>;
  requireString(point.id, `${name}.id`, 200);
  requireString(point.text, `${name}.text`);
  requireIntegerArray(point.speakerIds, `${name}.speakerIds`);
  requireBoundedArray(point.sourceContributionIds, `${name}.sourceContributionIds`);
  if (point.sourceContributionIds.length === 0) throw new Error(`Malformed memory extraction: ${name}.sourceContributionIds must cite at least one active source`);
  if (point.sourceContributionIds.some(item => typeof item !== 'string' || !(item as string).trim() || item.length > 200)) throw new Error(`Malformed memory extraction: ${name}.sourceContributionIds must contain non-empty short strings`);
  if (new Set(point.sourceContributionIds as string[]).size !== point.sourceContributionIds.length) throw new Error(`Malformed memory extraction: ${name}.sourceContributionIds must not contain duplicates`);
  if (!context) throw new Error(`Malformed memory extraction: ${name} cannot verify an active source without transcript context`);
  const activeCharacters = new Set(context.participantIds);
  const activeContributions = new Map(context.contributions
    .filter(contribution => contribution.topicId === context.topicId && contribution.iteration === context.iteration)
    .map(contribution => [contribution.id, contribution]));
  const activeSpeakers = new Set([...activeContributions.values()].map(contribution => contribution.speakerId));
  if ((point.speakerIds as number[]).some(id => !activeCharacters.has(id))) throw new Error(`Malformed memory extraction: ${name}.speakerIds references a character outside the active topic`);
  if ((point.speakerIds as number[]).some(id => !activeSpeakers.has(id))) throw new Error(`Malformed memory extraction: ${name}.speakerIds references a character outside the active transcript`);
  const citedAuthors = new Set<number>();
  for (const sourceId of point.sourceContributionIds as string[]) {
    const contribution = activeContributions.get(sourceId);
    if (!contribution || !activeCharacters.has(contribution.speakerId)) throw new Error(`Malformed memory extraction: ${name}.sourceContributionIds references a contribution outside the active transcript`);
    citedAuthors.add(contribution.speakerId);
  }
  const speakers = new Set(point.speakerIds as number[]);
  if (speakers.size !== (point.speakerIds as number[]).length || speakers.size !== citedAuthors.size || [...speakers].some(id => !citedAuthors.has(id))) {
    throw new Error(`Malformed memory extraction: ${name}.speakerIds must exactly match the authors of its cited contributions`);
  }
}
function validateParticipantUpdate(value: unknown, index: number, context?: MemoryExtractionContext) {
  if (!value || typeof value !== 'object') throw new Error(`Malformed memory extraction: participantUpdates[${index}] is not an object`);
  const update = value as Record<string, unknown>;
  if (!Number.isInteger(update.characterId) || (update.characterId as number) < 0 || !Number.isInteger(update.topicId) || (update.topicId as number) < 0) throw new Error(`Malformed memory extraction: participantUpdates[${index}] has invalid identity`);
  if (context && update.topicId !== context.topicId) throw new Error(`Malformed memory extraction: participantUpdates[${index}].topicId does not match the active topic`);
  if (context && !context.participantIds.includes(update.characterId as number)) throw new Error(`Malformed memory extraction: participantUpdates[${index}].characterId is not assigned to the active topic`);
  requireBoundedArray(update.roleHistory, `participantUpdates[${index}].roleHistory`);
  if ((update.roleHistory as unknown[]).some(role => role !== 'participant' && role !== 'critic')) throw new Error(`Malformed memory extraction: participantUpdates[${index}].roleHistory has an invalid role`);
  for (const field of ['importantClaims', 'challengedClaims', 'changesOfMind', 'unresolvedConcerns']) {
    requireBoundedArray(update[field], `participantUpdates[${index}].${field}`);
    if ((update[field] as unknown[]).some(item => typeof item !== 'string' || item.length > MAX_MEMORY_TEXT_LENGTH)) throw new Error(`Malformed memory extraction: ${field} must contain strings`);
  }
  for (const field of ['position']) requireString(update[field], `participantUpdates[${index}].${field}`);
  if (!Number.isInteger(update.lastUpdatedIteration) || (update.lastUpdatedIteration as number) < 0) throw new Error(`Malformed memory extraction: participantUpdates[${index}].lastUpdatedIteration is invalid`);
}

export function parseExtraction(raw: string, context?: MemoryExtractionContext): MemoryExtraction {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('No JSON object in memory extraction');
  let value: any;
  try { value = JSON.parse(match[0]); } catch (error) { throw new Error(`Malformed memory extraction JSON: ${String(error)}`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Malformed memory extraction: expected an object');
  requireString(value.publicSummary, 'publicSummary');
  for (const field of memoryPointFields) {
    requireBoundedArray(value[field], field);
    value[field].forEach((point: unknown, index: number) => validateMemoryPoint(point, `${field}[${index}]`, context));
  }
  requireBoundedArray(value.claims, 'claims');
  value.claims.forEach((claim: unknown, index: number) => {
    validateMemoryPoint(claim, `claims[${index}]`, context);
    if (!claimStatuses.has((claim as any).status)) throw new Error(`Malformed memory extraction: claims[${index}].status is invalid`);
  });
  requireBoundedArray(value.participantUpdates, 'participantUpdates');
  const identities = new Set<string>();
  value.participantUpdates.forEach((update: unknown, index: number) => {
    validateParticipantUpdate(update, index, context);
    if (context) {
      const identity = `${(update as any).characterId}:${(update as any).topicId}`;
      if (identities.has(identity)) throw new Error(`Malformed memory extraction: participantUpdates[${index}] duplicates an identity`);
      identities.add(identity);
    }
  });
  return value as MemoryExtraction;
}
export function repairPrompt(raw: string, error: unknown) {
  return `Repair the malformed memory JSON below. Return only valid JSON with all original fields; preserve minority positions. Error: ${String(error)}\n\n${raw}`;
}
