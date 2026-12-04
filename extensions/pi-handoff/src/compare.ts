export type ReviewDecision = "accept" | "reject" | "edit";

export interface CompareModel {
  readonly original: string;
  readonly improved: string;
  readonly path: string;
  readonly confidence: number;
  readonly leaf: string;
}

export interface ReviewResult {
  readonly decision: ReviewDecision;
  readonly text: string;
  readonly source: "original" | "improved" | "edited";
}

/** Map a key press (or a named binding) onto a review decision. Unknown keys return undefined. */
export function reviewKey(data: string): ReviewDecision | undefined {
  const key = data.replace(/\x1b\[.*?[~A-Z]|[\x00-\x1f]/g, "").toLowerCase();
  if (data === "\r" || data === "\n" || data === "\x0d") return "accept";
  if (data === "\x1b" || data === "\x03") return "reject";
  if (key === "a" || key === "y") return "accept";
  if (key === "r" || key === "n") return "reject";
  if (key === "e") return "edit";
  return undefined;
}

export function applyReview(
  decision: ReviewDecision,
  original: string,
  improved: string,
  edited?: string,
): ReviewResult {
  if (decision === "reject") return { decision, text: original, source: "original" };
  if (decision === "edit") {
    const text = edited ?? improved;
    return { decision, text, source: edited !== undefined && edited !== improved ? "edited" : "improved" };
  }
  return { decision: "accept", text: improved, source: "improved" };
}

export function wrapLine(text: string, width: number): string[] {
  if (width <= 1) return [text.slice(0, 1) || " "];
  const lines: string[] = [];
  const paragraphs = text.replaceAll("\t", "  ").split("\n");
  for (const paragraph of paragraphs) {
    if (paragraph.length === 0) {
      lines.push("");
      continue;
    }
    let rest = paragraph;
    while (rest.length > width) {
      const slice = rest.slice(0, width);
      const breakAt = slice.lastIndexOf(" ");
      const take = breakAt > width * 0.4 ? breakAt : width;
      lines.push(rest.slice(0, take).trimEnd());
      rest = rest.slice(take).trimStart();
    }
    lines.push(rest);
  }
  return lines.length > 0 ? lines : [""];
}

function pad(text: string, width: number): string {
  const visible = text.length;
  if (visible >= width) return text.slice(0, width);
  return text + " ".repeat(width - visible);
}

export function renderCompare(model: CompareModel, width: number, options: { editing?: boolean; draft?: string } = {}): string[] {
  const w = Math.max(width, 20);
  const title = `Handoff  ·  ${model.path || model.leaf}  ·  ${model.confidence.toFixed(2)}`;
  const footer = options.editing
    ? "editing improved  ·  enter send  ·  esc back"
    : "enter/a accept  ·  r reject  ·  e edit  ·  esc original";
  const gap = 1;
  const stacked = w < 56;
  if (stacked) {
    const inner = w - 2;
    const original = wrapLine(model.original, inner);
    const improved = wrapLine(options.editing ? (options.draft ?? model.improved) : model.improved, inner);
    return [
      pad(title, w),
      "ORIGINAL",
      ...original.map((line) => pad(line, w)),
      "IMPROVED",
      ...improved.map((line) => pad(line, w)),
      pad(footer, w),
    ];
  }
  const col = Math.floor((w - gap) / 2);
  const left = wrapLine(model.original, col);
  const right = wrapLine(options.editing ? (options.draft ?? model.improved) : model.improved, col);
  const rows = Math.max(left.length, right.length, 1);
  const header = `${pad("ORIGINAL", col)}${" ".repeat(gap)}${pad("IMPROVED", col)}`;
  const body = Array.from({ length: rows }, (_, i) => `${pad(left[i] ?? "", col)}${" ".repeat(gap)}${pad(right[i] ?? "", col)}`);
  return [pad(title, w), header, ...body, pad(footer, w)];
}

export function compareFits(lines: readonly string[], width: number): boolean {
  return lines.every((line) => line.length <= width);
}
