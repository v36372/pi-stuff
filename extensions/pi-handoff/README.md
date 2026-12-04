# pi-handoff

A hands-off fork of [pi-better](https://github.com/nicobailon/pi-better) by Nico Bailon. You no longer type `/better`. Every prompt you submit is intercepted, classified, and rewritten before it reaches the agent. You see the original next to the improved version and accept, reject, or edit.

Intent is routed by a tree of classifier models built on [osolmaz/switch](https://github.com/osolmaz/switch). A top-level router picks coding vs question vs planning vs review vs skip; finer nodes pick a specialised rewrite strategy. The tree lives in a JSON file, so you add or change nodes without editing code.

The original `/better` helper is still there if you want Felix Rieseberg's Depth rewrite against your real files. Automatic intercept is the default path, and it is built to stay out of the way: trivial prompts skip, a prefix bypasses, and a timeout sends what you typed.

## Install

This package lives at [`extensions/pi-handoff`](.) in [v36372/pi-stuff](https://github.com/v36372/pi-stuff). Pi installs a git clone as the repo root and does not yet support a subdirectory selector, so point `pi install` at this folder, not the repository root.

If this repo is already your `~/.pi/agent` tree, Pi discovers `index.ts` here automatically. Install dependencies once, then reload:

```bash
npm install --prefix ~/.pi/agent/extensions/pi-handoff
```

Then `/reload` (or restart Pi). If no classifier key is set, the TUI asks once whether to set one now (Enter to set up, Esc to skip this session, `d` to stop asking). Type a rough prompt and press Enter. You should get a two-pane overlay, not an immediate model turn.

Otherwise clone and install the package directory:

```bash
git clone https://github.com/v36372/pi-stuff.git
cd pi-stuff/extensions/pi-handoff
npm install
pi install "$PWD"
```

Once you already have a clone:

```bash
pi install /path/to/pi-stuff/extensions/pi-handoff
```

This extension still registers `/better`. This repo's `settings.json` does not list `npm:pi-better`; Pi auto-discovers `extensions/pi-handoff` the same way it loads the other folders here, so the command is registered once.

## Try it

In Pi, with the extension loaded:

1. Type `the login form dies on an empty password` and press Enter.
2. Wait for the overlay: original on the left, rewritten debug prompt on the right.
3. **Enter** or **a** sends the rewrite. **r** or **Esc** sends what you typed. **e** opens an editor, then sends your edit.

Skip rewriting for one prompt by prefixing `~`:

```text
~ just print the current model
```

Set the classifier from inside Pi (no `export TYPESAFE_API_KEY` required):

```text
/better-auto setup
```

Pick a classifier, then paste its API key into the masked field. `/better-auto` shows which classifier is active and whether a key is set — never the key itself.

Turn the intercept off for the session:

```text
/better-auto off
```

Without Pi, from this directory, print how the bundled tree would route a prompt (offline keyword classifier, no API key):

```bash
npm install
npm run try -- "fix the login crash on empty password"
npm run try -- --tree
```

## What happens on Enter

1. Slash commands still run first. `/better-auto` and `/better` never go through the tree.
2. Steering / follow-up messages while the agent is busy are left alone.
3. Cheap filters skip empty text, acknowledgements (`ok`, `thanks`, `lgtm`), and the bypass prefix.
4. A [switch](https://github.com/osolmaz/switch) domain walks the classifier tree. Each node is one choice question. A leaf is either `skip` or a named rewrite strategy.
5. If the path is skip, confidence is low, the run fails, or the deadline hits, your original prompt is sent.
6. Otherwise a specialised rewriter (session chat model by default) turns the prompt into a clearer one with the same goal.
7. TUI and RPC show original vs improved. Accept / reject / edit. Print and JSON modes pass the original through unless `handoff.autoAccept` is true.

Latency budget is `handoff.timeoutMs` (8s by default) for routing plus rewrite together. Classifier calls use a third of that each. Routes are cached in memory for 30 minutes.

## The tree

Bundled config: [`config/tree.json`](config/tree.json).

```text
intent
├─ skip → skip
├─ coding
│  ├─ implement → rewrite · implement
│  ├─ refactor  → rewrite · refactor
│  ├─ debug     → rewrite · debug
│  └─ test      → rewrite · test
├─ question
│  ├─ explain → rewrite · explain
│  └─ lookup  → rewrite · lookup
├─ planning
│  ├─ design → rewrite · design
│  └─ plan   → rewrite · plan
└─ review
   ├─ review_code → rewrite · review_code
   └─ docs        → rewrite · docs
```

Each rewrite strategy has its own instructions (goal, context, constraints, success criteria) and is forbidden from changing what you asked for.

### How to extend it

Copy the bundled file to `.pi/handoff-tree.json` in a project, or `~/.pi/agent/handoff-tree.json`, or set `handoff.treePath`. Then add a child. Example: a migration leaf under coding, no TypeScript changes:

```json
{
  "nodes": {
    "coding_kind": {
      "instructions": "What kind of coding work is this prompt asking for?",
      "children": {
        "implement": { "label": "Add a feature or write new code", "leaf": "implement" },
        "refactor": { "label": "Restructure existing code without changing what it does", "leaf": "refactor" },
        "debug": { "label": "Find or fix a bug", "leaf": "debug" },
        "test": { "label": "Add, fix, or improve tests", "leaf": "test" },
        "migrate": { "label": "A schema or data migration", "leaf": "migrate" }
      }
    }
  },
  "leaves": {
    "migrate": { "action": "rewrite", "strategy": "migrate" }
  },
  "strategies": {
    "migrate": {
      "name": "Migrate",
      "instructions": "Rewrite as a migration request. Name the source and target, rollback, and the check that proves data is intact. Do not add product features."
    }
  }
}
```

Rules the loader enforces:

- Every node has at least two children (a classifier needs a real choice).
- A child sets exactly one of `next` (another node) or `leaf`.
- The graph is a DAG reachable from `root`.
- A `rewrite` leaf names a strategy that exists.

Optional per-node `model` (as `provider/id`) uses a different classifier at that node. Unset nodes share the default classifier.

## Config

In `~/.pi/agent/settings.json` or the project's `.pi/settings.json`:

```json
{
  "handoff": {
    "enabled": true,
    "bypassPrefix": "~",
    "classifierModel": "typesafe/jev-latest",
    "rewriteModel": "anthropic/claude-haiku-4-5",
    "timeoutMs": 8000,
    "minConfidence": 0.45,
    "skipTrivial": true,
    "autoAccept": false,
    "cache": true,
    "treePath": "./.pi/handoff-tree.json"
  }
}
```

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Intercept ordinary prompts. |
| `bypassPrefix` | `~` | Prompt text after this prefix is sent unchanged. |
| `classifierModel` | first available classifier, else the session chat model, else keywords | `provider/id` of a pi-ai classifier. `/better-auto setup` stores the same choice in `~/.pi/agent/handoff.json` and overrides this. |
| `rewriteModel` | session model, or `better.model` if set | Chat model that writes the improved prompt. |
| `timeoutMs` | `8000` | Route + rewrite deadline; then send the original. |
| `minConfidence` | `0.45` | Below this, send the original. |
| `skipTrivial` | `true` | Skip `ok` / `thanks` / very short tokens without a model call. |
| `autoAccept` | `false` | Skip the overlay and send the rewrite. |
| `cache` | `true` | Remember route+rewrite for identical prompts. |
| `treePath` | bundled `config/tree.json` | Override tree file. |

Session overrides: `/better-auto on` or `/better-auto off`. `/better-auto skip` skips the next prompt only. `/better-auto tree` prints the loaded graph. `/better-auto setup` (alias `/better-auto key`) picks the classifier and stores its API key.

## Classifier key

The classifier needs a provider API key. Set it from the Pi TUI — do not put it in `settings.json` or commit it.

1. Run `/better-auto setup` (or `/better-auto key`).
2. Choose a classifier (`typesafe/jev-latest` is always listed; other signed-in decision models appear too).
3. If that provider already has a key, keep it or replace it. New keys are typed in a masked overlay (Enter saves, Esc cancels).
4. The key is written to Pi's own credential file, `~/.pi/agent/auth.json`, in the same `{ "type": "api_key", "key": "…" }` shape `/login` uses, mode `0600`. The classifier name is saved in `~/.pi/agent/handoff.json` (no secrets). Both take effect immediately; no restart.

On first session, if no classifier key is set, an overlay asks once:

- **Enter** / **s** — run the same setup flow
- **Esc** / **n** — skip for this session
- **d** — don't ask again (`/better-auto setup` still works)

`/better-auto` prints the active classifier and `key set` / `key not set`. It never prints the key.

Environment variables such as `TYPESAFE_API_KEY` still work if you prefer them; they override a stored key for that process. `/login` for the same provider also counts as a set key.

Classifier order: configured classifier (from `/better-auto setup` or `handoff.classifierModel`) → any signed-in pi-ai classifier → a JSON choice asked of the session chat model → offline keywords. The last two exist so the extension still runs when you have no decision model.

## Commands

| Command | What it does |
|---|---|
| *(Enter)* | Automatic intercept. This is the product. |
| `/better-auto` | Status: on/off, active classifier, key set or not (never the key). |
| `/better-auto setup` / `key` | Pick classifier provider/model and enter its API key (masked). Takes effect now. |
| `/better-auto on` / `off` | Session toggle. |
| `/better-auto skip` | Next prompt bypasses the tree. |
| `/better-auto tree` | Print the loaded tree. |
| `/better [prompt]` | Original pi-better Depth helper: a read-only `pi` process researches your repo and puts a deeper prompt in the input box. Optional. |
| `/better-cancel` | Stop that helper. |
| `/better-boomerang [prompt]` | Original in-chat Depth rewrite, then rewind. |

`/better` on a subagent brief still checks the brief against the repo before the child starts, same as upstream.

## Development

From this directory (`extensions/pi-handoff`):

```bash
npm install
npm test
npm run typecheck
```

Tests cover tree validation, switch routing (including a fake classifier), skip heuristics, timeouts, caching, accept / reject / edit, credential storage (never leaking the key), masked input, and first-run setup.

## Credits

- [Nico Bailon](https://github.com/nicobailon) — [pi-better](https://github.com/nicobailon/pi-better), MIT. This fork keeps its license, helper, and Depth prompt.
- [Felix Rieseberg](https://felixrieseberg.com/how-to-be-more-ambitious-a-tutorial-for-humans-with-models/#depth) — the Depth prompt `/better` still uses.
- [Oguzhan Solmaz](https://github.com/osolmaz) — [switch](https://github.com/osolmaz/switch), the decision-model harness the classifier tree runs on.

## License

[MIT](LICENSE)
