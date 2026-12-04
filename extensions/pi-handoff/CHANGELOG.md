# Changelog

## 0.1.1

- `/better-auto setup` (alias `/better-auto key`) picks the classifier and accepts its API key in a masked TUI field.
- The key is stored in Pi's `~/.pi/agent/auth.json` (same file `/login` uses, mode 0600), not in `settings.json`.
- Takes effect without restart. `/better-auto` shows which classifier is active and whether a key is set, never the key.
- First session without a classifier key prompts once: Enter to set up, Esc to skip, `d` to stop asking.

## 0.1.0

Hands-off fork of [pi-better](https://github.com/nicobailon/pi-better) 0.2.0.

- Intercept every prompt on Enter. No `/better` required.
- Route intent through a config-driven [switch](https://github.com/osolmaz/switch) classifier tree.
- Show original vs improved side by side; accept, reject, or edit.
- Skip trivial prompts, low-confidence routes, timeouts, and `~` bypass.
- Keep the original `/better` helper as an optional depth rewrite.

See the README for install (`extensions/pi-handoff` in v36372/pi-stuff) and how to extend the tree.
