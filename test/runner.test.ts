import test from 'node:test';
import assert from 'node:assert/strict';
import { runConversation, type ConversationRequester } from '../src/conversation/runner.ts';
import { DEFAULT_CONFIG, type RunState } from '../src/state.ts';

class FakeRequester implements ConversationRequester {
  calls = 0; disposed: string[] = []; prompts: Array<{ prompt: string; options: any }> = []; failAt?: number; malformedSummary: boolean;
  constructor(failAt?: number, malformedSummary = false) { this.failAt = failAt; this.malformedSummary = malformedSummary; }
  async request(prompt: string, options: any) { this.calls++; this.prompts.push({ prompt, options }); if (this.calls === this.failAt) throw new Error('planned failure');
    if (options.purpose === 'memory-update') { if (this.malformedSummary) { this.malformedSummary = false; return 'bad json'; } return summary(); }
    if (options.purpose === 'validation-repair') return summary();
    if (options.purpose === 'critic-turn') return 'This challenges the assigned claim.';
    return 'A concise participant contribution. 5';
  }
  async disposePrefix(prefix: string) { this.disposed.push(prefix); }
}
function summary() { return JSON.stringify({ publicSummary:'bounded summary', agreements:[], disagreements:[], minorityPositions:[{id:'M1',text:'minority',speakerIds:[0],sourceContributionIds:[]}], openQuestions:[], proposals:[], claims:[], participantUpdates:[] }); }
function makeState(): RunState { return { schemaVersion:2, runId:'r',triggerQuestion:'Q',phase:'scheduled',biosHash:'h',modelIdentity:'fake/m',configuration:{...DEFAULT_CONFIG,iterations:1,segment1Turns:5,critiqueTurns:5,segment2Turns:5,checkpointEveryTurns:1},rngState:'123',convos:[],topicMemories:{},participantTopicMemories:{},requestMetrics:[],counters:{retries:0,malformedOutputs:0,rollovers:0},sisForSign:Array.from({length:12},(_,i)=>`SI${i}`),top12:Array.from({length:12},(_,i)=>({key:i,tally:1})),schedule:[[0,1],[2,3],[4,5],[6,7],[8,9],[10,11]],topicParticipants:Array.from({length:12},()=>({participants:[0,1,2,3,4],critics:[5,6,7,8,9]}))}; }
const noop=async()=>{};

test('conversation uses IDs, distinct critique targets, memories, and repair', async()=>{ const state=makeState(), requester=new FakeRequester(undefined,true); await runConversation(0,0,0,{state,requester,bios:Array(10).fill('bio'),save:noop,emit:noop}); assert.equal(state.convos.length,1); const cs=state.convos[0].contributions; assert.equal(cs.length,15); assert.equal(new Set(cs.filter((x:any)=>x.phase==='critique').flatMap((x:any)=>x.respondsTo)).size,5); assert.equal(new Set(cs.filter((x:any)=>x.phase==='segment2').map((x:any)=>x.speakerId)).size,5); assert.equal(state.topicMemories[0].minorityPositions[0].text,'minority'); assert.ok(state.counters.malformedOutputs>=1); assert.equal(state.activeConversation,undefined); assert.ok(requester.disposed.length>0);
  const participantPrompts=requester.prompts.filter(x=>x.options.purpose==='participant-turn'); const bySession=Map.groupBy(participantPrompts,x=>x.options.sessionKey); for(const prompts of bySession.values()){ assert.match(prompts[0].prompt,/# Opening question/); for(const later of prompts.slice(1))assert.doesNotMatch(later.prompt,/# Opening question/); }
});

test('failure resumes without regenerating completed contributions', async()=>{ const state=makeState(), snapshots:any[]=[]; const save=async()=>snapshots.push(structuredClone(state)); await assert.rejects(runConversation(0,0,0,{state,requester:new FakeRequester(3),bios:Array(10).fill('bio'),save,emit:noop}),/planned failure/); const completed=state.activeConversation!.contributions.map(x=>x.id); assert.equal(completed.length,2); const resumed=new FakeRequester(); await runConversation(0,0,0,{state,requester:resumed,bios:Array(10).fill('bio'),save,emit:noop}); const ids=state.convos[0].contributions.map((x:any)=>x.id); assert.deepEqual(ids.slice(0,2),completed); assert.equal(new Set(ids).size,ids.length); const bootstrap=resumed.prompts[0].prompt; assert.match(bootstrap,/# Current Statement of Importance\n\nSI0/); assert.match(bootstrap,/# Durable transcript reconstructed after resume/); for (const id of completed) assert.ok(bootstrap.includes(id)); });

test('failure during summarization resumes at summarization', async()=>{ const state=makeState(); await assert.rejects(runConversation(0,0,0,{state,requester:new FakeRequester(16),bios:Array(10).fill('bio'),save:noop,emit:noop}),/planned failure/); assert.equal(state.activeConversation!.phase,'summarizing'); assert.equal(state.activeConversation!.contributions.length,15); const resumed=new FakeRequester(); await runConversation(0,0,0,{state,requester:resumed,bios:Array(10).fill('bio'),save:noop,emit:noop}); assert.equal(resumed.prompts.filter(x=>x.options.purpose==='participant-turn').length,0); assert.equal(state.convos.length,1); });
