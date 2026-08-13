import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { atomicWrite, migrateCheckpoint, migratedCheckpointPath, resolveConfiguration, stableHash, validateConfiguration, validateResume } from '../src/checkpoint.ts';
import { buildMemoryPacket, relevantCrossTopicMemories } from '../src/context/memory.ts';
import { buildBootstrap } from '../src/context/bootstrap.ts';
import { contributionId } from '../src/conversation/claims.ts';
import { createScheduler, nextSpeaker, parseDesire, recordSpeaker, SeededRng } from '../src/conversation/scheduler.ts';
import { DEFAULT_CONFIG, emptyTopicMemory, type RunState } from '../src/state.ts';
import { parseExtraction } from '../src/prompts/summarization.ts';
import { isDeclarativeStatement } from '../src/syntegration.ts';
import { decodeOptimizer } from '../hill.js';
import { optimizer } from '../optimizer.js';

function state(): RunState { return { schemaVersion: 2, runId: 'r', triggerQuestion: 'Q?', phase: 'x', biosHash: stableHash(['a']), modelIdentity: 'fake/m', configuration: { ...DEFAULT_CONFIG }, rngState: '1', convos: [], topicMemories: {}, participantTopicMemories: {}, requestMetrics: [], counters: { retries: 0, malformedOutputs: 0, rollovers: 0 } }; }

test('desire parsing defaults and clamps', () => { assert.deepEqual(parseDesire('hello 12'), { text: 'hello.', desire: 9, malformed: true }); assert.equal(parseDesire('hello').desire, 5); });
test('SIs must be declarative statements rather than questions', () => { assert.equal(isDeclarativeStatement('Can institutions survive collapse?'), false); assert.equal(isDeclarativeStatement('How we govern resources determines resilience.'), true); assert.equal(isDeclarativeStatement('Resource governance determines resilience.'), true); });
test('seeded balanced scheduling is deterministic and fair', () => { const run = () => { const s = createScheduler([1,2,3,4,5]), r = new SeededRng('same'), out = []; for (let t=0;t<40;t++) { const id=nextSpeaker(s,t,r); out.push(id); recordSpeaker(s,id,t,5); } return {out,s}; }; const a=run(), b=run(); assert.deepEqual(a.out,b.out); assert.ok(Math.max(...Object.values(a.s.counts))-Math.min(...Object.values(a.s.counts)) <= 4); assert.ok(a.out.every((x,i) => i===0 || x!==a.out[i-1])); });
test('contribution IDs are stable', () => assert.equal(contributionId(3,1,'segment1',16), 'T04-I02-S1-C017'));
test('memory packet never leaks unassigned topics and is bounded', () => { const s=state(); s.topicParticipants=[{ participants: [1], critics: [] }, { participants: [2], critics: [] }, { participants: [], critics: [1] }]; s.topicMemories[1]={...emptyTopicMemory(1,'secret'), summary:'SECRET'}; s.topicMemories[2]={...emptyTopicMemory(2,'allowed'), summary:'ALLOWED'}; const relevant=relevantCrossTopicMemories(s,1,0); assert.deepEqual(relevant.map(x=>x.topicId),[2]); const packet=buildMemoryPacket(s,1,0); assert.ok(packet.includes('ALLOWED')); assert.ok(!packet.includes('SECRET')); assert.ok(packet.length <= s.configuration.memoryTokenBudget*4); });
test('bootstrap has deterministic field order', () => { const b=buildBootstrap(state(),1,0,0,'participant','explore','SI'); assert.ok(b.indexOf('# Opening question') < b.indexOf('# Current Statement')); assert.ok(b.indexOf('# Current Statement') < b.indexOf('# Your role')); });
test('structured extraction validates shape and nested elements', () => { const value={publicSummary:'s',agreements:[],disagreements:[],minorityPositions:[],openQuestions:[],proposals:[],claims:[],participantUpdates:[]}; assert.deepEqual(parseExtraction('```json\n'+JSON.stringify(value)+'\n```'),value); assert.throws(()=>parseExtraction('{}')); assert.throws(()=>parseExtraction(JSON.stringify({...value, agreements:[{id:'A',text:'missing fields'}]})), /speakerIds/); assert.throws(()=>parseExtraction(JSON.stringify({...value, claims:[{id:'C',text:'x',speakerIds:[],sourceContributionIds:[],status:'invalid'}]})), /at least one active source/); });
test('every configuration field is finite, bounded, and valid', () => {
  const integerFields = ['iterations', 'jostleTurns', 'segment1Turns', 'critiqueTurns', 'segment2Turns', 'memoryTokenBudget', 'crossTopicMemoryBudget', 'checkpointEveryTurns', 'concurrency', 'optimizerIterations', 'optimizerRestarts'];
  for (const field of integerFields) {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, Number.MAX_SAFE_INTEGER]) {
      assert.throws(() => validateConfiguration({...DEFAULT_CONFIG, [field]: value}), new RegExp(`Invalid ${field}`));
    }
  }
  for (const field of ['contextSoftLimitPercent', 'contextRolloverPercent', 'contextEmergencyPercent']) {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, 101]) assert.throws(() => validateConfiguration({...DEFAULT_CONFIG, [field]: value}), new RegExp(`Invalid ${field}`));
  }
  assert.throws(() => validateConfiguration({...DEFAULT_CONFIG, schedulerMode: 'unsafe' as any}), /schedulerMode/);
  assert.throws(() => validateConfiguration({...DEFAULT_CONFIG, cacheRetention: 'forever' as any}), /cacheRetention/);
  assert.throws(() => validateConfiguration({...DEFAULT_CONFIG, seed: 'x'.repeat(257)}), /seed/);
  assert.throws(() => validateConfiguration({...DEFAULT_CONFIG, seed: 7 as any}), /seed/);
  assert.throws(() => validateConfiguration(null as any), /configuration/);
  validateConfiguration({...DEFAULT_CONFIG, checkpointEveryTurns: 2});
});

test('invalid checkpoint configuration is not hidden by an override', () => {
  assert.throws(() => resolveConfiguration({...DEFAULT_CONFIG, concurrency: Number.POSITIVE_INFINITY}, {concurrency: 1}), /concurrency/);
  assert.throws(() => resolveConfiguration({...DEFAULT_CONFIG, seed: 'x'.repeat(257)}, {seed: 'valid'}), /seed/);
  assert.throws(() => validateResume({...state(), configuration: {...DEFAULT_CONFIG, concurrency: Number.POSITIVE_INFINITY}}, {
    bios: ['a'], model: {provider:'fake', id:'m'}, effectiveModelIdentity:'fake/m', configuration: DEFAULT_CONFIG, allowChangedInputs: true,
  }), /concurrency/);
});
test('resume requires a known unchanged effective model identity', () => { const checkpoint = state(); checkpoint.topicParticipants = undefined; checkpoint.configurationHash = stableHash(checkpoint.configuration); assert.throws(() => validateResume(checkpoint, {bios:['a'], model:undefined, effectiveModelIdentity:'unknown', configuration:checkpoint.configuration}), /cannot be verified/); assert.throws(() => validateResume(checkpoint, {bios:['a'], model:{provider:'fake',id:'other'}, configuration:checkpoint.configuration}), /model changed/); assert.doesNotThrow(() => validateResume(checkpoint, {bios:['a'], model:{provider:'fake',id:'m'}, effectiveModelIdentity:'fake/m', configuration:checkpoint.configuration})); });
test('missing legacy bios require explicit migration approval', () => { const checkpoint = state(); checkpoint.biosHash = ''; assert.throws(() => validateResume(checkpoint, {bios:['a'], model:{provider:'fake',id:'m'}, effectiveModelIdentity:'fake/m', configuration:checkpoint.configuration}), /bios cannot be verified/); assert.doesNotThrow(() => validateResume(checkpoint, {bios:['a'], model:{provider:'fake',id:'m'}, effectiveModelIdentity:'fake/m', configuration:checkpoint.configuration, allowChangedInputs:true})); });
test('memory references stay within the active topic and transcript', () => { const contribution = {id:'T02-I01-S1-C001', topicId:1, iteration:0, phase:'segment1' as const, turn:0, speakerId:3, role:'participant' as const, text:'claim', respondsTo:[]}; const base={publicSummary:'s',agreements:[{id:'A',text:'claim',speakerIds:[3],sourceContributionIds:[contribution.id]}],disagreements:[],minorityPositions:[],openQuestions:[],proposals:[],claims:[],participantUpdates:[{characterId:3,topicId:1,roleHistory:['participant' as const],position:'p',importantClaims:[],challengedClaims:[],changesOfMind:[],unresolvedConcerns:[],lastUpdatedIteration:0}]}; const context={topicId:1,iteration:0,participantIds:[3],contributions:[contribution]}; assert.doesNotThrow(() => parseExtraction(JSON.stringify(base), context)); assert.throws(() => parseExtraction(JSON.stringify({...base, participantUpdates:[{...base.participantUpdates[0],topicId:2}]}), context), /active topic/); assert.throws(() => parseExtraction(JSON.stringify({...base, agreements:[{...base.agreements[0],sourceContributionIds:['T99']}]}), context), /active transcript/); assert.throws(() => parseExtraction(JSON.stringify({...base, agreements:[{...base.agreements[0],speakerIds:[]}]}), context), /author/); assert.throws(() => parseExtraction(JSON.stringify({...base, agreements:[{...base.agreements[0],speakerIds:[9]}]}), context), /active topic/); });

test('memory provenance requires active sources and exact cited authors', () => {
  const contribution = {id:'T02-I01-S1-C001', topicId:1, iteration:0, phase:'segment1' as const, turn:0, speakerId:3, role:'participant' as const, text:'claim', respondsTo:[]};
  const base={publicSummary:'s',agreements:[{id:'A',text:'claim',speakerIds:[3],sourceContributionIds:[contribution.id]}],disagreements:[],minorityPositions:[],openQuestions:[],proposals:[],claims:[],participantUpdates:[]};
  const secondContribution = {...contribution, id:'T02-I01-S1-C002', speakerId:4};
  const context={topicId:1,iteration:0,participantIds:[3,4],contributions:[contribution,secondContribution]};
  assert.throws(() => parseExtraction(JSON.stringify({...base, agreements:[{...base.agreements[0],sourceContributionIds:[]}]}), context), /at least one active source/);
  assert.throws(() => parseExtraction(JSON.stringify({...base, agreements:[{...base.agreements[0],speakerIds:[3,4]}]}), context), /exactly match/);
});

test('resume rejects partial geometry even when changed inputs are allowed', () => {
  const checkpoint = state(); checkpoint.schedule = [[0, 1]];
  const input = {bios:['a'], model:{provider:'fake', id:'m'}, effectiveModelIdentity:'fake/m', configuration:checkpoint.configuration, allowChangedInputs:true};
  assert.throws(() => validateResume(checkpoint, input), /both schedule and participant assignments/);
  checkpoint.schedule = undefined; checkpoint.topicParticipants = [{participants:[], critics:[]}];
  assert.throws(() => validateResume(checkpoint, input), /both schedule and participant assignments/);
});

test('resume accepts fresh geometry and rejects duplicate, out-of-range, and malformed schedules', async () => {
  const scores = Array.from({length:30}, (_, person) => Array.from({length:12}, (_, topic) => 1 + ((person + topic) % 10)));
  const geometry = decodeOptimizer(await optimizer(scores, {seed:'resume-geometry', iterations:1, restarts:1}));
  const checkpoint = state(); checkpoint.schedule = geometry.schedule; checkpoint.topicParticipants = geometry.topicParticipants; checkpoint.configurationHash = stableHash(checkpoint.configuration);
  const input = {bios:['a'], model:{provider:'fake', id:'m'}, effectiveModelIdentity:'fake/m', configuration:checkpoint.configuration};
  const original = structuredClone(checkpoint.schedule);
  assert.doesNotThrow(() => validateResume(checkpoint, input)); assert.deepEqual(checkpoint.schedule, original);
  for (const schedule of [[[0, 0], ...geometry.schedule.slice(1)], [[12, 1], ...geometry.schedule.slice(1)], [[0], ...geometry.schedule.slice(1)]]) {
    const invalid = {...checkpoint, schedule};
    assert.throws(() => validateResume(invalid, input), /schedule/);
  }
});
test('atomic checkpoint and v1 migration', () => { const dir=mkdtempSync(join(tmpdir(),'syntegration-')), path=join(dir,'x.json'); atomicWrite(path,'{"ok":true}'); assert.equal(JSON.parse(readFileSync(path,'utf8')).ok,true); const migrated=migrateCheckpoint({runId:'r',triggerQuestion:'q',phase:'old',modelIdentity:'fake/m',convos:[{index:2,iteration:0,si:'x',summary:'old summary'}]}); assert.equal(migrated.schemaVersion,2); assert.equal(migrated.topicMemories[2].summary,'old summary'); assert.equal(migratedCheckpointPath('/tmp/legacy.partial.json'),'/tmp/legacy.v2.partial.json'); assert.equal(migratedCheckpointPath('/tmp/legacy.json'),'/tmp/legacy.v2.partial.json'); assert.doesNotThrow(() => validateResume(migrated, {bios:['a'], model:{provider:'fake',id:'m'}, effectiveModelIdentity:'fake/m', configuration:migrated.configuration, allowChangedInputs:true})); });
