// Icosahedral topic/person optimizer.
//
// A person is assigned to exactly one geometric edge. The edge endpoints are
// that person's two participant topics; the edge's critic-role mapping supplies
// their two critic topics. Critic roles are never optimized independently.

export const EDGES = [
  [0,1], [0,2], [0,3], [0,4], [0,5],
  [1,2], [2,3], [3,4], [4,5], [5,1],
  [1,6], [1,7], [2,7], [2,8], [3,8],
  [3,9], [4,9], [4,10], [5,10], [5,6],
  [6,7], [7,8], [8,9], [9,10], [10,6],
  [6,11], [7,11], [8,11], [9,11], [10,11],
];

const NODE_COLORS = [
  'White', 'Red', 'Orange', 'Purple', 'Light Blue', 'Green',
  'Brown', 'Yellow', 'Gold', 'Dark Blue', 'Silver', 'Black',
];

const CRITIC_ROLES_INPUT = {
  '0,1':[8,10], '0,2':[9,6], '0,3':[10,7], '0,4':[8,6], '0,5':[7,9],
  '1,2':[4,11], '2,3':[5,11], '3,4':[1,11], '4,5':[2,11], '5,1':[3,11],
  '1,6':[4,8], '2,7':[5,9], '3,8':[1,10], '4,9':[2,6], '5,10':[3,7],
  '6,7':[0,9], '7,8':[0,10], '8,9':[0,6], '9,10':[0,7], '10,6':[0,8],
  '6,11':[2,4], '7,11':[3,5], '8,11':[1,4], '9,11':[5,2], '10,11':[3,1],
  '1,7':[3,10], '2,8':[6,4], '3,9':[5,7], '4,10':[8,1], '5,6':[9,2],
};

const edgeKey = (a, b) => a < b ? `${a},${b}` : `${b},${a}`;
export const CRITIC_ROLES = Object.fromEntries(Object.entries(CRITIC_ROLES_INPUT).map(([key, value]) => {
  const [a,b] = key.split(',').map(Number); return [edgeKey(a,b), value];
}));
const OPPOSITE_NODE_PAIRS = [[0,11],[1,9],[2,10],[3,6],[4,7],[5,8]];

export function computeScore(vote1, vote2) {
  return (100 - (10 - vote1) ** 2) + (100 - (10 - vote2) ** 2);
}

class SeededRng {
  constructor(seed) { this.value = hashSeed(seed); }
  next() { this.value = (Math.imul(1664525, this.value) + 1013904223) >>> 0; return this.value / 0x100000000; }
  int(max) { return Math.floor(this.next() * max); }
  shuffle(values) { for (let i=values.length-1;i>0;i--) { const j=this.int(i+1); [values[i],values[j]]=[values[j],values[i]]; } return values; }
}
function hashSeed(seed) { let h=2166136261; for (const c of String(seed)) { h^=c.charCodeAt(0); h=Math.imul(h,16777619); } return h>>>0; }

// Maximum-weight perfect bipartite matching. Rows are people and columns are
// geometric edges. This is the Hungarian algorithm, O(n^3).
export function maximumWeightMatching(weights) {
  const n = weights.length;
  if (!n || weights.some(row => row.length !== n)) throw new Error('Matching matrix must be non-empty and square.');
  const u=new Float64Array(n+1), v=new Float64Array(n+1);
  const p=new Int32Array(n+1), way=new Int32Array(n+1);
  for (let i=1;i<=n;i++) {
    p[0]=i; let j0=0; const minv=new Float64Array(n+1); minv.fill(Infinity); const used=new Uint8Array(n+1);
    do {
      used[j0]=1; const i0=p[j0]; let delta=Infinity, j1=0;
      for (let j=1;j<=n;j++) if (!used[j]) {
        const cur=-weights[i0-1][j-1]-u[i0]-v[j];
        if (cur<minv[j]) { minv[j]=cur; way[j]=j0; }
        if (minv[j]<delta) { delta=minv[j]; j1=j; }
      }
      for (let j=0;j<=n;j++) { if (used[j]) { u[p[j]]+=delta; v[j]-=delta; } else minv[j]-=delta; }
      j0=j1;
    } while (p[j0]!==0);
    do { const j1=way[j0]; p[j0]=p[j1]; j0=j1; } while (j0!==0);
  }
  const personToEdge=new Array(n);
  for (let edge=1;edge<=n;edge++) personToEdge[p[edge]-1]=edge-1;
  const score=personToEdge.reduce((sum,edge,person)=>sum+weights[person][edge],0);
  return { personToEdge, score };
}

function solvePeopleForTopics(participantScores, topics) {
  const weights=participantScores.map(scores => EDGES.map(([u,v]) => computeScore(scores[topics[u]], scores[topics[v]])));
  const {personToEdge,score}=maximumWeightMatching(weights);
  const edgeToPerson=new Array(EDGES.length);
  personToEdge.forEach((edge,person)=>{ edgeToPerson[edge]=person; });
  return {bestStruts:edgeToPerson,bestScore:score};
}

function validateInputs(scores) {
  if (!Array.isArray(scores) || scores.length!==30) throw new Error(`Optimizer requires exactly 30 participants; received ${scores?.length ?? 0}.`);
  for (let p=0;p<scores.length;p++) if (!Array.isArray(scores[p]) || scores[p].length!==12 || scores[p].some(v=>!Number.isFinite(v) || v<1 || v>10)) throw new Error(`Participant ${p+1} must have exactly 12 scores from 1 to 10.`);
}

// Verifies that edge-derived participant and critic roles never collide across
// an opposite-node session pair. It intentionally knows nothing about interest
// in critic topics: critic eligibility is geometric, not preference-based.
export function validateGeometricAssignment(edgeToPerson) {
  if (edgeToPerson.length!==EDGES.length || new Set(edgeToPerson).size!==EDGES.length) throw new Error('Every person must occupy exactly one unique edge.');
  for (let edge=0;edge<EDGES.length;edge++) {
    const [u,v]=EDGES[edge], critics=CRITIC_ROLES[edgeKey(u,v)];
    if (!critics || critics.length!==2) throw new Error(`Missing geometric critic roles for edge ${u},${v}.`);
    const roles=new Set([u,v,...critics]);
    for (const [a,b] of OPPOSITE_NODE_PAIRS) if (roles.has(a)&&roles.has(b)) throw new Error(`Geometry conflict for person ${edgeToPerson[edge]+1}: nodes ${a} and ${b} run concurrently.`);
  }
  return true;
}

export function optimizeAssignments(participantScores, options={}) {
  validateInputs(participantScores);
  const seed=options.seed ?? 'syntegration';
  const restarts=Math.max(1,Math.floor(options.restarts ?? 4));
  const totalIterations=Math.max(restarts,Math.floor(options.iterations ?? 12000));
  const iterationsPerRestart=Math.ceil(totalIterations/restarts);
  const rng=new SeededRng(seed), cache=new Map();
  const evaluate=(topics)=>{
    const key=topics.join(','); let result=cache.get(key);
    if (!result) { result={...solvePeopleForTopics(participantScores,topics),bestTopics:[...topics]}; cache.set(key,result); }
    return result;
  };
  let globalBest;
  for (let restart=0;restart<restarts;restart++) {
    let topics=restart===0 ? Array.from({length:12},(_,i)=>i) : rng.shuffle(Array.from({length:12},(_,i)=>i));
    let current=evaluate(topics);
    if (!globalBest || current.bestScore>globalBest.bestScore) globalBest={...current,bestTopics:[...topics]};
    for (let iteration=0;iteration<iterationsPerRestart;iteration++) {
      const candidate=[...topics];
      if (rng.next()<0.12) { const a=rng.int(12); let b=rng.int(11); if (b>=a)b++; let c=rng.int(10); const excluded=[a,b].sort((x,y)=>x-y); for (const x of excluded) if (c>=x)c++; [candidate[a],candidate[b],candidate[c]]=[candidate[c],candidate[a],candidate[b]]; }
      else { const a=rng.int(12); let b=rng.int(11); if (b>=a)b++; [candidate[a],candidate[b]]=[candidate[b],candidate[a]]; }
      const proposed=evaluate(candidate), progress=iteration/Math.max(1,iterationsPerRestart-1);
      const temperature=40*Math.pow(0.15/40,progress), delta=proposed.bestScore-current.bestScore;
      if (delta>=0 || rng.next()<Math.exp(delta/temperature)) { topics=candidate; current=proposed; }
      if (proposed.bestScore>globalBest.bestScore) globalBest={...proposed,bestTopics:[...candidate]};
    }
  }
  validateGeometricAssignment(globalBest.bestStruts);
  return {...globalBest,evaluatedLayouts:cache.size};
}

export async function optimizer(participantsData, options={}) {
  console.log(`\nOptimizing coupled topic placement and person assignment (${options.iterations ?? 12000} seeded layout evaluations)...`);
  const {bestTopics,bestStruts,bestScore,evaluatedLayouts}=optimizeAssignments(participantsData,options);
  console.log(`Optimization complete. Score: ${Math.floor(bestScore)}; unique layouts evaluated: ${evaluatedLayouts}.`);
  const topicLabels=Array.from({length:12},(_,i)=>String.fromCharCode(65+i));
  return EDGES.map(([node1,node2],edgeIndex)=>{
    const personIndex=bestStruts[edgeIndex], critics=CRITIC_ROLES[edgeKey(node1,node2)];
    const topic1=bestTopics[node1], topic2=bestTopics[node2], vote1=participantsData[personIndex][topic1], vote2=participantsData[personIndex][topic2];
    return {
      Participant:personIndex+1,
      ColorPair:`${NODE_COLORS[node1]}-${NODE_COLORS[node2]}`,
      Topic1:topicLabels[topic1], Topic2:topicLabels[topic2],
      Critic1:NODE_COLORS[critics[0]], Critic2:NODE_COLORS[critics[1]],
      Vote1:vote1, Vote2:vote2, Score:computeScore(vote1,vote2), LowScore:vote1<6||vote2<6,
    };
  });
}
