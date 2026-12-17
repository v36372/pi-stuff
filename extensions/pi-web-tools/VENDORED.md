# Vendored pi-web-tools

Source: [dmmulroy/pi-web-tools](https://github.com/dmmulroy/pi-web-tools), MIT (see `LICENSE`).
`WEB_TOOLS_REF` in `../../update-vendored-extensions.sh` pins the upstream commit.
Pi auto-discovers `src/index.ts` from `package.json`. Do not also add the Git
package to `settings.json`. The cloud profile keeps its separate web provider.

`vendor/pdf-warnings.patch` sets PDF.js verbosity to errors only when opening
a document. This keeps font recovery warnings off the Pi editor without
redirecting terminal output or swallowing extraction failures. The patch
includes a regression test for a recoverable PDF.

## Fresh checkout

From this directory, run `npm ci --omit=dev --omit=peer --ignore-scripts`
to install locked runtime dependencies. Pi supplies the host packages.
Then run `/reload` in Pi.

## Refresh just this extension

From the agent repository root, change `WEB_TOOLS_REF` to the desired full
commit hash. Keep local changes in the patch, not in the upstream snapshot.

```sh
./update-vendored-extensions.sh --pi-web-tools --dry-run
./update-vendored-extensions.sh --pi-web-tools
```

The updater applies the patch in a temporary checkout before syncing. A patch
conflict stops the update; rebase the patch or drop it if fixed upstream.
The write step requires a clean snapshot and refreshes runtime dependencies.
Review the diff and run `/reload` after updating.

To type-check and run the suite, run `npm ci --ignore-scripts && npm run check`
in a disposable copy of this directory. Keep dev dependencies out of the live
extension so that Pi supplies its own host packages.
