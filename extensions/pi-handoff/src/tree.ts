import { run, type Answers, type ChoiceAnswer, type Decider, type DomainShared, type JsonObject, type Questions, type StateMachine } from "@osolmaz/switch";
import type { ClassifierTree, TreeNode } from "./tree-config.ts";

export const ROUTE_QUESTION = "route";

export interface RouteHop extends JsonObject {
  readonly node: string;
  readonly choice: string;
  readonly confidence: number;
}

export interface RouteState extends JsonObject {
  readonly prompt: string;
  readonly node: string;
  readonly leaf: string | null;
  readonly path: readonly string[];
  readonly hops: readonly RouteHop[];
  readonly confidence: number;
}

export interface RouteResult {
  readonly leaf: string;
  readonly action: "skip" | "rewrite";
  readonly strategy?: string;
  readonly reason?: string;
  readonly path: readonly string[];
  readonly hops: readonly RouteHop[];
  readonly confidence: number;
  readonly steps: number;
  readonly ended: string;
  readonly error: string | null;
}

export const HANDOFF_DOMAIN: DomainShared = {
  name: "handoff",
  version: "1.0.0",
  limits: { steps: 6, windowShare: 0.9 },
};

export function domainOf(tree: ClassifierTree): DomainShared {
  return {
    name: tree.name,
    version: tree.domainVersion,
    limits: tree.limits,
  };
}

function choiceAnswer(answers: Answers): ChoiceAnswer | undefined {
  const answer = answers[ROUTE_QUESTION];
  return answer?.type === "choice" ? answer : undefined;
}

export function routeMachine(tree: ClassifierTree, prompt: string): StateMachine<RouteState> {
  return {
    initial: () =>
      Promise.resolve({
        prompt,
        node: tree.root,
        leaf: null,
        path: [],
        hops: [],
        confidence: 1,
      }),
    questions: (state): Questions => {
      if (state.leaf !== null) return {};
      const node = tree.nodes[state.node];
      if (!node) return {};
      return {
        [ROUTE_QUESTION]: {
          type: "choice",
          instructions: node.instructions,
          criteria: criteriaOf(node),
        },
      };
    },
    transition: (state, answers) => {
      const node = tree.nodes[state.node];
      const picked = choiceAnswer(answers);
      if (!node || !picked) {
        return Promise.resolve({ ...state, leaf: "skip", confidence: 0 });
      }
      const child = node.children[picked.choice];
      const hop: RouteHop = {
        node: state.node,
        choice: picked.choice,
        confidence: picked.confidence,
      };
      const confidence = Math.min(state.confidence, picked.confidence);
      const path = [...state.path, picked.choice];
      const hops = [...state.hops, hop];
      if (!child) {
        return Promise.resolve({ ...state, leaf: "skip", path, hops, confidence: 0 });
      }
      if (child.leaf) {
        return Promise.resolve({ ...state, leaf: child.leaf, path, hops, confidence });
      }
      return Promise.resolve({ ...state, node: child.next ?? tree.root, path, hops, confidence });
    },
    view: (state) =>
      Promise.resolve({
        decisionState: {
          user_prompt: state.prompt,
          so_far: state.path.join(" → ") || "(start)",
          task: "Pick the single best next category for this prompt.",
        },
      }),
  };
}

function criteriaOf(node: TreeNode): Record<string, string> {
  return Object.fromEntries(Object.entries(node.children).map(([key, child]) => [key, child.label]));
}

export async function routePrompt(
  tree: ClassifierTree,
  prompt: string,
  decider: Decider,
): Promise<RouteResult> {
  const result = await run(domainOf(tree), routeMachine(tree, prompt), decider);
  const leafId = result.state.leaf ?? "skip";
  const leaf = tree.leaves[leafId] ?? { action: "skip" as const, reason: `Unknown leaf "${leafId}"` };
  return {
    leaf: leafId,
    action: leaf.action,
    strategy: leaf.strategy,
    reason: leaf.reason,
    path: result.state.path,
    hops: result.state.hops,
    confidence: result.state.confidence,
    steps: result.steps,
    ended: result.ended,
    error: result.error,
  };
}

/** A decider that asks a different model at each node when the tree names one. */
export function multiplexingDecider(
  defaultDecider: Decider,
  byNode: Readonly<Record<string, Decider>>,
): Decider {
  if (Object.keys(byNode).length === 0) return defaultDecider;
  return {
    model: defaultDecider.model,
    window: defaultDecider.window,
    charsPerToken: defaultDecider.charsPerToken,
    decide(request) {
      const node = request.decisionState["so_far"];
      const current = typeof node === "string" && node !== "(start)" ? node.split(" → ").at(-1) : undefined;
      // Node models are keyed by node id; the view only has the path of choices. Callers that need
      // per-node models pass a decider that reads `request.decisionQuestions.route.instructions`
      // is too brittle — instead we stash the node id in the view via a wrapper below.
      const named = request.decisionState["node"];
      const id = typeof named === "string" ? named : current;
      const chosen = (id && byNode[id]) || defaultDecider;
      return chosen.decide(request);
    },
  };
}

/** Put the current node id in the view so a multiplexing decider can pick a model. */
export function withNodeId(machine: StateMachine<RouteState>): StateMachine<RouteState> {
  const innerView = machine.view;
  return {
    ...machine,
    async view(state, tokens, charsPerToken) {
      const view = innerView ? await innerView(state, tokens, charsPerToken) : { decisionState: { ...state } };
      return { ...view, decisionState: { ...view.decisionState, node: state.node } };
    },
  };
}
