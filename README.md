# pi-syn — AI Syntegration for Pi

* Synthetic (AI participants instead of humans)
* Synergy
* Tensegrity (tensile strength)

Node.js scripts for running a full syntegration from:

* Trigger question: e.g. How to best create a d/acc pop-up city that could exist permanently?
* 30 Character Bios

The flow goes through all the steps adapted from Stafford Beer's book, Beyond Dispute:

1. Each character generates 3 declarative draft statements of importance (questions are rejected)
2. Near-duplicate SIs are iteratively consolidated and verified; new distinct SIs are generated if needed so at least 12 remain
3. Participants conduct a resumable problem-jostle discussion about why they would or would not sign specific candidate SIs
4. After hearing the jostle, each character signs the SIs they find worthy of discussion
5. Each character votes on how interested they are in the top 12 SIs from the previous step
6. Selected topics are placed on the icosahedron through seeded layout search; for every proposed layout, exact maximum-weight matching assigns each person to one edge based only on interest in its two participant topics. Critic roles remain strictly geometric
7. All 12 conversations are run through 3 iterations for a total of 36 conversations

Each conversation consists of:

1. First segment: 25 responses from the 5 participants
2. Critique: 5 responses from the 5 critics
3. Second segment: 15 responses from the 5 participants to wrap up the conversation

Topic/person optimization is coupled: each proposed topic-to-node layout is evaluated with an exact one-person-per-edge assignment. Because participant and critic roles are derived from that edge, the optimizer validates that no person appears in both rooms of an opposite-node session. Critic-topic preference is deliberately not part of the objective.

Speaker selection is deterministic when a seed is supplied. The balanced scheduler combines expressed desire, waiting time, participation deficit, and seeded jitter. Every participant receives an initial turn before repeats, and the same speaker is never selected twice consecutively.

Contributions and claims have stable IDs. Critics target distinct first-segment claims, while the second segment explicitly responds to critiques and reserves its final turns for synthesis and unresolved disagreement.

## Installation

```
$ git clone git@github.com:kybernetria/pi-syn.git
$ cd pi-syn
$ npm install
$ vim .env
# Optional: GEMINI_API_KEY, GROQ_API_KEY, OPENAI_API_KEY vars
# Or run `pi` and `/login` to use Pi's built-in subscription auth.
# Pi will use your configured/default available model.
```

Configure the character bios in `bios.3.js`, start Pi from this repository, and run the project-local slash command:

```bash
$ pi
```

```text
/syntegrate
```

Pi will prompt for the opening question. You can also pass it inline:

```text
/syntegrate How to best create a d/acc pop-up city that could exist permanently?
/syntegrate --seed evaluation-1 How should we live sustainably?
/syntegrate --config syntegration.config.json How should we live sustainably?
/syntegrate --resume
/syntegrate --resume out/syntegration-....partial.json
```

Use `--allow-changed-inputs` only after deliberately reviewing a bios, model, or configuration mismatch on resume.

The extension streams live progress in the Pi UI and writes atomic JSON/Markdown checkpoints and final artifacts under `out/`. Active conversations checkpoint after every completed turn by default.

The process performs many, many AI requests and can take longer than 30 minutes to run completely.

AI calls are routed through Pi's SDK. Each topic iteration uses bounded participant and critic room sessions that receive one structured memory bootstrap and then only unseen contribution deltas. Rooms are disposed after memory extraction. Dedupe, combination, extraction, repair, and rollover work use isolated one-shot sessions, preventing cross-topic moderator contamination.

Topic memory, participant-topic memory, RNG state, active transcripts, seen-contribution state, usage/cache metrics, model identity, configuration, and hashes are durable. Resume reconstructs fresh in-memory rooms rather than relying on lost Pi sessions. Legacy checkpoints are migrated to schema v2 while retaining a v1 backup.

`npm start -- "Opening question"` and `/syntegrate` both call the canonical TypeScript orchestrator in `src/syntegration.ts`.

## Configuration and reports

See `syntegration.config.json` for all options. Useful commands:

```bash
npm test
npm run baseline -- out/legacy-checkpoint.partial.json
npm run quality -- out/new.json out/legacy.json
npm start -- --seed evaluation-1 "How should we...?"
npm start -- --resume out/syntegration-....partial.json
```

Final Markdown includes token/cost totals, cache hit ratios, context maxima, compactions, retries, summary sizes, and participation. The baseline command estimates repeated history, participation imbalance, summary growth, cross-topic similarity, and context growth for old checkpoints.


