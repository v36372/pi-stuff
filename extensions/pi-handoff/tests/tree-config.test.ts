import assert from "node:assert/strict";
import { test } from "node:test";
import { bundledTree, formatTree, parseClassifierTree, TreeConfigError } from "../src/tree-config.ts";

test("the bundled tree is a valid two-level classifier graph", () => {
  const tree = bundledTree();
  assert.equal(tree.root, "intent");
  assert.ok(tree.nodes.intent);
  assert.equal(tree.leaves.skip.action, "skip");
  assert.equal(tree.leaves.implement.strategy, "implement");
  const rendered = formatTree(tree);
  assert.match(rendered, /implement → rewrite/);
  assert.match(rendered, /skip → skip/);
});

test("parseClassifierTree rejects a cycle, a missing leaf, and a one-child node", () => {
  const base = bundledTree();
  assert.throws(
    () =>
      parseClassifierTree({
        ...base,
        nodes: {
          ...base.nodes,
          coding_kind: { ...base.nodes.coding_kind, children: { ...base.nodes.coding_kind.children, loop: { label: "loop", next: "intent" } } },
        },
      }),
    TreeConfigError,
  );
  assert.throws(
    () =>
      parseClassifierTree({
        ...base,
        nodes: {
          ...base.nodes,
          intent: { ...base.nodes.intent, children: { only: { label: "only", leaf: "skip" } } },
        },
      }),
    /at least two children/,
  );
  assert.throws(
    () =>
      parseClassifierTree({
        ...base,
        nodes: {
          ...base.nodes,
          intent: {
            ...base.nodes.intent,
            children: { skip: { label: "s", leaf: "nope" }, coding: { label: "c", leaf: "implement" } },
          },
        },
      }),
    /not a leaf/,
  );
});

test("adding a node is a config change: a new coding leaf is reachable without code edits", () => {
  const tree = bundledTree();
  const extended = parseClassifierTree({
    ...tree,
    nodes: {
      ...tree.nodes,
      coding_kind: {
        ...tree.nodes.coding_kind,
        children: {
          ...tree.nodes.coding_kind.children,
          migrate: { label: "A schema or data migration", leaf: "migrate" },
        },
      },
    },
    leaves: {
      ...tree.leaves,
      migrate: { action: "rewrite", strategy: "migrate" },
    },
    strategies: {
      ...tree.strategies,
      migrate: { name: "Migrate", instructions: "Rewrite as a migration request." },
    },
  });
  assert.equal(extended.nodes.coding_kind.children.migrate?.leaf, "migrate");
  assert.equal(extended.leaves.migrate.strategy, "migrate");
});
