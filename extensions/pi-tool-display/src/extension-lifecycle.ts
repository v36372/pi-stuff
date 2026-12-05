import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Every session shutdown tears down the runtime in current Pi, not just
 * /reload. Restore shared prototypes and registration guards on all exits.
 */
export function onReloadShutdown(pi: ExtensionAPI, cleanup: () => void): void {
  pi.on("session_shutdown", async () => {
    cleanup();
  });
}
