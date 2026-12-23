import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attention,
  activityOf,
  ageLabel,
  agentTitle,
  formatTokens,
  formatUsd,
  helperTree,
  justFinished,
  nextInQueue,
  plan,
  shortModel,
  waitingQueue,
} from "../hosts/herdr/mods/agent-dock/model.js";

const agent = (address, status, extra = {}) => ({
  address,
  pane: `p-${address}`,
  space: "s1",
  space_name: "one",
  tab: `tab-${address}`,
  status,
  since: null,
  pinned: false,
  focused: false,
  title: "",
  program: { key: "claude", name: "Claude Code" },
  ...extra,
});

const groupsOf = (result) => result.groups.map((g) => [g.key, g.members]);

test("plan groups agents by status in Herdr's order and keeps model order elsewhere", () => {
  const list = [agent("t1", "idle"), agent("t2", "working"), agent("t3", "done"), agent("t4", "working")];
  const result = plan(list);
  assert.deepEqual(groupsOf(result), [
    ["done", ["t3"]],
    ["working", ["t2", "t4"]],
    ["idle", ["t1"]],
  ]);
  assert.deepEqual(result.order, ["t3", "t2", "t4", "t1"]);
});

test("plan puts the agent that has waited longest first, unknown waits last", () => {
  const list = [
    agent("t1", "blocked", { since: 3000 }),
    agent("t2", "blocked", { since: null }),
    agent("t3", "blocked", { since: 1000 }),
  ];
  assert.deepEqual(groupsOf(plan(list)), [["blocked", ["t3", "t1", "t2"]]]);
});

test("plan shows pinned agents first, whatever their status", () => {
  const list = [agent("t1", "working"), agent("t2", "idle", { pinned: true })];
  assert.deepEqual(groupsOf(plan(list)), [
    ["pinned", ["t2"]],
    ["working", ["t1"]],
  ]);
});

test("an unrecognized status gets its own group rather than passing as idle", () => {
  assert.deepEqual(groupsOf(plan([agent("t1", "confused")])), [["other", ["t1"]]]);
});

test("this-space scope hides other spaces but never an agent that needs you", () => {
  const list = [
    agent("t1", "working", { space: "s1" }),
    agent("t2", "working", { space: "s2" }),
    agent("t3", "blocked", { space: "s2" }),
  ];
  const result = plan(list, { scope: "space", space: "s1" });
  assert.deepEqual(groupsOf(result), [
    ["blocked", ["t3"]],
    ["working", ["t1"]],
  ]);
  assert.equal(result.hidden, 1);
});

test("a frozen plan keeps rows in place while statuses change, and adds newcomers", () => {
  const before = plan([agent("t1", "working"), agent("t2", "working")]);
  const after = plan([agent("t1", "done"), agent("t2", "working"), agent("t3", "idle")], { frozen: before.groups });
  assert.deepEqual(groupsOf(after), [
    ["working", ["t1", "t2"]],
    ["idle", ["t3"]],
  ]);
});

test("a frozen plan drops agents that are gone", () => {
  const before = plan([agent("t1", "working"), agent("t2", "working")]);
  const after = plan([agent("t2", "working")], { frozen: before.groups });
  assert.deepEqual(groupsOf(after), [["working", ["t2"]]]);
});

test("helpers nest under their agent, and a waiting helper makes the family need you", () => {
  const list = [agent("t1", "working"), agent("t2", "blocked")];
  const terminals = [
    { address: "t2", parent: "t1", state: "live", status: "blocked" },
    { address: "t9", parent: "t1", state: "finished", status: "done" },
  ];
  const helpersOf = helperTree(terminals, new Map(list.map((a) => [a.address, a.status])));
  const result = plan(list, { helpersOf });
  assert.deepEqual(groupsOf(result), [["blocked", ["t1"]]]);
  assert.deepEqual(
    result.helpers.get("t1").map((k) => [k.terminal.address, k.status, k.lines]),
    [["t2", "blocked", ["└"]]],
  );
  assert.equal(result.familyStatus.get("t1"), "blocked");
});

test("helperTree survives a parent loop", () => {
  const terminals = [
    { address: "a", parent: "b", state: "live", status: "working" },
    { address: "b", parent: "a", state: "live", status: "working" },
  ];
  const tree = helperTree(terminals, new Map())("a");
  assert.deepEqual(
    tree.map((k) => k.terminal.address),
    ["b"],
  );
});

test("agentTitle prefers a telling live title, then the session title, then a named tab", () => {
  const program = { key: "claude", name: "Claude Code" };
  assert.equal(agentTitle({ title: "✳ Fix the flaky test", program }), "Fix the flaky test");
  assert.equal(agentTitle({ title: "~/dev/repo", program }, { telemetry: { session_title: "Refactor" } }), "Refactor");
  assert.equal(agentTitle({ title: "Claude Code", program }, { tab: { named: true, name: "review" } }), "review");
  assert.equal(agentTitle({ title: "", program }, { tab: { named: true, name: "3" } }), "Claude Code");
});

test("activityOf reports the running tool, the blocker or thinking, never a guess", () => {
  const working = agent("t1", "working");
  assert.deepEqual(activityOf(working, { runtime: { tool: { label: "Bash: Run tests" }, subagents: 2 } }), {
    tone: "working",
    tool: "Bash",
    text: "Run tests",
    subagents: 2,
  });
  assert.equal(activityOf(working, {}).text, "Thinking");
  assert.equal(activityOf(agent("t2", "blocked"), { runtime: { blocker: { label: "Approve Edit" } } }).text, "Approve Edit");
  assert.equal(activityOf(agent("t3", "blocked"), null).text, "Waiting for you");
  assert.equal(activityOf(agent("t4", "idle"), {}), null);
  assert.equal(
    activityOf(agent("t5", "idle"), { runtime: { last_error: { label: "rate limited", at: 1 } } }).text,
    "Turn failed: rate limited",
  );
  // The runtime reports 0 subagents even for OpenCode, whose plugin knows the real count.
  assert.equal(activityOf(working, { runtime: { subagents: 0 }, opencode: { internal_subagents: 3 } }).subagents, 3);
});

test("waitingQueue lists blocked agents and errored helpers, longest wait first", () => {
  const list = [agent("t1", "blocked", { since: 500 }), agent("t2", "blocked", { since: 100 }), agent("t3", "working")];
  const terminals = [{ address: "t8", parent: "t3", state: "live", status: "error" }];
  const queue = waitingQueue(list, terminals);
  assert.deepEqual(queue, ["t2", "t1", "t8"]);
  assert.equal(nextInQueue(queue, "t1"), "t8");
  assert.equal(nextInQueue(queue, "t8"), "t2");
  assert.equal(nextInQueue(queue, "elsewhere"), "t2");
  assert.equal(nextInQueue([], "t1"), null);
});

test("labels stay short", () => {
  assert.equal(ageLabel(30_000), "<1m");
  assert.equal(ageLabel(5 * 60_000), "5m");
  assert.equal(ageLabel(3 * 3_600_000), "3h");
  assert.equal(ageLabel(-1), "");
  assert.equal(shortModel("Claude Example 1.0 (1M context)"), "Example 1.0");
  assert.equal(shortModel("provider/demo-pro"), "demo-pro");
  assert.equal(formatTokens(1048576), "1.05M");
  assert.equal(formatTokens(600000), "600k");
  assert.equal(formatTokens(2_000_000), "2M");
  assert.equal(formatUsd(46.357), "$46.36");
  assert.equal(formatUsd(0), "");
});

test("attention cycles completions, preserving priority for requests and helpers", () => {
  const done = [agent("one", "done"), agent("two", "done")];
  assert.equal(attention(done, [], "one").target, "two");
  assert.equal(attention(done, [], "two").target, "one");
  assert.equal(attention(done, [], null).target, "one");
  assert.equal(attention([...done, agent("wait", "blocked")], [], "one").target, "wait");
  assert.equal(attention(done, [{ address: "child", parent: "two", state: "live", status: "error" }], null).target, "child");
  assert.equal(attention([agent("busy", "working")], [], null).target, null);
});

test("a finish is news once, and never for an agent first seen done", () => {
  const seen = (...list) => new Map(list.map((a) => [a.address, a.status]));
  const done = agent("one", "done");
  assert.deepEqual(justFinished(undefined, [done]), []);
  assert.deepEqual(justFinished(seen(), [done]), []);
  assert.deepEqual(justFinished(seen(agent("one", "working")), [done, agent("two", "working")]), ["one"]);
  assert.deepEqual(justFinished(seen(done), [done]), []);
});
