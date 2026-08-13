import type { RequestOptions } from '../ai/requester.ts';
import { buildBootstrap, deltaPrompt } from '../context/bootstrap.ts';
import { fallbackParticipantMemory, truncateTokens } from '../context/memory.ts';
import { contributionId, mainClaimIds, transcript } from './claims.ts';
import { createScheduler, nextLegacySpeaker, nextSpeaker, parseDesire, recordSpeaker, SeededRng } from './scheduler.ts';
import { emptyTopicMemory, participantMemoryKey, type ActiveConversationState, type Contribution, type RunState } from '../state.ts';
import { parseExtraction, repairPrompt, summarizationPrompt } from '../prompts/summarization.ts';

const functions = ['Frame the issue', 'Propose a mechanism', 'Test feasibility', 'Identify an assumption', 'Give a counterexample', 'Defend a minority view', 'Connect two claims', 'Identify consequences', 'Clarify a disagreement', 'Synthesize without forcing consensus'];
export type ConversationRequester = { request(prompt: string, options: RequestOptions): Promise<string>; disposePrefix(prefix: string): Promise<void> };
type RunnerDeps = { state: RunState; requester: ConversationRequester; bios: string[]; save: (phase: string) => Promise<void>; emit: (type: 'status' | 'message' | 'artifact', text: string) => Promise<void> };

export async function runConversation(sessionIndex: number, polarity: number, iteration: number, deps: RunnerDeps) {
  const { state, requester, bios, save, emit } = deps;
  const topicId = state.schedule![sessionIndex][polarity];
  const room = state.topicParticipants![topicId];
  const si = state.sisForSign![state.top12![topicId].key];
  const roomPrefix = `room:${state.runId}:topic-${topicId}:iteration-${iteration}:`;
  let active = state.activeConversation;
  if (!active || active.topicId !== topicId || active.iteration !== iteration) {
    const rng = SeededRng.fromState(state.rngState);
    active = { topicId, iteration, sessionIndex, polarity, phase: 'segment1', nextTurn: 0, contributions: [], speakerState: createScheduler(room.participants), seenContributionIdsByCharacter: {}, rngState: rng.state() };
    state.activeConversation = active;
    await save(`conversation-${topicId + 1}-iteration-${iteration + 1}-starting`);
  }
  let rng = SeededRng.fromState(active.rngState);
  const chooseSpeaker = (turn: number) => state.configuration.schedulerMode === 'legacy-desire' ? nextLegacySpeaker(active!.speakerState, rng) : nextSpeaker(active!.speakerState, turn, rng);
  const runtimeBootstrapped = new Set<string>();

  const ask = async (characterId: number, role: 'participant' | 'critic', conversationalFunction: string, respondsTo: string[] = []) => {
    const key = `${roomPrefix}character-${characterId}:${role}`;
    const roleKey = `${characterId}:${role}`;
    const seen = new Set(active!.seenContributionIdsByCharacter[characterId] ?? []);
    const rolloverSummary = active!.rolloverSummaries?.[roleKey];
    const recovery = runtimeBootstrapped.has(roleKey) || rolloverSummary ? [] : active!.contributions;
    // A speaker already knows its own prior contributions. Exclude them even when
    // recovering an older checkpoint whose seen-set was written before its turn.
    const unseen = recovery.length ? [] : active!.contributions.filter(c => c.speakerId !== characterId && !seen.has(c.id));
    const phaseObjective = active!.phase === 'segment1' ? 'Explore and develop distinct claims.' : active!.phase === 'critique' ? 'Challenge a distinct claim or failure mode.' : 'Respond to critiques, preserve unresolved disagreement, and synthesize near the end.';
    const prompt = `${runtimeBootstrapped.has(roleKey) ? '' : `${buildBootstrap(state, characterId, topicId, iteration, role, phaseObjective, recovery)}${rolloverSummary ? `\n\n# Domain-specific room rollover summary\n${rolloverSummary}` : ''}\n\n`}${deltaPrompt(unseen, conversationalFunction, respondsTo)}`;
    runtimeBootstrapped.add(roleKey);
    const raw = await requester.request(prompt, { purpose: role === 'critic' ? 'critic-turn' : 'participant-turn', sessionKey: key, maxOutputTokens: 250,
      characterBio: bios[characterId], characterId, topicId, iteration, phase: active!.phase, turn: active!.nextTurn });
    active!.seenContributionIdsByCharacter[characterId] = active!.contributions.map(c => c.id);
    const lastMetric = state.requestMetrics.at(-1);
    if ((lastMetric?.contextPercent ?? 0) >= state.configuration.contextRolloverPercent) {
      if ((lastMetric?.contextPercent ?? 0) >= state.configuration.contextEmergencyPercent) await emit('status', `Emergency room rollover at ${lastMetric!.contextPercent!.toFixed(1)}% context.`);
      const summary = await requester.request(`Summarize this participant's room context for a safe rollover. Preserve claims, contribution IDs, disagreements, critiques, and unresolved questions. Return only a bounded summary.\n\n${transcript(active!.contributions)}`, {
        purpose: 'room-rollover', sessionKey: `${key}:rollover-summary`, maxOutputTokens: 1000, characterId, topicId, iteration, phase: active!.phase, oneShot: true,
      });
      active!.rolloverSummaries ??= {};
      active!.rolloverSummaries[roleKey] = truncateTokens(summary, 1000);
      await requester.disposePrefix(key);
      runtimeBootstrapped.delete(roleKey);
      state.counters.rollovers++;
    } else if ((lastMetric?.contextPercent ?? 0) >= state.configuration.contextSoftLimitPercent) {
      await emit('status', `Context warning for ${key}: ${lastMetric!.contextPercent!.toFixed(1)}%.`);
    }
    return raw;
  };

  while (active.phase === 'segment1' && active.nextTurn < state.configuration.segment1Turns) {
    const speaker = chooseSpeaker(active.nextTurn);
    const fn = functions[active.nextTurn % functions.length];
    const parsed = parseDesire(await ask(speaker, 'participant', fn));
    if (parsed.malformed) state.counters.malformedOutputs++;
    const contribution = addContribution(active, speaker, 'participant', parsed.text, parsed.desire, [], fn);
    active.seenContributionIdsByCharacter[speaker] = active.contributions.map(c => c.id);
    recordSpeaker(active.speakerState, speaker, active.nextTurn - 1, parsed.desire);
    await emit('message', `[${contribution.id}] #${speaker}: ${contribution.text}`);
    await persistTurn(active, state, rng, save);
  }
  if (active.phase === 'segment1') { active.phase = 'critique'; active.nextTurn = 0; await save('critique-starting'); }

  const claims = mainClaimIds(active.contributions, state.configuration.critiqueTurns);
  while (active.phase === 'critique' && active.nextTurn < Math.min(state.configuration.critiqueTurns, room.critics.length)) {
    const speaker = room.critics[active.nextTurn % room.critics.length];
    const target = claims[active.nextTurn % Math.max(1, claims.length)];
    const failure = ['test hidden assumptions', 'test feasibility', 'identify bias or missing stakeholder', 'find a counterexample', 'test unintended consequences'][active.nextTurn % 5];
    const response = (await ask(speaker, 'critic', failure, target ? [target] : [])).trim();
    const contribution = addContribution(active, speaker, 'critic', response, undefined, target ? [target] : [], failure);
    active.seenContributionIdsByCharacter[speaker] = active.contributions.map(c => c.id);
    await emit('message', `[${contribution.id}] Critic #${speaker}: ${contribution.text}`);
    await persistTurn(active, state, rng, save);
  }
  if (active.phase === 'critique') { active.phase = 'segment2'; active.nextTurn = 0; active.speakerState = createScheduler(room.participants); await save('segment2-starting'); }

  const critiques = active.contributions.filter(c => c.phase === 'critique');
  while (active.phase === 'segment2' && active.nextTurn < state.configuration.segment2Turns) {
    const speaker = chooseSpeaker(active.nextTurn);
    const target = critiques[active.nextTurn % Math.max(1, critiques.length)]?.id;
    const finalTurns = active.nextTurn >= Math.max(0, state.configuration.segment2Turns - 5);
    const fn = finalTurns ? functions[8 + (active.nextTurn % 2)] : functions[(active.nextTurn + 4) % functions.length];
    const parsed = parseDesire(await ask(speaker, 'participant', fn, target ? [target] : []));
    if (parsed.malformed) state.counters.malformedOutputs++;
    const contribution = addContribution(active, speaker, 'participant', parsed.text, parsed.desire, target ? [target] : [], fn);
    active.seenContributionIdsByCharacter[speaker] = active.contributions.map(c => c.id);
    recordSpeaker(active.speakerState, speaker, active.nextTurn - 1, parsed.desire);
    await emit('message', `[${contribution.id}] #${speaker}: ${contribution.text}`);
    await persistTurn(active, state, rng, save);
  }
  if (active.phase === 'segment2') { active.phase = 'summarizing'; active.nextTurn = 0; await save('summarizing'); }

  const extraction = await extractMemory(si, active, requester, state, [...new Set([...room.participants, ...room.critics])]);
  const topic = state.topicMemories[topicId] ?? emptyTopicMemory(topicId, si);
  extraction.publicSummary = truncateTokens(extraction.publicSummary, 700);
  topic.summary = extraction.publicSummary; topic.throughIteration = iteration;
  for (const field of ['agreements', 'disagreements', 'minorityPositions', 'openQuestions', 'proposals', 'claims'] as const) (topic as any)[field] = extraction[field];
  topic.iterationDeltas.push({ iteration, summary: extraction.publicSummary, contributionIds: active.contributions.map(c => c.id) });
  state.topicMemories[topicId] = topic;
  for (const id of [...room.participants, ...room.critics]) {
    const update = extraction.participantUpdates.find(x => x.characterId === id) ?? fallbackParticipantMemory(id, topicId, iteration, room.participants.includes(id) ? 'participant' : 'critic', active.contributions);
    const key = participantMemoryKey(id, topicId); const previous = state.participantTopicMemories[key];
    update.roleHistory = [...new Set([...(previous?.roleHistory ?? []), ...(update.roleHistory ?? [])])];
    update.position = truncateTokens(update.position ?? '', 100);
    update.importantClaims = (update.importantClaims ?? []).slice(-5).map(x => truncateTokens(x, 60));
    update.challengedClaims = (update.challengedClaims ?? []).slice(-5);
    update.changesOfMind = (update.changesOfMind ?? []).slice(-3).map(x => truncateTokens(x, 60));
    update.unresolvedConcerns = (update.unresolvedConcerns ?? []).slice(-5).map(x => truncateTokens(x, 60));
    state.participantTopicMemories[key] = update;
  }
  const contributions = [...active.contributions];
  const convo = { iteration, index: topicId, si, contributions, seg1: transcript(contributions, 'segment1'), critique: transcript(contributions, 'critique'), seg2: transcript(contributions, 'segment2'), summary: extraction.publicSummary, memory: extraction };
  state.convos.push(convo); state.activeConversation = undefined; state.rngState = rng.state();
  await requester.disposePrefix(roomPrefix);
  await save(`conversation-${state.convos.length}-complete`);
  return convo;
}

function addContribution(active: ActiveConversationState, speakerId: number, role: Contribution['role'], text: string, desire: number | undefined, respondsTo: string[], conversationalFunction: string) {
  const phase = active.phase as Contribution['phase'];
  const contribution: Contribution = { id: contributionId(active.topicId, active.iteration, phase, active.contributions.length), topicId: active.topicId, iteration: active.iteration,
    phase, turn: active.nextTurn, speakerId, role, text, desire, respondsTo, conversationalFunction };
  active.contributions.push(contribution); active.nextTurn++; return contribution;
}
async function persistTurn(active: ActiveConversationState, state: RunState, rng: SeededRng, save: (phase: string) => Promise<void>) {
  active.rngState = state.rngState = rng.state();
  if (active.nextTurn % state.configuration.checkpointEveryTurns === 0) await save(`${active.phase}-turn-${active.nextTurn}`);
}
async function extractMemory(si: string, active: ActiveConversationState, requester: ConversationRequester, state: RunState, participantIds: number[]) {
  const context = { topicId: active.topicId, iteration: active.iteration, participantIds, contributions: active.contributions };
  let raw = await requester.request(summarizationPrompt(si, active.topicId, active.iteration, active.contributions), { purpose: 'memory-update', sessionKey: `memory:${state.runId}:${active.topicId}:${active.iteration}`, maxOutputTokens: 1500, topicId: active.topicId, iteration: active.iteration, oneShot: true });
  try { return parseExtraction(raw, context); } catch (error) {
    state.counters.malformedOutputs++;
    raw = await requester.request(repairPrompt(raw, error), { purpose: 'validation-repair', sessionKey: `repair:${state.runId}:${active.topicId}:${active.iteration}`, maxOutputTokens: 1500, topicId: active.topicId, iteration: active.iteration, oneShot: true });
    return parseExtraction(raw, context);
  }
}
