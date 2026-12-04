# How it works

pi-handoff is a Pi extension. It loads as `index.ts` and registers an `input` handler plus a few commands.

## Automatic path

`handleInput` in `src/intercept.ts` is the product. After Pi has already dispatched slash commands, the handler:

1. Ignores extension-injected text and steer/follow-up messages.
2. Applies `src/skip.ts` heuristics.
3. Builds a switch `StateMachine` from `config/tree.json` (`src/tree.ts`).
4. Runs it with `@osolmaz/switch`'s `run()` against a `Decider`.
5. Rewrites through `src/rewrite.ts` when the leaf is not `skip`.
6. Shows `src/compare.ts` / `src/review-flow.ts` for accept, reject, or edit.

`src/pipeline.ts` is the same sequence without Pi, so tests can drive it with `fakeDecider`.

## Classifier

A `Decider` is switch's interface: questions in, answers with probabilities out. `resolveDecider` picks, in order:

- `piAiDecider` from `@osolmaz/switch/models` for a configured or available classifier.
- `chatDecider`, which asks the session model for JSON choices.
- `heuristicDecider`, keyword scores, for tests and offline `npm run try`.

Per-node `model` fields go through `multiplexingDecider`, which reads the current node id from the view.

## Original `/better`

`src/better-commands.ts` and `src/helper-run.ts` are the upstream helper: a forked read-only `pi` process, the Depth prompt in `helper.md`, and the progress widget. Automatic intercept does not spawn that process. Use `/better` when you want the slow, repo-grounded rewrite.
