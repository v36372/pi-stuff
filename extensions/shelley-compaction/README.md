# Shelley compaction for Pi

Port of [Shelley’s in-place compaction](https://github.com/boldsoftware/shelley/blob/f282d3873c04c7ad3a46745c78214cb81aa1cf3c/server/compact_in_place.go). Run `/scompact` instead of `/compact`. Optional text after the command tells the agent what to preserve.

- `compact_in_place` lists older history (`index`), replaces selected ranges with notes and trims tool outputs (`compact`), or declines (`skip`). Repeat indexes show only newly eligible rows. A group like `a12..b34` is a single row ID, not two endpoints.
- The most recent ~20k tokens stay intact, including whole tool exchanges. The separate ~20k **per note range** target is advisory. A blocked selection returns a split plan without writing partial changes.
- Each successful edit appends one `shelley.compaction` entry to the active Pi branch. Original messages stay in the session. `read_compacted` looks up original entry IDs on that branch. Older image-store v1 attachments can be read without installing the image-store extension.
- The first nudge uses reported usage at 200k tokens, then every 50k. Override the first threshold with `pi --shelley-nudge-tokens 100000`, for example, for a smaller context window.
- Idle compaction is **off by default**. `pi --shelley-idle-minutes 10` opts into an extra model turn after 10 idle minutes, with at least 50k history tokens and 20k newly compactable tokens. Idle `skip` removes earlier compaction calls and nudges; foreground `skip` leaves context unchanged.

Run the offline tests from the agent directory: `node --test extensions/shelley-compaction/core.test.ts`.
