/* eslint-disable @typescript-eslint/no-require-imports -- Run the actual hook with isolated dependencies. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load({ failure } = {}) {
  const sent = [];
  const exports = {};
  const save = async (...args) => {
    sent.push(structuredClone(args));
    if (failure) throw failure;
    return { id: 91, version: 4 };
  };
  const mocks = {
    "@tanstack/react-query": { useMutation: config => config, useQueryClient: () => ({}) },
    "@/lib/api": { selectionSessionApi: { update: save, create: save } },
  };
  const source = ts.transpileModule(fs.readFileSync("hooks/use-selection-sessions.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(source, { exports, require: name => mocks[name] ?? {} });
  return { hooks: exports, sent };
}

const body = {
  operationId: "f05e6719-a845-426f-9af5-4df4410a3001", selectionDate: "2026-11-22",
  evaluatedCount: 10, acceptedCount: 6, continueObservationCount: 4, notAcceptedCount: 0,
  otherCount: 0, criterionCodes: [], expectedVersion: 3,
};

test("selection edits wait for the server and send the original edit ID and revision", async () => {
  const app = load();
  const result = await app.hooks.useUpdateSelectionSession(2).mutationFn({ sessionId: 91, body });
  assert.deepEqual(app.sent, [[2, 91, body]]);
  assert.equal(result.version, 4);
});

test("selection edits require a confirmed draft and a known revision", async () => {
  const app = load();
  const hook = app.hooks.useUpdateSelectionSession(2);
  await assert.rejects(hook.mutationFn({ sessionId: -91, body }), /earlier draft is still being confirmed/);
  await assert.rejects(hook.mutationFn({ sessionId: 91, body: { ...body, expectedVersion: undefined } }), /revision/);
  assert.deepEqual(app.sent, []);
});

test("selection draft creation returns the saved server ID", async () => {
  const app = load();
  const request = { ...body, selectionReviewId: 44 };
  delete request.expectedVersion;
  const result = await app.hooks.useCreateSelectionSession(2).mutationFn(request);
  assert.deepEqual(app.sent, [[2, request]]);
  assert.equal(result.id, 91);
});

test("selection server errors reach the form", async () => {
  const app = load({ failure: new Error("Network unavailable") });
  await assert.rejects(app.hooks.useCreateSelectionSession(2).mutationFn(body), /Network unavailable/);
  assert.equal(app.sent.length, 1);
});
