import { readFileSync } from 'node:fs';
import { bios } from './bios.3.js';
import { runSyntegration } from './src/syntegration.ts';

const args = process.argv.slice(2);
const take = flag => { const i = args.indexOf(flag); if (i < 0) return undefined; const value = args[i + 1]; args.splice(i, value && !value.startsWith('--') ? 2 : 1); return value ?? true; };
const resumePath = take('--resume');
const configPath = take('--config');
const seed = take('--seed');
const allowChangedInputs = Boolean(take('--allow-changed-inputs'));
const config = configPath ? JSON.parse(readFileSync(String(configPath), 'utf8')) : {};
if (seed && seed !== true) config.seed = seed;
const resumed = typeof resumePath === 'string' ? JSON.parse(readFileSync(resumePath, 'utf8')) : undefined;
const triggerQuestion = resumed?.triggerQuestion ?? (args.join(' ').trim() || process.env.SYNTEGRATION_QUESTION);
if (!triggerQuestion) throw new Error('Provide an opening question, e.g. npm start -- "How should we...?", or --resume <checkpoint>.');
const result = await runSyntegration({ triggerQuestion, bios, resumePath: typeof resumePath === 'string' ? resumePath : undefined, config, allowChangedInputs,
  onProgress: event => console.log(`[${event.type}] ${event.text}`) });
console.log(`Complete: ${result.mdPath}`);
