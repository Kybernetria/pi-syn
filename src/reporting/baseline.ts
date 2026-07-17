import { readFileSync } from 'node:fs';
function words(s: string) { return new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []); }
function similarity(a: string, b: string) { const aa = words(a), bb = words(b); const both = [...aa].filter(x => bb.has(x)).length; return both / Math.max(1, new Set([...aa, ...bb]).size); }
export function analyzeCheckpoint(raw: any) {
  const convos = raw.convos ?? [];
  const contributions = convos.flatMap((c: any) => c.contributions ?? parseLegacy(c));
  const participation: Record<string, number> = {};
  for (const c of contributions) participation[c.speakerId] = (participation[c.speakerId] ?? 0) + 1;
  const summaryLengths = convos.map((c: any) => (c.summary ?? '').length / 4);
  const similarities: number[] = [];
  for (let i = 0; i < convos.length; i++) for (let j = i + 1; j < convos.length; j++) if (convos[i].index !== convos[j].index) similarities.push(similarity(convos[i].summary ?? '', convos[j].summary ?? ''));
  return { conversations: convos.length, repeatedPromptHistoryEstimateChars: convos.reduce((n: number, c: any, i: number) => n + i * ((c.summary ?? '').length), 0), participation,
    participationSpread: Object.keys(participation).length ? Math.max(...Object.values(participation)) - Math.min(...Object.values(participation)) : 0,
    summaryTokens: { min: summaryLengths.length ? Math.min(...summaryLengths) : 0, max: summaryLengths.length ? Math.max(...summaryLengths) : 0, average: summaryLengths.reduce((a: number, b: number) => a + b, 0) / Math.max(1, summaryLengths.length) },
    crossTopicSummarySimilarity: similarities.reduce((a, b) => a + b, 0) / Math.max(1, similarities.length), contextGrowthEstimateTokens: convos.reduce((n: number, c: any) => n + ((c.summary ?? c.seg1 ?? '').length / 4), 0) };
}
function parseLegacy(c: any) { return ['seg1','critique','seg2'].flatMap(k => [...String(c[k] ?? '').matchAll(/#(\d+):/g)].map(m => ({ speakerId: Number(m[1]) }))); }
if (process.argv[1]?.endsWith('baseline.ts') && process.argv[2]) console.log(JSON.stringify(analyzeCheckpoint(JSON.parse(readFileSync(process.argv[2], 'utf8'))), null, 2));
