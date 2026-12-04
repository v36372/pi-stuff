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

## Classifier credentials

Pi does not expose `/login` or `ModelRuntime.setRuntimeApiKey` on the extension API. `ModelRegistry` can refresh and report `getProviderAuthStatus`, but it cannot write a key.

`/better-auto setup` therefore writes the same store `/login` uses: `~/.pi/agent/auth.json` via `writeApiKey` (`{ type: "api_key", key }`, file mode 0600). It also sets the process env var (for example `TYPESAFE_API_KEY`) and calls `modelRegistry.refresh()` so the choice works without restart. The selected `provider/id` is saved in `~/.pi/agent/handoff.json` and overlaid on `handoff.classifierModel`; that prefs file never holds secrets.

`ctx.ui.input` echoes text, so the key prompt is a custom overlay (`src/secret-input.ts`) that stores characters and renders bullets. Status text goes through `keyStatus` / `statusWithoutSecret`, which return only whether a key is set and from where.

On `session_start`, `maybePromptFirstRun` shows a one-shot overlay when no classifier key is present and the user has not dismissed it.

## Original `/better`

`src/better-commands.ts` and `src/helper-run.ts` are the upstream helper: a forked read-only `pi` process, the Depth prompt in `helper.md`, and the progress widget. Automatic intercept does not spawn that process. Use `/better` when you want the slow, repo-grounded rewrite.
