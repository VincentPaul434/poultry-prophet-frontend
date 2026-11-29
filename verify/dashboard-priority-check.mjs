import { getDashboardPriority, updateDashboardPriorityInput } from "../lib/dashboard-priority.mjs";

const num = (value, fallback) => (value === undefined ? fallback : Number(value));
const MAX_STATES = num(process.env.MAX_STATES, 200000);
const MAX_DEPTH = num(process.env.MAX_DEPTH, Infinity);

const canon = (value) => JSON.stringify(value, (key, item) => (item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]]))
  : item));
const say = (value) => JSON.stringify(value);
const labelOf = (action, param) => (param === undefined ? action.name : `${action.name}(${JSON.stringify(param)})`);
const verdict = (value) => (value === true || value === undefined ? null : typeof value === "string" ? value : "it is false");
const expectedPriority = (state) => {
  if (state.batchCount == null) return { kind: "loading", href: "#dashboard-command" };
  if (state.hasFarm && state.openTaskCount == null) return { kind: "loading", href: "#dashboard-command" };
  if (state.attentionBatchId != null) return { kind: "batch", href: `/batches/${state.attentionBatchId}` };
  if (state.openTaskCount != null && state.openTaskCount > 0) return { kind: "tasks", href: "/tasks" };
  if (state.batchCount != null && state.batchCount > 0) return { kind: "batches", href: "#batches" };
  if (state.hasFarm) return { kind: "create", href: "#create-batch" };
  return { kind: "invites", href: "#pending-invites" };
};

const model = {
  name: "dashboard priority routing",
  assumptions: [
    "a dashboard snapshot contains at most one first attention batch for the primary action",
    "counts are null while loading or non-negative integers once loaded",
    "the model does not include concurrent query refreshes or browser navigation failures",
    "every step that stays possible is eventually taken (strong fairness)",
  ],
  init: () => updateDashboardPriorityInput({ attentionBatchId: null, attentionBatchName: null, openTaskCount: null, batchCount: null, hasFarm: false }, {}),
  terminal: () => false,
  actions: [
    {
      name: "set-attention",
      params: () => [null, 1, 2, 0, -1],
      pre: (_, value) => value == null || (Number.isInteger(value) && value >= 1),
      apply: (state, value) => updateDashboardPriorityInput(state, { attentionBatchId: value, attentionBatchName: value == null ? null : `Fixture batch ${value}` }),
      post: (_, after) => after.priority.href === expectedPriority(after).href || "attention must route to the batch",
    },
    {
      name: "set-open-tasks",
      params: () => [null, 0, 1, 2, -1],
      pre: (_, value) => value == null || (Number.isInteger(value) && value >= 0),
      apply: (state, value) => updateDashboardPriorityInput(state, { openTaskCount: value }),
      post: (_, after) => after.priority.href === expectedPriority(after).href || "task route must preserve the evidence ordering",
    },
    {
      name: "set-batches",
      params: () => [null, 0, 1, 2, -1],
      pre: (_, value) => value == null || (Number.isInteger(value) && value >= 0),
      apply: (state, value) => updateDashboardPriorityInput(state, { batchCount: value }),
      post: (_, after) => after.priority.href === expectedPriority(after).href || "batch route must preserve the evidence ordering",
    },
    {
      name: "set-farm-scope",
      params: () => [true, false, "unknown"],
      pre: (_, value) => typeof value === "boolean",
      apply: (state, value) => updateDashboardPriorityInput(state, { hasFarm: value }),
      post: (_, after) => after.priority.href === expectedPriority(after).href || "farm-scope transition must preserve the route",
    },
    {
      name: "refresh",
      apply: (state) => updateDashboardPriorityInput(state, {}),
      post: (_, after) => after.priority && typeof after.priority.href === "string" || "refresh must expose a primary route",
    },
  ],
  invariants: [
    { name: "counts-never-negative", holds: (state) => [state.openTaskCount, state.batchCount].every((value) => value == null || (Number.isInteger(value) && value >= 0)) || "a dashboard count became negative or non-integral" },
    { name: "priority-is-evidence-routed", holds: (state) => state.batchCount == null || (state.hasFarm && state.openTaskCount == null) ? state.priority.kind === "loading" : state.attentionBatchId != null ? state.priority.kind === "batch" : state.openTaskCount > 0 ? state.priority.kind === "tasks" : state.batchCount > 0 ? state.priority.kind === "batches" : state.hasFarm ? state.priority.kind === "create" : state.priority.kind === "invites" || "priority no longer follows evidence ordering" },
    { name: "priority-has-destination", holds: (state) => ["/tasks", "#batches", "#create-batch", "#pending-invites", "#dashboard-command"].includes(state.priority.href) || /^\/batches\/\d+$/.test(state.priority.href) || "priority destination is not a known route or anchor" },
  ],
  liveness: [
    { name: "loaded-dashboard-has-an-action", from: (state) => state.batchCount != null || state.openTaskCount != null || state.attentionBatchId != null, to: (state) => Boolean(state.priority?.href) },
  ],
};

const keys = [];
const states = [];
const depths = [];
const out = [];
const parent = [];
const open = [];
const seen = new Map();
let truncated = false;
let transitions = 0;
const results = new Map();
const register = (name) => { if (!results.has(name)) results.set(name, { ok: true, more: 0, count: 0 }); return results.get(name); };
const pathTo = (index) => { const labels = []; for (let at = index; parent[at]; at = parent[at][0]) labels.unshift(parent[at][1]); return labels; };
function fail(name, message, at, extra) { const entry = register(name); if (!entry.ok) { entry.more += 1; return; } entry.ok = false; entry.message = message; entry.labels = at == null ? [] : [...pathTo(at), ...(extra ? [extra] : [])]; }
function discover(state, from, label) { const key = canon(state); if (seen.has(key)) return seen.get(key); if (states.length >= MAX_STATES) { truncated = true; return -1; } const index = states.length; seen.set(key, index); keys.push(key); states.push(state); depths.push(from == null ? 0 : depths[from] + 1); out.push([]); open.push(false); parent.push(from == null ? null : [from, label]); return index; }

discover(model.init(), null, null);
for (const invariant of model.invariants) register(`inv:${invariant.name}`);
for (const action of model.actions) { register(`guard:${action.name}`); register(`post:${action.name}`); }
register("pure"); register("deadlock"); register("coverage");
const fired = new Set();
for (let i = 0; i < states.length; i += 1) {
  const state = states[i];
  for (const invariant of model.invariants) { const entry = register(`inv:${invariant.name}`); entry.count += 1; const bad = verdict(invariant.holds(state)); if (bad) fail(`inv:${invariant.name}`, bad, i); }
  if (depths[i] >= MAX_DEPTH) { open[i] = true; truncated = true; continue; }
  let enabled = 0;
  for (const action of model.actions) {
    const guard = register(`guard:${action.name}`);
    for (const param of action.params ? action.params(state) : [undefined]) {
      const label = labelOf(action, param);
      if (action.pre ? action.pre(state, param) : true) {
        enabled += 1;
        let next;
        try { next = action.apply(state, param); } catch (error) { fail(`guard:${action.name}`, `the model allows ${label} but the implementation refused it: ${error.message}`, i, label); continue; }
        guard.count += 1; fired.add(action.name);
        if (canon(state) !== keys[i]) fail("pure", `${label} changed its input`, i, label);
        const post = register(`post:${action.name}`); post.count += 1; const bad = action.post ? verdict(action.post(state, next, param)) : null; if (bad) fail(`post:${action.name}`, bad, i, label);
        const target = discover(next, i, label); transitions += 1; if (target === -1) open[i] = true; else out[i].push([label, target]);
      } else {
        try { const applied = action.apply(state, param); if (canon(applied) !== keys[i]) fail(`guard:${action.name}`, `the model forbids ${label} but the implementation accepted it`, i, label); else guard.count += 1; } catch { guard.count += 1; }
      }
    }
  }
  if (enabled === 0 && !model.terminal(state)) fail("deadlock", "no step is possible and the model does not call this a stopping point", i);
}

const exhaustive = !truncated;
const never = model.actions.filter((action) => !fired.has(action.name) && action.optional !== true).map((action) => action.name);
if (never.length && exhaustive) fail("coverage", `these steps were never possible: ${never.join(", ")}`, null);

const checks = [...results].map(([name, entry]) => ({ name, ok: entry.ok, level: exhaustive ? "exhaustive" : "bounded", detail: entry.ok ? `${entry.count || 0} checks, ${exhaustive ? "exhaustive" : "bounded"}` : `${entry.message}${entry.labels?.length ? ` Steps: ${entry.labels.join(", ")}.` : ""}` }));
if (process.argv.includes("--json")) console.log(JSON.stringify({ model: model.name, exhaustive, states: states.length, transitions, checks }, null, 2));
else { console.log(`Model ${model.name}. ${states.length} states, ${transitions} transitions.`); for (const check of checks) console.log(`${check.ok ? "pass" : "FAIL"} ${check.name}. ${check.detail}`); }
process.exitCode = checks.every((check) => check.ok) ? 0 : 1;
