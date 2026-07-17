import type { Contribution, MemoryPoint, ParticipantTopicMemory, TopicMemory } from '../state.ts';
import { transcript } from '../conversation/claims.ts';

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
  return `Extract durable memory from this syntegration conversation about: ${si}\nReturn ONLY valid JSON with this exact shape:\n${JSON.stringify({ publicSummary: '400-700 token bounded rolling summary', agreements: [{ id: 'A1', text: '', speakerIds: [1], sourceContributionIds: ['T...'] }], disagreements: [], minorityPositions: [], openQuestions: [], proposals: [], claims: [{ id: 'CL1', text: '', speakerIds: [], sourceContributionIds: [], status: 'open' }], participantUpdates: [{ characterId: 1, topicId, roleHistory: ['participant'], position: '', importantClaims: [], challengedClaims: [], changesOfMind: [], unresolvedConcerns: [], lastUpdatedIteration: iteration }] })}\nPreserve disagreement and minority positions; do not manufacture consensus. Keep publicSummary bounded and participant attribution intact.\n\nTRANSCRIPT\n${transcript(contributions)}`;
}
export function parseExtraction(raw: string): MemoryExtraction {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('No JSON object in memory extraction');
  const value = JSON.parse(match[0]);
  const arrays = ['agreements', 'disagreements', 'minorityPositions', 'openQuestions', 'proposals', 'claims', 'participantUpdates'];
  if (typeof value.publicSummary !== 'string' || arrays.some(k => !Array.isArray(value[k]))) throw new Error('Malformed memory extraction shape');
  return value;
}
export function repairPrompt(raw: string, error: unknown) {
  return `Repair the malformed memory JSON below. Return only valid JSON with all original fields; preserve minority positions. Error: ${String(error)}\n\n${raw}`;
}
