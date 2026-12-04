import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBetterCommands } from "./src/better-commands.ts";
import { createRuntime, handleInput, isEnabled, refreshRuntime, registerHandoffCommands } from "./src/intercept.ts";
import { HelperProgress } from "./src/helper-run.ts";

export { HelperProgress };

export default function (pi: ExtensionAPI) {
  const runtime = createRuntime();
  registerBetterCommands(pi);
  registerHandoffCommands(pi, runtime);

  pi.on("session_start", (_event, ctx) => {
    try {
      refreshRuntime(runtime, pi, ctx);
      if (ctx.hasUI && isEnabled(runtime)) ctx.ui.setStatus("handoff", "better-auto");
    } catch {
      // Settings are re-read on the first prompt.
    }
  });

  pi.on("input", async (event, ctx) => handleInput(pi, runtime, event, ctx));
}
