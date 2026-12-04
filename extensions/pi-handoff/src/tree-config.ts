import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BUNDLED_TREE_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "config", "tree.json");

export interface TreeChild {
  readonly label: string;
  readonly next?: string;
  readonly leaf?: string;
}

export interface TreeNode {
  readonly instructions: string;
  readonly model?: string;
  readonly children: Readonly<Record<string, TreeChild>>;
}

export interface TreeLeaf {
  readonly action: "skip" | "rewrite";
  readonly strategy?: string;
  readonly reason?: string;
}

export interface TreeStrategy {
  readonly name: string;
  readonly instructions: string;
}

export interface ClassifierTree {
  readonly version: string;
  readonly name: string;
  readonly domainVersion: string;
  readonly root: string;
  readonly limits: { readonly steps: number; readonly windowShare: number };
  readonly nodes: Readonly<Record<string, TreeNode>>;
  readonly leaves: Readonly<Record<string, TreeLeaf>>;
  readonly strategies: Readonly<Record<string, TreeStrategy>>;
}

export class TreeConfigError extends Error {
  override readonly name = "TreeConfigError";
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TreeConfigError(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TreeConfigError(`${path} must be a non-empty string`);
  }
  return value;
}

function parseChild(value: unknown, path: string): TreeChild {
  const raw = asRecord(value, path);
  const label = asString(raw.label, `${path}.label`);
  const next = raw.next === undefined ? undefined : asString(raw.next, `${path}.next`);
  const leaf = raw.leaf === undefined ? undefined : asString(raw.leaf, `${path}.leaf`);
  if ((next === undefined) === (leaf === undefined)) {
    throw new TreeConfigError(`${path} must set exactly one of next or leaf`);
  }
  return next ? { label, next } : { label, leaf };
}

function parseNode(value: unknown, path: string): TreeNode {
  const raw = asRecord(value, path);
  const childrenRaw = asRecord(raw.children, `${path}.children`);
  const children: Record<string, TreeChild> = {};
  for (const [key, child] of Object.entries(childrenRaw)) {
    children[key] = parseChild(child, `${path}.children.${key}`);
  }
  if (Object.keys(children).length < 2) {
    throw new TreeConfigError(`${path} needs at least two children so a classifier has a real choice`);
  }
  return {
    instructions: asString(raw.instructions, `${path}.instructions`),
    model: raw.model === undefined ? undefined : asString(raw.model, `${path}.model`),
    children,
  };
}

function parseLeaf(value: unknown, path: string): TreeLeaf {
  const raw = asRecord(value, path);
  const action = asString(raw.action, `${path}.action`);
  if (action !== "skip" && action !== "rewrite") {
    throw new TreeConfigError(`${path}.action must be skip or rewrite`);
  }
  if (action === "rewrite") {
    return { action, strategy: asString(raw.strategy, `${path}.strategy`) };
  }
  return {
    action,
    reason: raw.reason === undefined ? undefined : asString(raw.reason, `${path}.reason`),
  };
}

function parseStrategy(value: unknown, path: string): TreeStrategy {
  const raw = asRecord(value, path);
  return {
    name: asString(raw.name, `${path}.name`),
    instructions: asString(raw.instructions, `${path}.instructions`),
  };
}

function parseLimits(value: unknown): { steps: number; windowShare: number } {
  const raw = asRecord(value, "limits");
  const steps = raw.steps;
  const windowShare = raw.windowShare;
  if (typeof steps !== "number" || !Number.isInteger(steps) || steps < 1) {
    throw new TreeConfigError("limits.steps must be a positive integer");
  }
  if (typeof windowShare !== "number" || windowShare <= 0 || windowShare > 1) {
    throw new TreeConfigError("limits.windowShare must be a number in (0, 1]");
  }
  return { steps, windowShare };
}

/** Load a classifier tree from JSON and reject graphs that a run could not finish. */
export function parseClassifierTree(value: unknown): ClassifierTree {
  const raw = asRecord(value, "tree");
  const nodesRaw = asRecord(raw.nodes, "nodes");
  const leavesRaw = asRecord(raw.leaves, "leaves");
  const strategiesRaw = asRecord(raw.strategies, "strategies");
  const nodes: Record<string, TreeNode> = {};
  const leaves: Record<string, TreeLeaf> = {};
  const strategies: Record<string, TreeStrategy> = {};
  for (const [id, node] of Object.entries(nodesRaw)) nodes[id] = parseNode(node, `nodes.${id}`);
  for (const [id, leaf] of Object.entries(leavesRaw)) leaves[id] = parseLeaf(leaf, `leaves.${id}`);
  for (const [id, strategy] of Object.entries(strategiesRaw)) {
    strategies[id] = parseStrategy(strategy, `strategies.${id}`);
  }

  const tree: ClassifierTree = {
    version: asString(raw.version, "version"),
    name: asString(raw.name, "name"),
    domainVersion: asString(raw.domainVersion, "domainVersion"),
    root: asString(raw.root, "root"),
    limits: parseLimits(raw.limits),
    nodes,
    leaves,
    strategies,
  };
  validateGraph(tree);
  return tree;
}

function validateGraph(tree: ClassifierTree): void {
  if (!(tree.root in tree.nodes)) {
    throw new TreeConfigError(`root "${tree.root}" is not a node`);
  }
  const visiting = new Set<string>();
  const reachable = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new TreeConfigError(`node "${id}" is in a cycle`);
    if (reachable.has(id)) return;
    visiting.add(id);
    const node = tree.nodes[id];
    if (!node) throw new TreeConfigError(`node "${id}" is missing`);
    for (const [key, child] of Object.entries(node.children)) {
      if (child.next) {
        if (!(child.next in tree.nodes)) {
          throw new TreeConfigError(`nodes.${id}.children.${key}.next "${child.next}" is not a node`);
        }
        visit(child.next);
      } else if (child.leaf) {
        const leaf = tree.leaves[child.leaf];
        if (!leaf) throw new TreeConfigError(`nodes.${id}.children.${key}.leaf "${child.leaf}" is not a leaf`);
        if (leaf.action === "rewrite") {
          const strategy = leaf.strategy;
          if (!strategy || !(strategy in tree.strategies)) {
            throw new TreeConfigError(`leaf "${child.leaf}" strategy "${strategy ?? ""}" is not in strategies`);
          }
        }
      }
    }
    visiting.delete(id);
    reachable.add(id);
  };
  visit(tree.root);
  for (const id of Object.keys(tree.nodes)) {
    if (!reachable.has(id)) throw new TreeConfigError(`node "${id}" is unreachable from root`);
  }
}

export function loadClassifierTree(path: string): ClassifierTree {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new TreeConfigError(`Could not read tree ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseClassifierTree(parsed);
}

export function bundledTree(): ClassifierTree {
  return loadClassifierTree(BUNDLED_TREE_PATH);
}

/** First existing path: override, then project, then user, then the bundled default. */
export function resolveTreePath(options: {
  override?: string;
  cwd: string;
  home: string;
  configDirName?: string;
}): string {
  const dir = options.configDirName ?? ".pi";
  const candidates = [
    options.override,
    join(options.cwd, dir, "handoff-tree.json"),
    join(options.home, ".pi", "agent", "handoff-tree.json"),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const path = isAbsolute(candidate) ? candidate : join(options.cwd, candidate);
    try {
      readFileSync(path);
      return path;
    } catch {
      continue;
    }
  }
  return BUNDLED_TREE_PATH;
}

export function formatTree(tree: ClassifierTree): string {
  const lines: string[] = [`${tree.name} v${tree.domainVersion} (config ${tree.version})`, ""];
  const walk = (nodeId: string, prefix: string, last: boolean): void => {
    const node = tree.nodes[nodeId];
    if (!node) return;
    const entries = Object.entries(node.children);
    entries.forEach(([key, child], index) => {
      const isLast = index === entries.length - 1;
      const branch = `${prefix}${last ? "" : ""}${isLast ? "└─" : "├─"} `;
      const childPrefix = `${prefix}${isLast ? "   " : "│  "}`;
      if (child.leaf) {
        const leaf = tree.leaves[child.leaf];
        const extra =
          leaf?.action === "skip" ? "skip" : `rewrite · ${leaf?.strategy ?? child.leaf}`;
        lines.push(`${branch}${key} → ${extra}`);
      } else if (child.next) {
        lines.push(`${branch}${key}`);
        walk(child.next, childPrefix, isLast);
      }
    });
  };
  lines.push(tree.root);
  walk(tree.root, "", true);
  return lines.join("\n");
}
