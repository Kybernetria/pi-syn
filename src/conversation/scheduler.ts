import type { SpeakerSchedulerState } from '../state.ts';

export class SeededRng {
  private value: number;
  constructor(seed: string) { this.value = hashSeed(seed); }
  static fromState(state: string) { const rng = new SeededRng('restore'); rng.value = Number(state) >>> 0; return rng; }
  next() { this.value = (Math.imul(1664525, this.value) + 1013904223) >>> 0; return this.value / 0x100000000; }
  int(max: number) { return max > 0 ? Math.floor(this.next() * max) : 0; }
  state() { return String(this.value >>> 0); }
}
function hashSeed(seed: string) { let h = 2166136261; for (const c of seed) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

export function parseDesire(raw: string): { text: string; desire: number; malformed: boolean } {
  const match = raw.trim().match(/^(.*?)(?:[\[(]?\s*(-?\d+)\s*[\])]?.?)?\s*$/s);
  if (!match || match[2] === undefined) return { text: raw.trim(), desire: 5, malformed: true };
  const desire = Math.max(0, Math.min(9, Number(match[2])));
  let text = match[1].trim();
  if (text && !/[.!?]$/.test(text)) text += '.';
  return { text, desire, malformed: Number(match[2]) !== desire };
}

export function createScheduler(participants: number[]): SpeakerSchedulerState {
  return { participants: [...participants], counts: Object.fromEntries(participants.map(x => [x, 0])), lastSpokenTurn: Object.fromEntries(participants.map(x => [x, -1])), desires: Object.fromEntries(participants.map(x => [x, 5])) };
}

export function nextSpeaker(state: SpeakerSchedulerState, turn: number, rng: SeededRng): number {
  let choices = state.participants.filter(x => x !== state.lastSpeaker);
  const unseen = choices.filter(x => (state.counts[x] ?? 0) === 0);
  // Give every assigned participant a first turn before repeats. This is stronger
  // than the protocol's "before anyone speaks a third time" fairness floor.
  if (unseen.length) choices = unseen;
  const average = state.participants.reduce((n, x) => n + (state.counts[x] ?? 0), 0) / state.participants.length;
  const scored = choices.map(id => {
    const waiting = Math.max(0, turn - (state.lastSpokenTurn[id] ?? -1));
    const deficit = Math.max(0, average - (state.counts[id] ?? 0));
    const ceilingPenalty = (state.counts[id] ?? 0) > average + 2 ? 4 : 0;
    return { id, score: .45 * (state.desires[id] ?? 5) + .30 * waiting + .20 * deficit + .05 * rng.next() - ceilingPenalty };
  });
  scored.sort((a, b) => b.score - a.score || a.id - b.id);
  return scored[0]?.id ?? state.participants[0];
}

export function nextLegacySpeaker(state: SpeakerSchedulerState, rng: SeededRng): number {
  const unseen = state.participants.filter(id => (state.counts[id] ?? 0) === 0);
  if (unseen.length) return unseen[rng.int(unseen.length)];
  const top = [...state.participants].sort((a, b) => (state.desires[b] ?? 5) - (state.desires[a] ?? 5)).slice(0, 3);
  return top[rng.int(top.length)];
}

export function recordSpeaker(state: SpeakerSchedulerState, speaker: number, turn: number, desire: number) {
  state.counts[speaker] = (state.counts[speaker] ?? 0) + 1;
  state.lastSpokenTurn[speaker] = turn;
  state.desires[speaker] = Math.max(0, Math.min(9, desire));
  state.lastSpeaker = speaker;
  for (const id of state.participants) if (id !== speaker) state.desires[id] = Math.min(9, (state.desires[id] ?? 5) + 1);
}
