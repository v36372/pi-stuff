#!/usr/bin/env node
import { heuristicDecider } from "./heuristic-decider.ts";
import { routePrompt } from "./tree.ts";
import { bundledTree, formatTree } from "./tree-config.ts";
import { buildRewritePrompt } from "./rewrite.ts";
import { heuristicSkip } from "./skip.ts";

const args = process.argv.slice(2);
if (args.includes("--tree") || args.length === 0) {
  process.stdout.write(`${formatTree(bundledTree())}\n`);
  if (args.length === 0) {
    process.stdout.write(`\nUsage: npm run try -- "fix the login bug"\n`);
    process.exit(args.includes("--tree") ? 0 : 1);
  }
  if (args.length === 1 && args[0] === "--tree") process.exit(0);
}

const prompt = args.filter((arg) => arg !== "--tree").join(" ");
const skip = heuristicSkip(prompt, { bypassPrefix: "~", skipTrivial: true });
if (skip) {
  process.stdout.write(`skip (${skip})\n${prompt}\n`);
  process.exit(0);
}

const tree = bundledTree();
const routed = await routePrompt(tree, prompt, heuristicDecider());
process.stdout.write(
  [
    `path: ${[tree.root, ...routed.path].join(" → ")}`,
    `leaf: ${routed.leaf}  action: ${routed.action}  confidence: ${routed.confidence.toFixed(2)}`,
    routed.error ? `error: ${routed.error}` : "",
    "",
  ]
    .filter((line) => line !== undefined)
    .join("\n"),
);

if (routed.action === "rewrite" && routed.strategy) {
  const strategy = tree.strategies[routed.strategy];
  if (strategy) {
    process.stdout.write(`--- rewrite prompt ---\n${buildRewritePrompt({ original: prompt, strategy, path: routed.path })}\n`);
  }
}
