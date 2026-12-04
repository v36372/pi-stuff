# MPL chart extension

Vendored from [dmmulroy/.dotfiles](https://github.com/dmmulroy/.dotfiles/tree/0a217d067f10f6d572a68c9162d0ce414eab699c/home/.pi/agent/extensions/mpl)
at commit `0a217d067f10f6d572a68c9162d0ce414eab699c`.

Pi automatically discovers `index.ts` in this directory. Run `/reload` after installing
to register the codemode-only `mpl_render` tool in the `mpl` namespace. No Python,
matplotlib installation, API key, or settings changes are needed.

## Dependencies and checks

Requires Node.js 24 or newer. From this directory:

```sh
npm ci
npm run check
```

MPL is built by its Git dependency's `prepare` script during installation; do not
disable scripts. For a runtime-only installation, use `npm ci --omit=dev`.

Local packaging changes:

- Declare `typebox` directly and Pi 1.7.0 as a development dependency for type checks;
  upstream supplies these through its parent workspace.
- Pin MPL to upstream merge commit `324ba315ed90200f22a9866eac9c72e7fa773eb0`
  instead of the original fork's PR head. The two commits have identical Git trees.
- Keep a local lockfile and adapt `AGENTS.md` commands for this standalone directory.

The extension implementation, styles, and tests are unchanged from the source above.

## Use

In codemode, read `describeNamespace("mpl")` before the first chart. Call
`mpl_render` with a JSON list of matplotlib-style calls to write PNG/SVG files under
`~/.pi/agent/work/charts/<date>/`. The default theme follows Pi's light/dark appearance.
