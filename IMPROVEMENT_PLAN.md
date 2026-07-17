# Syntegration AI Improvement Plan

## Objectives

1. Bound every agent's context.
2. Preserve useful participant memory without replaying entire histories.
3. Keep prompt-cache prefixes stable.
4. Make interrupted runs safely resumable.
5. Improve conversational balance, disagreement, and synthesis.
6. Prevent cross-topic contamination by moderator sessions.
7. Add enough telemetry to measure whether changes actually help.

## Target Architecture

Use three distinct forms of state.

### 1. Durable run state

Persist the following in checkpoints:

- Opening question and selected Statements of Importance (SIs)
- Schedule and participant assignments
- Full completed transcripts
- Structured topic memories
- Participant-specific memories
- Active conversation state
- Random-number-generator state
- Usage and cache metrics

This durable state is the source of truth for recovery.

### 2. Bounded topic-room sessions

Create fresh Pi sessions for each character participating in a particular topic iteration:

```text
(character, topic, iteration, role)
```

A room session receives one bootstrap memory packet and then only new contributions. Dispose all room sessions when the discussion finishes.

### 3. Isolated one-shot sessions

Use fresh sessions for:

- Duplicate detection
- Combining SIs
- Conversation summarization
- Memory extraction
- Validation or repair calls

These tasks must not share the existing global moderator context.

---

## Phase 1: Establish a Baseline

### 1.1 Add run and request metrics

Record the following for every AI request:

```ts
type RequestMetric = {
  requestId: string;
  timestamp: string;
  purpose:
    | 'generate-si'
    | 'sign-si'
    | 'score-si'
    | 'dedupe'
    | 'combine-si'
    | 'participant-turn'
    | 'critic-turn'
    | 'conversation-summary'
    | 'memory-update';
  sessionKey: string;
  characterId?: number;
  topicId?: number;
  iteration?: number;
  phase?: string;
  turn?: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  contextTokens?: number;
  contextWindow?: number;
  contextPercent?: number;
  compactionCount: number;
};
```

Collect metrics using `session.getSessionStats()` and assistant usage data.

#### Derived reports

At the end of a run, report:

- Total tokens and cost by purpose
- Cache hit ratio
- Cache writes per session
- Maximum context use per session
- Number of automatic compactions
- Requests and cost per conversation
- Contributions per participant
- Summary sizes
- Retry and malformed-output counts

### 1.2 Add baseline analysis

Create a small report generator for existing checkpoints. It should identify:

- Repeated prompt-history size
- Participation imbalance
- Summary-length growth
- Similarity between topic summaries
- Context-growth estimates

This enables direct comparison before and after the refactor.

### 1.3 Correct output-token handling

`maxOutputTokens` is currently ignored in `src/syntegration.ts`.

Refactor session creation so each purpose receives a model configuration with an appropriate output cap:

- SI scoring: 100 tokens
- Participant turns: 250 tokens
- SI generation: 500 tokens
- Topic summary: 1,000-1,500 tokens
- Memory extraction: 1,000-1,500 tokens

Because room sessions have a single purpose, they can use a fixed capped model configuration for their lifetime.

#### Acceptance criteria

- No request silently ignores its configured output limit.
- Metrics are written into checkpoints.
- Existing syntegration behavior remains available for comparison.

---

## Phase 2: Split the Orchestration into Components

The current `src/syntegration.ts` contains session management, prompts, conversation logic, checkpointing, parsing, and rendering. Split it gradually:

```text
src/
  syntegration.ts                 Main orchestration
  state.ts                        Run-state types and migration
  checkpoint.ts                   Atomic persistence and recovery
  ai/
    requester.ts                  Pi session creation and request metrics
    session-pool.ts               Room lifecycle and disposal
  context/
    memory.ts                     Topic and participant memory
    bootstrap.ts                  Room bootstrap construction
  conversation/
    runner.ts                     Segment orchestration
    scheduler.ts                  Speaker selection
    claims.ts                     Claim and contribution IDs
  prompts/
    preparation.ts                SI generation/signing/scoring
    conversation.ts               Participant and critic prompts
    summarization.ts              Structured summaries
  reporting/
    markdown.ts
    metrics.ts
```

Avoid a large one-time rewrite. Extract modules while preserving behavior.

### Legacy cleanup

`index.js` and `ai.js` duplicate much of the active TypeScript implementation. Eventually:

- Make `index.js` a small wrapper around `runSyntegration()`, or
- Mark the old path deprecated and remove the duplicated orchestration.

#### Acceptance criteria

- There is one canonical implementation of conversations.
- `npm start` and `/syntegrate` use the same orchestration code.
- Prompt construction can be unit-tested without a model.

---

## Phase 3: Introduce Structured Memory

### 3.1 Topic memory

Maintain one rolling memory per topic:

```ts
type TopicMemory = {
  topicId: number;
  si: string;
  throughIteration: number;
  summary: string;
  agreements: MemoryPoint[];
  disagreements: MemoryPoint[];
  minorityPositions: MemoryPoint[];
  openQuestions: MemoryPoint[];
  proposals: MemoryPoint[];
  claims: ClaimMemory[];
  iterationDeltas: IterationDelta[];
};

type MemoryPoint = {
  id: string;
  text: string;
  speakerIds: number[];
  sourceContributionIds: string[];
};
```

The active context uses the rolling fields. `iterationDeltas` remain archived in the checkpoint but do not all need to be sent to agents.

### 3.2 Participant-topic memory

Preserve what an individual participant argued:

```ts
type ParticipantTopicMemory = {
  characterId: number;
  topicId: number;
  roleHistory: Array<'participant' | 'critic'>;
  position: string;
  importantClaims: string[];
  challengedClaims: string[];
  changesOfMind: string[];
  unresolvedConcerns: string[];
  lastUpdatedIteration: number;
};
```

This prevents a fresh agent from forgetting its own prior position.

### 3.3 Memory extraction

At the end of each conversation, use one fresh summarizer session to produce:

- Public topic summary
- Structured agreements and disagreements
- Minority positions
- Open questions
- Claims and their status
- Participant-specific updates

Validate the returned structure. Retry once with a repair prompt if malformed.

Do not use the same moderator session for multiple conversations.

### 3.4 Bounded memory policy

For a new room, include:

1. The current topic's rolling memory.
2. The current character's memory for this topic.
3. Short rolling memories from other assigned topics the character has attended.
4. At most the latest iteration delta for the current topic.

Do not include every prior conversation summary independently.

#### Suggested budgets

- Topic rolling summary: 400-700 tokens
- Participant-topic memory: 100-200 tokens
- Each cross-topic memory: 150-250 tokens
- Total room bootstrap target: below 2,500 tokens

#### Acceptance criteria

- Active memory size is bounded independently of iteration count.
- Minority positions survive memory updates.
- Participant attribution is retained.
- An agent never receives information from an unassigned topic.

---

## Phase 4: Replace Persistent Character Sessions with Topic Rooms

### 4.1 Room lifecycle

For each conversation:

1. Create five participant sessions.
2. Bootstrap each session once.
3. Send only unseen contributions during segment 1.
4. Create five critic sessions when critique begins.
5. Give each critic the bootstrap packet plus the relevant claim material.
6. Send each participant the critique once when segment 2 begins.
7. Continue with contribution deltas only.
8. Dispose all ten sessions after memory extraction.

Example session key:

```text
room:<runId>:topic-4:iteration-2:character-12:participant
```

### 4.2 Bootstrap packet

The first message should have a stable structure:

```text
Opening question
Current Statement of Importance
Your role
Conversation protocol
Current topic memory
Your prior position
Relevant memories from other attended topics
Current phase objective
```

Character bio and permanent behavior rules remain in the system prompt.

### 4.3 Delta prompts

Subsequent prompts should contain only:

```text
New contributions since your last turn
Specific conversational function
Response format
```

Remove repeated calls to `convoHistory()` from each turn.

Segment 2 must not resend segment 1 and critique on every response. Send them once—or preferably send a structured critique digest once—and then use deltas.

### 4.4 Context thresholds

Track room context after every request:

- **Soft warning:** 50% of context window
- **Rollover threshold:** 65%
- **Emergency threshold:** 80%

Normal rooms should finish well below the soft warning. If rollover is necessary:

1. Produce a domain-specific room summary.
2. Dispose the old session.
3. Create a fresh room session from the summary.
4. Continue at the same turn.

Keep Pi auto-compaction enabled only as a final safety mechanism.

#### Acceptance criteria

- No session spans unrelated topics.
- No completed room depends on Pi's generic compaction.
- A participant receives each contribution at most once.
- Room context remains bounded through all three iterations.

---

## Phase 5: Improve Interaction Quality

### 5.1 Add contribution and claim IDs

Every contribution gets a stable ID:

```text
T04-I02-S1-C017
```

Store contributions using a structured type:

```ts
type Contribution = {
  id: string;
  topicId: number;
  iteration: number;
  phase: 'segment1' | 'critique' | 'segment2';
  turn: number;
  speakerId: number;
  role: 'participant' | 'critic';
  text: string;
  desire?: number;
  respondsTo: string[];
  conversationalFunction?: string;
};
```

Agents should reference claim or contribution IDs when challenging a specific point.

### 5.2 Replace pure desire-based scheduling

Use a composite score:

```text
45% expressed desire
30% waiting time
20% participation deficit
 5% seeded random jitter
```

Apply these rules:

- Everyone speaks once before anyone speaks a third time.
- Do not select the same speaker twice in succession.
- Clamp desire to 0-9.
- Missing or malformed desire defaults to 5.
- Apply a soft contribution ceiling.
- Use a seeded RNG so resumed runs preserve speaker order.

For 40 participant turns across five participants, target approximately 6-10 contributions per participant.

### 5.3 Rotate conversational functions

Assign functions instead of repeatedly asking everyone to be critical:

- Frame the issue
- Propose a mechanism
- Test feasibility
- Identify an assumption
- Give a counterexample
- Defend a minority view
- Connect two claims
- Identify consequences
- Clarify a disagreement
- Synthesize without forcing consensus

### 5.4 Improve critique

Before critique:

1. Extract the main claims from segment 1.
2. Assign critics different claims or failure modes.
3. Ask each critic to identify exactly what they challenge.
4. Store `respondsTo` references.

In segment 2:

- Ensure each major critique receives at least one participant response.
- Reserve the final five turns for synthesis, unresolved disagreement, and next questions.

#### Acceptance criteria

- Every participant contributes in both participant segments when assigned.
- Critics cover distinct claims.
- Segment 2 visibly responds to critique.
- The summary preserves disagreement rather than reporting false consensus.

---

## Phase 6: Make Checkpoints Fully Resumable

### 6.1 Version the checkpoint format

Add:

```ts
schemaVersion: 2
```

Include:

- `topicMemories`
- `participantTopicMemories`
- `activeConversation`
- `requestMetrics`
- `rngState`
- `biosHash`
- `modelIdentity`
- `configuration`

### 6.2 Checkpoint active conversations

Persist after every successful contribution, not only after the entire conversation:

```ts
type ActiveConversationState = {
  topicId: number;
  iteration: number;
  sessionIndex: number;
  polarity: number;
  phase: 'segment1' | 'critique' | 'segment2' | 'summarizing';
  nextTurn: number;
  contributions: Contribution[];
  speakerState: SpeakerSchedulerState;
  seenContributionIdsByCharacter: Record<number, string[]>;
  rngState: string;
};
```

On resume, reconstruct fresh room sessions from:

- Durable memory
- Active transcript
- Seen-contribution state

Do not attempt to serialize in-memory Pi sessions.

### 6.3 Atomic checkpoint writes

Replace direct writes with:

1. Write to a temporary file.
2. Flush and close it.
3. Rename it over the checkpoint.

This avoids corrupting a checkpoint if the process stops during a write.

### 6.4 Resume validation

Before resuming, verify:

- Bio count and bio hash
- Opening question
- Model identity or explicit model-change approval
- Schedule consistency
- Memory schema version

If bios changed, require an explicit override rather than silently changing characters mid-run.

### 6.5 Old-checkpoint migration

Support current checkpoints by deriving initial topic memory from existing summaries.

Participant-specific memory can be reconstructed from labeled transcripts where possible. Preserve the original checkpoint and write a migrated copy.

#### Acceptance criteria

- Interrupting after any turn loses at most an in-flight request.
- Resume continues at the same topic, phase, and next speaker.
- Completed contributions are not regenerated.
- A resumed run does not depend on lost in-memory context.

---

## Phase 7: Prompt-Cache Management

### 7.1 Stable prefixes

To preserve provider prompt caching:

- Keep system prompts stable.
- Do not repeat bios in user messages.
- Bootstrap a room exactly once.
- Append messages without editing previous content.
- Keep formatting and field order deterministic.
- Avoid timestamps or random data in cached prefixes.
- Do not compact mid-room under normal conditions.

### 7.2 Cache retention

Test both:

```bash
PI_CACHE_RETENTION=short
PI_CACHE_RETENTION=long
```

Use long retention only if metrics show that sessions are reused after gaps long enough to justify the additional cache-write cost.

The topic-room design should already produce good short-cache locality because active participant sessions are used repeatedly during one discussion.

### 7.3 Cache diagnostics

Calculate:

```text
cache hit ratio =
cacheRead / (input + cacheRead + cacheWrite)
```

Report it:

- Per room
- Per character
- Per provider/model
- Per request purpose
- Before and after any rollover or compaction

#### Acceptance criteria

- Stable-prefix tests show no prefix mutation within a room.
- No unexplained cache reset occurs mid-room.
- Cache policy is selected from measured cost rather than assumption.

---

## Phase 8: Testing

### Unit tests

Cover:

- Desire parsing and clamping
- Speaker-scheduler fairness
- Deterministic seeded scheduling
- Memory-packet construction
- Information-boundary filtering
- Structured-summary validation
- Checkpoint migration
- Atomic checkpoint behavior
- Resume positioning
- Contribution-ID generation
- Output parsing and repair
- Cache-prefix stability

### Integration tests with a fake model

Implement a deterministic fake model that can:

- Return valid responses
- Return malformed desire scores
- Return malformed JSON once and then repair it
- Simulate context overflow
- Simulate retries
- Emit fake cache metrics
- Fail at an exact request number

Test:

1. A complete small syntegration.
2. Failure and resume in every phase.
3. Failure after a participant turn.
4. Failure during summarization.
5. Room rollover.
6. Old-checkpoint migration.

### Quality evaluation

Use a small fixed fixture and compare old versus new behavior:

- Repeated phrase rate
- Semantic diversity
- Number of distinct claims
- Minority claims retained in summary
- Critiques answered in segment 2
- Contribution balance
- Input tokens per conversation
- Cache hit ratio
- Maximum context percentage
- Total cost

---

## Phase 9: Configuration and UX

Add configurable options:

```ts
type SyntegrationConfig = {
  iterations: number;
  segment1Turns: number;
  critiqueTurns: number;
  segment2Turns: number;
  contextSoftLimitPercent: number;
  contextRolloverPercent: number;
  memoryTokenBudget: number;
  crossTopicMemoryBudget: number;
  schedulerMode: 'legacy-desire' | 'balanced';
  checkpointEveryTurns: number;
  concurrency: number;
  cacheRetention?: 'short' | 'long';
  seed?: string;
};
```

Extend the command incrementally:

```text
/syntegrate --seed test-1 Opening question
/syntegrate --resume
/syntegrate --config syntegration.config.json
```

Display in the Pi widget:

- Current topic, iteration, and phase
- Turn count
- Requests and cost
- Context percentage
- Cache hit rate
- Last checkpoint time

---

## Recommended Delivery Sequence

### PR 1: Metrics and correctness

- Add tests and a fake requester.
- Capture usage and cache metrics.
- Enforce output caps.
- Add seeded randomness.
- Hash bios and configuration.

### PR 2: Moderator isolation

- Replace the shared moderator session.
- Add one-shot request sessions.
- Add structured-summary validation.
- Prevent cross-topic summary contamination.

### PR 3: Topic memory

- Add topic and participant memory schemas.
- Generate structured memory.
- Migrate old checkpoints.

### PR 4: Topic-room sessions

- Replace persistent character sessions.
- Bootstrap once.
- Send contribution deltas only.
- Add context limits and rollover.

### PR 5: Conversation quality

- Add contribution and claim IDs.
- Add the balanced scheduler.
- Add conversational functions.
- Add targeted critique and response coverage.

### PR 6: Full recovery

- Add per-turn atomic checkpoints.
- Add active-conversation recovery.
- Add deterministic resume tests.

### PR 7: Cleanup and evaluation

- Consolidate `index.js` and `ai.js`.
- Add comparative quality reports.
- Update the README and command documentation.
- Decide cache-retention defaults from measured runs.

---

## Final Success Criteria

The refactor is successful when:

- No character session grows across unrelated topics.
- No prompt repeats the entire attended history.
- Normal conversations require no generic Pi compaction.
- Resume works from any completed turn.
- Summarizers cannot see unrelated topics.
- Participant and minority positions survive session rollover.
- Each critic addresses a distinct claim.
- Segment 2 responds to the critiques.
- Context, cache, cost, and participation are visible in artifacts.
- A full run's input-token and cache-write costs are materially lower than the current baseline.
