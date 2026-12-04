import { applyReview, renderCompare, reviewKey, type CompareModel, type ReviewResult } from "./compare.ts";

export interface ReviewUi {
  readonly mode: string;
  readonly hasUI: boolean;
  custom(
    factory: (
      tui: ReviewTui,
      theme: ReviewTheme,
      keybindings: ReviewKeys,
      done: (value: "accept" | "reject" | "edit") => void,
    ) => ReviewComponent,
    options?: { overlay?: boolean; blocked?: { kind: string; message: string } },
  ): Promise<"accept" | "reject" | "edit">;
  editor?(title: string, value: string): Promise<string | undefined>;
}

export interface ReviewTui {
  requestRender(): void;
}

export interface ReviewTheme {
  fg(role: string, text: string): string;
}

export interface ReviewKeys {
  matches(data: string, id: string): boolean;
}

export interface ReviewComponent {
  render(width: number): string[];
  handleInput(data: string): void;
  invalidate(): void;
}

export interface ReviewPrompt {
  readonly original: string;
  readonly improved: string;
  readonly path: string;
  readonly confidence: number;
  readonly leaf: string;
}

/**
 * Ask the user to accept, reject, or edit. In TUI this is a side-by-side overlay.
 * Without UI, accept the improved prompt (caller decides whether to skip the overlay).
 */
export async function promptReview(ui: ReviewUi, prompt: ReviewPrompt): Promise<ReviewResult> {
  if (ui.mode !== "tui" && ui.mode !== "rpc") {
    return applyReview("accept", prompt.original, prompt.improved);
  }

  let improved = prompt.improved;
  for (;;) {
    const decision = await showOverlay(ui, { ...prompt, improved });
    if (decision === "accept") return applyReview("accept", prompt.original, improved);
    if (decision === "reject") return applyReview("reject", prompt.original, improved);
    if (typeof ui.editor === "function") {
      const edited = await ui.editor("Edit the improved prompt", improved);
      if (edited === undefined) continue;
      return applyReview("edit", prompt.original, improved, edited);
    }
    return applyReview("accept", prompt.original, improved);
  }
}

async function showOverlay(ui: ReviewUi, prompt: ReviewPrompt): Promise<"accept" | "reject" | "edit"> {
  return ui.custom(
    (_tui, theme, keybindings, done) => {
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;
      const model: CompareModel = prompt;
      const invalidate = () => {
        cachedWidth = undefined;
        cachedLines = undefined;
      };
      return {
        render(width: number) {
          if (cachedLines && cachedWidth === width) return cachedLines;
          const plain = renderCompare(model, width);
          cachedWidth = width;
          cachedLines = [
            theme.fg("accent", plain[0] ?? ""),
            theme.fg("muted", plain[1] ?? ""),
            ...plain.slice(2, -1),
            theme.fg("dim", plain.at(-1) ?? ""),
          ];
          return cachedLines;
        },
        handleInput(data: string) {
          const named =
            keybindings.matches(data, "tui.select.confirm") ? "accept"
            : keybindings.matches(data, "tui.select.cancel") ? "reject"
            : reviewKey(data);
          if (!named) return;
          done(named);
        },
        invalidate,
      };
    },
    { overlay: true, blocked: { kind: "question", message: "Accept the improved prompt?" } },
  );
}
