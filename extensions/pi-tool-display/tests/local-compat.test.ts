import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { initTheme, UserMessageComponent, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import toolDisplayExtension from "../src/index.ts";
import { disposeAll, getCleanupCount } from "../src/disposable.ts";
import { readWorkspaceUtf8File } from "../src/pending-diff-preview.ts";

initTheme("dark", false);

for (const reason of ["reload", "new", "resume", "fork", "quit"]) {
  test(`session shutdown (${reason}) restores shared UI patches and disposes resources`, async () => {
    disposeAll();
    const originalRender = UserMessageComponent.prototype.render;
    const handlers: Array<(event: unknown) => unknown> = [];
    const api = {
      on(event: string, handler: (event: unknown) => unknown) {
        if (event === "session_shutdown") handlers.push(handler);
      },
      registerTool() {},
      registerCommand() {},
      getAllTools() { return []; },
    } as unknown as ExtensionAPI;
    toolDisplayExtension(api);
    try {
      assert.notEqual(UserMessageComponent.prototype.render, originalRender);
      const message = new UserMessageComponent("**Hello** 漢字🙂\n\n```ts\nconst answer = 42;\n```");
      for (const width of [8, 20, 80, 120]) {
        for (const line of message.render(width)) assert.ok(visibleWidth(line) <= width);
      }
    } finally {
      for (const handler of handlers) await handler({ reason });
    }
    assert.equal(UserMessageComponent.prototype.render, originalRender);
    assert.equal(getCleanupCount(), 0);
  });
}

test("previews support symlinked workspaces without reading escaping targets", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tool-display-symlink-")));
  try {
    const workspace = join(root, "workspace");
    const alias = join(root, "alias");
    mkdirSync(workspace);
    symlinkSync(workspace, alias, "dir");
    writeFileSync(join(workspace, "inside.txt"), "inside");
    writeFileSync(join(root, "outside.txt"), "outside");
    symlinkSync(join(root, "outside.txt"), join(workspace, "escape.txt"));
    assert.equal(readWorkspaceUtf8File(alias, "inside.txt").content, "inside");
    assert.equal(readWorkspaceUtf8File(alias, join(alias, "inside.txt")).content, "inside");
    assert.equal(readWorkspaceUtf8File(alias, "escape.txt").content, undefined);
    assert.equal(readWorkspaceUtf8File(alias, "../outside.txt").content, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
