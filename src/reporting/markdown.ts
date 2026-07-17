import type { RunState } from '../state.ts';
import { metricReport, qualityTelemetry } from './metrics.ts';
export function renderMarkdown(result: RunState) {
  const top = result.top12?.map((x, i) => `${i + 1}. ${result.sisForSign?.[x.key]} (${x.tally} signatures)`).join('\n') ?? '_Not selected yet._';
  const conversations = result.convos.length ? result.convos.map(c => `### Iteration ${c.iteration + 1}, Topic ${c.index + 1}\n\n**SI:** ${c.si}\n\n**Summary:** ${c.summary ?? ''}\n\n#### Segment 1\n\n${c.seg1}\n\n#### Critique\n\n${c.critique}\n\n#### Segment 2\n\n${c.seg2}`).join('\n\n') : '_No conversations completed yet._';
  const metrics = metricReport(result.requestMetrics);
  return `# Syntegration\n\n**Phase:** ${result.phase}\n\n## Opening Question\n\n${result.triggerQuestion}\n\n## Top Statements\n\n${top}\n\n## Conversations\n\n${conversations}\n\n## Metrics\n\n\`\`\`json\n${JSON.stringify({ ...metrics, quality: qualityTelemetry(result), counters: result.counters }, null, 2)}\n\`\`\`\n`;
}
