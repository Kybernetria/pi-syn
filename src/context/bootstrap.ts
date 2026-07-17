import type { Contribution, RunState } from '../state.ts';
import { buildMemoryPacket } from './memory.ts';
import { transcript } from '../conversation/claims.ts';

export function buildBootstrap(state: RunState, characterId: number, topicId: number, iteration: number, role: 'participant' | 'critic', phase: string, si: string, recovery: Contribution[] = []) {
  return [
    '# Opening question', state.triggerQuestion,
    '# Current Statement of Importance', si,
    '# Your role', `You are ${role} #${characterId} in topic ${topicId + 1}, iteration ${iteration + 1}.`,
    '# Conversation protocol',
    role === 'participant'
      ? 'Make a concise contribution of at most 3 sentences. Preserve real disagreement, refer to contribution IDs when responding, and end with one desire digit from 0-9.'
      : 'Challenge the assigned claim or failure mode in at most 3 sentences. Refer to contribution IDs. Do not add a desire digit.',
    '# Current topic and participant memory', buildMemoryPacket(state, characterId, topicId),
    '# Current phase objective', phase,
    recovery.length ? `# Durable transcript reconstructed after resume\n${transcript(recovery)}` : '',
  ].filter(Boolean).join('\n\n');
}

export function deltaPrompt(unseen: Contribution[], conversationalFunction: string, respondsTo: string[] = []) {
  return [
    unseen.length ? `# New contributions since your last turn\n${transcript(unseen)}` : '# New contributions since your last turn\n(none)',
    `# Conversational function\n${conversationalFunction}`,
    respondsTo.length ? `Address these contribution/claim IDs: ${respondsTo.join(', ')}` : '',
    '# Response format\nReturn only your contribution, at most 3 sentences. Participants must place one desire digit (0-9) as the final character.',
  ].filter(Boolean).join('\n\n');
}
