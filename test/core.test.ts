import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { atomicWrite, migrateCheckpoint, stableHash } from '../src/checkpoint.ts';
import { buildMemoryPacket, relevantCrossTopicMemories } from '../src/context/memory.ts';
import { buildBootstrap } from '../src/context/bootstrap.ts';
import { contributionId } from '../src/conversation/claims.ts';
import { createScheduler, nextSpeaker, parseDesire, recordSpeaker, SeededRng } from '../src/conversation/scheduler.ts';
import { DEFAULT_CONFIG, emptyTopicMemory, type RunState } from '../src/state.ts';
import { parseExtraction } from '../src/prompts/summarization.ts';
import { isDeclarativeStatement } from '../src/syntegration.ts';

function state(): RunState { return { schemaVersion: 2, runId: 'r', triggerQuestion: 'Q?', phase: 'x', biosHash: stableHash(['a']), modelIdentity: 'fake/m', configuration: { ...DEFAULT_CONFIG }, rngState: '1', convos: [], topicMemories: {}, participantTopicMemories: {}, requestMetrics: [], counters: { retries: 0, malformedOutputs: 0, rollovers: 0 }, topicParticipants: [{ participants: [1], critics: [] }, { participants: [2], critics: [] }, { participants: [], critics: [1] }] }; }

test('desire parsing defaults and clamps', () => { assert.deepEqual(parseDesire('hello 12'), { text: 'hello.', desire: 9, malformed: true }); assert.equal(parseDesire('hello').desire, 5); });
test('SIs must be declarative statements rather than questions', () => { assert.equal(isDeclarativeStatement('Can institutions survive collapse?'), false); assert.equal(isDeclarativeStatement('How we govern resources determines resilience.'), true); assert.equal(isDeclarativeStatement('Resource governance determines resilience.'), true); });
test('seeded balanced scheduling is deterministic and fair', () => { const run = () => { const s = createScheduler([1,2,3,4,5]), r = new SeededRng('same'), out = []; for (let t=0;t<40;t++) { const id=nextSpeaker(s,t,r); out.push(id); recordSpeaker(s,id,t,5); } return {out,s}; }; const a=run(), b=run(); assert.deepEqual(a.out,b.out); assert.ok(Math.max(...Object.values(a.s.counts))-Math.min(...Object.values(a.s.counts)) <= 4); assert.ok(a.out.every((x,i) => i===0 || x!==a.out[i-1])); });
test('contribution IDs are stable', () => assert.equal(contributionId(3,1,'segment1',16), 'T04-I02-S1-C017'));
test('memory packet never leaks unassigned topics and is bounded', () => { const s=state(); s.topicMemories[1]={...emptyTopicMemory(1,'secret'), summary:'SECRET'}; s.topicMemories[2]={...emptyTopicMemory(2,'allowed'), summary:'ALLOWED'}; const relevant=relevantCrossTopicMemories(s,1,0); assert.deepEqual(relevant.map(x=>x.topicId),[2]); const packet=buildMemoryPacket(s,1,0); assert.ok(packet.includes('ALLOWED')); assert.ok(!packet.includes('SECRET')); assert.ok(packet.length <= s.configuration.memoryTokenBudget*4); });
test('bootstrap has deterministic field order', () => { const b=buildBootstrap(state(),1,0,0,'participant','explore','SI'); assert.ok(b.indexOf('# Opening question') < b.indexOf('# Current Statement')); assert.ok(b.indexOf('# Current Statement') < b.indexOf('# Your role')); });
test('structured extraction validates shape', () => { const value={publicSummary:'s',agreements:[],disagreements:[],minorityPositions:[],openQuestions:[],proposals:[],claims:[],participantUpdates:[]}; assert.deepEqual(parseExtraction('```json\n'+JSON.stringify(value)+'\n```'),value); assert.throws(()=>parseExtraction('{}')); });
test('atomic checkpoint and v1 migration', () => { const dir=mkdtempSync(join(tmpdir(),'syntegration-')), path=join(dir,'x.json'); atomicWrite(path,'{"ok":true}'); assert.equal(JSON.parse(readFileSync(path,'utf8')).ok,true); const migrated=migrateCheckpoint({runId:'r',triggerQuestion:'q',phase:'old',convos:[{index:2,iteration:0,si:'x',summary:'old summary'}]}); assert.equal(migrated.schemaVersion,2); assert.equal(migrated.topicMemories[2].summary,'old summary'); });
