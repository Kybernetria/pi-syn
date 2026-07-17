import type { Contribution } from '../state.ts';

export function contributionId(topicId: number, iteration: number, phase: Contribution['phase'], ordinal: number) {
  const phaseCode = phase === 'segment1' ? 'S1' : phase === 'critique' ? 'CR' : 'S2';
  return `T${String(topicId + 1).padStart(2, '0')}-I${String(iteration + 1).padStart(2, '0')}-${phaseCode}-C${String(ordinal + 1).padStart(3, '0')}`;
}
export function transcript(contributions: Contribution[], phase?: Contribution['phase']) {
  return contributions.filter(c => !phase || c.phase === phase).map(c => `[${c.id}] ${c.role === 'critic' ? 'Critic ' : ''}#${c.speakerId}: ${c.text}`).join('\n');
}
export function mainClaimIds(contributions: Contribution[], count = 5) {
  const participant = contributions.filter(c => c.phase === 'segment1');
  if (!participant.length) return [];
  const step = Math.max(1, Math.floor(participant.length / count));
  return Array.from({ length: Math.min(count, participant.length) }, (_, i) => participant[Math.min(i * step, participant.length - 1)].id);
}
