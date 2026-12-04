import type { ReviewKeys, ReviewTheme, ReviewTui } from "./review-flow.ts";

export interface SecretField {
  value: string;
}

export function createSecretField(): SecretField {
  return { value: "" };
}

export function maskedDisplay(value: string, mask = "•"): string {
  return value.length === 0 ? "" : mask.repeat(value.length);
}

export type SecretKeyAction = "char" | "submit" | "cancel" | "none";

/** Apply a key to a secret field. Printable characters are stored; never echoed. */
export function applySecretKey(field: SecretField, data: string): SecretKeyAction {
  if (data === "\r" || data === "\n" || data === "\x0d") return "submit";
  if (data === "\x1b" || data === "\x03") return "cancel";
  if (data === "\x7f" || data === "\b") {
    field.value = field.value.slice(0, -1);
    return "char";
  }
  if (data.length === 1 && data >= " " && data !== "\x7f") {
    field.value += data;
    return "char";
  }
  return "none";
}

export interface SecretPromptUi {
  custom(
    factory: (
      tui: ReviewTui,
      theme: ReviewTheme,
      keybindings: ReviewKeys,
      done: (value: string | undefined) => void,
    ) => { render(width: number): string[]; handleInput(data: string): void; invalidate(): void },
    options?: { overlay?: boolean; blocked?: { kind: string; message: string } },
  ): Promise<string | undefined>;
}

export function renderSecretPrompt(title: string, field: SecretField, width = 60): string[] {
  const shown = field.value.length === 0 ? "(empty)" : maskedDisplay(field.value);
  return [
    title,
    "",
    `  ${shown}`,
    "",
    "Enter saves · Esc cancels · characters are hidden",
  ].map((line) => (width > 0 ? line.slice(0, width) : line));
}

/** Masked overlay. Returns the key, or undefined if cancelled. */
export async function promptSecret(ui: SecretPromptUi, title: string): Promise<string | undefined> {
  return ui.custom(
    (_tui, theme, keybindings, done) => {
      const field = createSecretField();
      let cached: string[] | undefined;
      const invalidate = () => {
        cached = undefined;
      };
      return {
        render(width: number) {
          if (cached) return cached;
          const plain = renderSecretPrompt(title, field, width);
          cached = [
            theme.fg("accent", plain[0] ?? ""),
            ...plain.slice(1, -1),
            theme.fg("dim", plain.at(-1) ?? ""),
          ];
          return cached;
        },
        handleInput(data: string) {
          const named = keybindings.matches(data, "tui.select.cancel")
            ? "cancel"
            : keybindings.matches(data, "tui.select.confirm")
              ? "submit"
              : applySecretKey(field, data);
          if (named === "cancel") {
            done(undefined);
            return;
          }
          if (named === "submit") {
            done(field.value.length > 0 ? field.value : undefined);
            return;
          }
          if (named === "char") invalidate();
        },
        invalidate,
      };
    },
    { overlay: true, blocked: { kind: "question", message: title } },
  );
}
