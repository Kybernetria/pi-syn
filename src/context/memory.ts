import { emptyTopicMemory, participantMemoryKey, type Contribution, type ParticipantTopicMemory, type RunState, type TopicMemory } from '../state.ts';

const charsPerToken = 4;
export function truncateTokens(text: string, tokens: number) { const max = Math.max(0, tokens * charsPerToken); return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 14))}\n[truncated]`; }

export function relevantCrossTopicMemories(state: RunState, characterId: number, currentTopicId: number): TopicMemory[] {
  const assigned = new Set<number>();
  state.topicParticipants?.forEach((room, topicId) => {
    if (room.participants.includes(characterId) || room.critics.includes(characterId)) assigned.add(topicId);
  });
  return Object.values(state.topicMemories).filter(m => m.topicId !== currentTopicId && assigned.has(m.topicId) && m.summary);
}

export function buildMemoryPacket(state: RunState, characterId: number, topicId: number) {
  const config = state.configuration;
  const topic = state.topicMemories[topicId] ?? emptyTopicMemory(topicId, '');
  const own = state.participantTopicMemories[participantMemoryKey(characterId, topicId)];
  const cross = relevantCrossTopicMemories(state, characterId, topicId)
    .map(m => `Topic ${m.topicId + 1}: ${truncateTokens(m.summary, config.crossTopicMemoryBudget)}`);
  const latestDelta = topic.iterationDeltas.at(-1);
  return truncateTokens([
    `Current topic memory:\n${topic.summary || '(No prior iteration.)'}`,
    `Agreements: ${topic.agreements.map(x => `[${x.id}] ${x.text}`).join('; ') || 'none'}`,
    `Disagreements/minority positions: ${[...topic.disagreements, ...topic.minorityPositions].map(x => `[${x.id}] ${x.text}`).join('; ') || 'none'}`,
    `Open questions: ${topic.openQuestions.map(x => x.text).join('; ') || 'none'}`,
    `Your prior position:\n${own ? JSON.stringify(own) : '(No prior position for this topic.)'}`,
    cross.length ? `Relevant memories from your other assigned topics:\n${cross.join('\n')}` : '',
    latestDelta ? `Latest topic delta:\n${truncateTokens(latestDelta.summary, 300)}` : '',
  ].filter(Boolean).join('\n\n'), config.memoryTokenBudget);
}

export function fallbackParticipantMemory(characterId: number, topicId: number, iteration: number, role: 'participant' | 'critic', contributions: Contribution[]): ParticipantTopicMemory {
  const own = contributions.filter(c => c.speakerId === characterId);
  return { characterId, topicId, roleHistory: [role], position: own.at(-1)?.text ?? '', importantClaims: own.map(c => c.text).slice(-3), challengedClaims: own.flatMap(c => c.respondsTo), changesOfMind: [], unresolvedConcerns: [], lastUpdatedIteration: iteration };
}
