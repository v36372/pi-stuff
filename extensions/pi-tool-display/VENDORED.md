# Vendored pi-tool-display

- Source: https://github.com/nicobailon/pi-tool-display
- Commit: `fca8c858a0989b63eba18ab935f3d8ed78354c3a` (package version 0.5.0).
- Auto-discovered through `package.json`; no package installation or settings.json entry is needed.
- Runtime settings: `config.json` (OpenCode preset, native submitted-message box enabled).
- License: upstream MIT, retained in `LICENSE`.

## Local compatibility patch

`vendor/pi-compat.patch` records all changes from upstream (apart from this note
and runtime configuration). It:

- Cleans up shared UI patches and timers on **all** session shutdown reasons,
  including `/new`, `/resume`, and `/fork`, which replace the runtime in current Pi.
- Supports macOS `/tmp` and symlinked workspaces in pending previews without
  allowing reads through symlinks that escape the workspace.
- Adapts to Pi's readonly component render arrays and current bash prompt metadata.
- Adds lifecycle, real native-message rendering/width, and symlink safety tests.
- Allows the initial runtime configuration to be versioned.

`../../update-vendored-extensions.sh` fetches the pinned commit, validates and
reapplies the patch before syncing, and preserves `config.json`, this note, and
`vendor/`. Update `TOOL_DISPLAY_REF` and review/rebase the patch deliberately
when upgrading.

## Existing-extension audit

Loading this extension with the configured local and package extensions under
Pi 1.8.0 loaded 40 extensions with **no load errors, warnings, duplicate tool
names, or duplicate command names**. No other loaded extension registered a
Markdown transformer.

- `pi-text-box` owns the input editor, not submitted user-message rendering;
  `pi-minimal-footer` owns the footer. Neither is replaced.
- `code-blocks` patches Markdown code fences. A composed startup/render/shutdown
  smoke test passes at widths 8, 12, 20, 80, and 120, with both shared patches
  restored on `/new`. It does not register competing built-in tools.
- `@howaboua/pi-codex-conversion` keeps its own `exec`, `exec_command`,
  `write_stdin`, `apply_patch`, and `view_image` tools/renderers. Tool-display's
  built-in `bash`/`edit` renderers do **not** restyle those tools or notebook output.
- FFF, Rex, web tools, autoresearch, and other custom tools are left unchanged;
  `customToolOverrides` is empty.
- No existing extensions were disabled or reconfigured.

If a future extension overrides a built-in tool, set the corresponding
`registerToolOverrides` flag to `false` and `/reload`. Upstream's ownership
discovery is best-effort during extension initialization, so explicit ownership
is safer than relying on load order.

## Verification

Type-checking passes against the installed Pi 1.8.0 packages. All 675 tests
pass against both installed Pi 1.8.0 and the Pi 1.5.2 found on the shell PATH.
Tests run in isolated Node test-runner processes with TypeScript transpilation
and a temporary `PI_CODING_AGENT_DIR`, not against live user configuration.
No runtime dependencies were installed; Pi supplies the imported packages.

Use `/reload`, then `/tool-display show` or `/tool-display` to inspect settings.
