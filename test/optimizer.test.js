import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeOptimizer } from '../hill.js';
import { maximumWeightMatching, optimizer, optimizeAssignments, validateGeometricAssignment } from '../optimizer.js';

test('Hungarian matching finds the exact one-person-per-edge maximum', () => {
  const result=maximumWeightMatching([[1,10,2],[9,2,1],[2,3,8]]);
  assert.deepEqual(result.personToEdge,[1,0,2]); assert.equal(result.score,27);
});

test('coupled optimizer is seeded and preserves geometric critic constraints', async () => {
  const scores=Array.from({length:30},(_,person)=>Array.from({length:12},(_,topic)=>1+((person*7+topic*3)%10)));
  const a=optimizeAssignments(scores,{seed:'fixed',iterations:250,restarts:2});
  const b=optimizeAssignments(scores,{seed:'fixed',iterations:250,restarts:2});
  assert.deepEqual(a.bestTopics,b.bestTopics); assert.deepEqual(a.bestStruts,b.bestStruts); assert.equal(validateGeometricAssignment(a.bestStruts),true);
  const rows=await optimizer(scores,{seed:'fixed',iterations:50,restarts:1});
  const {schedule,topicParticipants}=decodeOptimizer(rows);
  for(const topic of topicParticipants){ assert.equal(topic.participants.length,5); assert.equal(topic.critics.length,5); }
  for(const [left,right] of schedule){ const aRoles=new Set([...topicParticipants[left].participants,...topicParticipants[left].critics]); const bRoles=new Set([...topicParticipants[right].participants,...topicParticipants[right].critics]); assert.equal([...aRoles].some(id=>bRoles.has(id)),false); }
});
