import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBetterCommands } from "./src/better-commands.ts";
import {
  createRuntime,
  handleInput,
  isEnabled,
  maybePromptFirstRun,
  refreshRuntime,
  registerHandoffCommands,
} from "./src/intercept.ts";
import { HelperProgress } from "./src/helper-run.ts";

export { HelperProgress };

export default function (pi: ExtensionAPI) {
  const runtime = createRuntime();
  registerBetterCommands(pi);
  registerHandoffCommands(pi, runtime);

  pi.on("session_start", async (_event, ctx) => {
    try {
      refreshRuntime(runtime, pi, ctx);
      if (ctx.hasUI && isEnabled(runtime)) ctx.ui.setStatus("handoff", "better-auto");
    } catch {
      // Settings are re-read on the first prompt.
    }
    try {
      await maybePromptFirstRun(pi, runtime, ctx);
    } catch {
      // First-run prompt is optional; a failure must not block the session.
    }
  });

  pi.on("input", async (event, ctx) => handleInput(pi, runtime, event, ctx));
}
