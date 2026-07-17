import { readFileSync } from 'node:fs';
import { metricReport, participationReport } from './metrics.ts';
import { migrateCheckpoint } from '../checkpoint.ts';
function trigrams(text: string) { const words=text.toLowerCase().match(/[a-z0-9]+/g)??[], out:string[]=[]; for(let i=0;i+2<words.length;i++)out.push(words.slice(i,i+3).join(' ')); return out; }
export function qualityReport(raw:any) { const state=migrateCheckpoint(raw); const contributions=state.convos.flatMap(c=>c.contributions??[]); const grams=contributions.flatMap((c:any)=>trigrams(c.text??'')); const unique=new Set(grams); const participation=participationReport(state), counts=Object.values(participation); const critiques=contributions.filter((c:any)=>c.phase==='critique'); const answered=new Set(contributions.filter((c:any)=>c.phase==='segment2').flatMap((c:any)=>c.respondsTo??[])); const claims=new Set(contributions.flatMap((c:any)=>[c.id,...(c.respondsTo??[])])); const memories=Object.values(state.topicMemories);
  return { repeatedPhraseRate:1-unique.size/Math.max(1,grams.length), lexicalDiversity:unique.size/Math.max(1,grams.length), distinctClaims:claims.size,
    minorityClaimsRetained:memories.reduce((n,m)=>n+m.minorityPositions.length,0), critiquesAnswered:critiques.filter((c:any)=>answered.has(c.id)).length, critiquesTotal:critiques.length,
    contributionBalance:counts.length?Math.max(...counts)-Math.min(...counts):0, inputTokensPerConversation:state.requestMetrics.reduce((n,m)=>n+m.inputTokens,0)/Math.max(1,state.convos.length),
    cacheHitRatio:metricReport(state.requestMetrics).totals.cacheHitRatio, maxContextPercent:Math.max(0,...state.requestMetrics.map(m=>m.contextPercent??0)), totalCost:state.requestMetrics.reduce((n,m)=>n+m.cost,0) };
}
if(process.argv[1]?.endsWith('quality.ts')&&process.argv[2]) { const current=qualityReport(JSON.parse(readFileSync(process.argv[2],'utf8'))); const baseline=process.argv[3]?qualityReport(JSON.parse(readFileSync(process.argv[3],'utf8'))):undefined; console.log(JSON.stringify(baseline?{current,baseline}:current,null,2)); }
