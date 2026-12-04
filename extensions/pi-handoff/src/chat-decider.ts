import type { Answer, Answers, Decider, DecisionRequest, DecisionResult, Questions } from "@osolmaz/switch";
import type { Completer } from "./rewrite.ts";

const RESULT = {
  api: "chat",
  provider: "chat",
  timestamp: 0,
  tooLong: false,
} as const;

export function chatDecider(completer: Completer, options: { model?: string; window?: number } = {}): Decider {
  return {
    model: options.model ?? "chat/session",
    window: options.window ?? 32_000,
    charsPerToken: 3,
    async decide(request: DecisionRequest): Promise<DecisionResult> {
      const started = Date.now();
      try {
        const reply = await completer.complete(buildClassifyPrompt(request));
        const answers = parseAnswers(reply, request.decisionQuestions);
        return {
          ...RESULT,
          model: options.model ?? "chat/session",
          decisionAnswers: answers,
          stopReason: "stop",
          milliseconds: Date.now() - started,
          timestamp: started,
        };
      } catch (error) {
        return {
          ...RESULT,
          model: options.model ?? "chat/session",
          decisionAnswers: {},
          stopReason: "error",
          errorMessage: error instanceof Error ? error.message : String(error),
          milliseconds: Date.now() - started,
          timestamp: started,
        };
      }
    },
  };
}

export function buildClassifyPrompt(request: DecisionRequest): string {
  const questions = Object.entries(request.decisionQuestions).map(([id, question]) => {
    if (question.type === "choice") {
      const options = Object.entries(question.criteria)
        .map(([key, label]) => `- ${key}: ${label}`)
        .join("\n");
      return `Question ${id} (${question.instructions})\nPick exactly one key:\n${options}`;
    }
    if (question.type === "bool") {
      return `Question ${id} (${question.instructions})\nAnswer true or false. true means: ${question.criteria.true}. false means: ${question.criteria.false}.`;
    }
    return `Question ${id} (${question.instructions})\nScore from 0 to ${question.criteria.length - 1}.`;
  });
  return [
    "You are a classifier. Read the state and answer every question.",
    "Reply with JSON only, no markdown: {\"answers\":{\"<id>\":{\"choice\":\"<key>\"}}}",
    "For a bool use {\"bool\":true}. For a score use {\"score\":<n>}.",
    `State:\n${JSON.stringify(request.decisionState)}`,
    questions.join("\n\n"),
  ].join("\n\n");
}

export function parseAnswers(reply: string, questions: Questions): Answers {
  const json = extractJson(reply);
  const raw = (json.answers ?? json) as Record<string, unknown>;
  const answers: Record<string, Answer> = {};
  for (const [id, question] of Object.entries(questions)) {
    const value = raw[id];
    if (question.type === "choice") {
      const labels = Object.keys(question.criteria);
      const choice = pickChoice(value, labels);
      if (!choice) throw new Error(`classifier did not pick a valid label for ${id}`);
      answers[id] = {
        type: "choice",
        choice,
        probabilities: { [choice]: 0.7 },
        confidence: 0.7,
      };
    } else if (question.type === "bool") {
      answers[id] = { type: "bool", probability: asBoolean(value) ? 0.8 : 0.2 };
    } else {
      answers[id] = { type: "score", score: asNumber(value), confidence: 0.6 };
    }
  }
  return answers;
}

function pickChoice(value: unknown, labels: string[]): string | undefined {
  if (typeof value === "string") return labels.includes(value) ? value : undefined;
  if (typeof value === "object" && value !== null && "choice" in value && typeof value.choice === "string") {
    return labels.includes(value.choice) ? value.choice : undefined;
  }
  return undefined;
}

function asBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "object" && value !== null && "bool" in value) return Boolean(value.bool);
  if (typeof value === "object" && value !== null && "probability" in value) return Number(value.probability) >= 0.5;
  return false;
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "object" && value !== null && "score" in value && typeof value.score === "number") return value.score;
  return 0;
}

export function extractJson(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("classifier reply was not JSON");
  const parsed: unknown = JSON.parse(trimmed.slice(start, end + 1));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("classifier JSON must be an object");
  }
  return parsed as Record<string, unknown>;
}
