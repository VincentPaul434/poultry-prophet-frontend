/* eslint-disable @typescript-eslint/no-require-imports -- Execute the actual mutation hooks with isolated dependencies. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

function app(role, send = async () => ({ id: 28, maleCount: 18, femaleCount: 14 })) {
  const calls = [];
  const queued = [];
  class ApiError extends Error {}
  const record = async (name, ...args) => {
    calls.push({ name, args: structuredClone(args) });
    return send();
  };
  let sequence = 0;
  const common = {
    react: { useRef: current => ({ current }) },
    "@tanstack/react-query": { useMutation: config => config, useQueryClient: () => ({}) },
    "@/lib/auth-context": { useAuth: () => ({ isManager: role === "MANAGER", user: { userId: 54, farmId: 35, role } }) },
    "@/lib/auth-storage": { getSessionScope: () => "manager-session" },
    "@/lib/offline-sync-provider": { useOfflineSync: () => ({ enqueue: async value => { queued.push(structuredClone(value)); } }) },
    "@/lib/api-client": { ApiError },
    "@/lib/offline-db": {},
    "@/lib/query-keys": {},
    "@/lib/manager-intents": {},
    "@/lib/offline-product-history": {},
    "@/lib/format": { todayIso: () => "2026-12-01" },
    "@/lib/uuid": { newSecureUuid: () => "generated-operation-" + ++sequence },
    "@/lib/api": {
      batchApi: { recordSexComposition: (...args) => record("sex", ...args) },
      batchEventApi: { create: (...args) => record("event", ...args) },
      inputApi: { create: (...args) => record("input", ...args) },
      taskApi: { updateStatus: (...args) => record("task", ...args) },
      vaccinationApi: { record: (...args) => record("vaccination", ...args), saveSchedule: (...args) => record("schedule", ...args) },
      recordApi: { create: (...args) => record("measurement", ...args) },
    },
  };
  function load(file) {
    const exports = {};
    const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 };
    const source = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions }).outputText;
    vm.runInNewContext(source, { exports, require: name => common[name] ?? {}, navigator: { onLine: true },
      process: { env: { NEXT_PUBLIC_OFFLINE_DAILY_RECORDS: "true" } } });
    return exports;
  }
  common["@/hooks/use-confirmed-write"] = load("hooks/use-confirmed-write.ts");
  return { load, calls, queued };
}

const composition = {
  observedOn: "2026-12-01", maleCount: 18, femaleCount: 14, unclassifiedCount: 0,
  expectedCurrentRecordId: 26, operationId: "edit-28",
};

test("manager updates sex composition with the confirmed server response and no local queue", async () => {
  const api = app("MANAGER");
  const hooks = api.load("hooks/use-operations.ts");
  const result = await hooks.useRecordSexComposition().mutationFn({ batchId: 55, body: composition });
  assert.deepEqual(structuredClone(result), { id: 28, maleCount: 18, femaleCount: 14 });
  assert.equal(api.calls[0]?.name, "sex");
  assert.deepEqual(api.calls[0].args.slice(0, 2), [55, composition]);
  assert.equal(api.queued.length, 0);
});

test("a failed manager save stays an error and is not queued", async () => {
  const api = app("MANAGER", async () => { throw new Error("Connection lost"); });
  await assert.rejects(api.load("hooks/use-operations.ts").useRecordSexComposition().mutationFn({ batchId: 55, body: composition }), /Connection lost/);
  assert.equal(api.queued.length, 0);
});

test("the handler still queues a sex composition update", async () => {
  const api = app("HANDLER");
  const result = await api.load("hooks/use-operations.ts").useRecordSexComposition().mutationFn({ batchId: 55, body: composition });
  assert.equal(result.queued, true);
  assert.equal(api.queued[0].entityType, "SEX_COMPOSITION");
  assert.equal(api.calls.length, 0);
});

test("manager event, product, task, vaccine, schedule, and measurement writes run online", async () => {
  const api = app("MANAGER");
  const hooks = api.load("hooks/use-operations.ts");
  const record = api.load("hooks/use-records.ts");
  const event = api.load("hooks/use-events.ts");
  await event.useCreateEvent(55).mutationFn({ eventType: "BEHAVIOR_OBSERVATION" });
  await hooks.useCreateFarmInput().mutationFn({ batchId: 55 });
  await hooks.useUpdateTaskStatus().mutationFn({ id: 9, batchId: 55, body: { status: "COMPLETED" } });
  await hooks.useRecordVaccination().mutationFn({ plan: { id: 54, batchId: 55 }, body: { quantity: 1, unit: "vial" } });
  await hooks.useAssignVaccinationProgram().mutationFn({ batchId: 55, body: { programId: 18 } });
  await hooks.useReplaceVaccinationProgram().mutationFn({ batchId: 55, body: { programId: 18 }, expectedPlan: [{ id: 54, status: "SCHEDULED" }] });
  await hooks.useCreateVaccinationProgram().mutationFn({ batchId: 55, body: { name: "Template" }, replace: false });
  await record.useCreateRecord(55).mutationFn({ temperatureC: 29 });
  assert.deepEqual(api.calls.map(call => call.name), ["event", "input", "task", "vaccination", "schedule", "schedule", "schedule", "measurement"]);
  assert.equal(api.queued.length, 0);
});

test("retrying an unconfirmed manager save reuses the command ID until the server confirms", async () => {
  let fail = true;
  const api = app("MANAGER", async () => { if (fail) throw new Error("Response lost"); return { id: 28 }; });
  const hook = api.load("hooks/use-operations.ts").useRecordSexComposition();
  const input = { batchId: 55, body: { ...composition, operationId: undefined } };
  await assert.rejects(hook.mutationFn(input), /Response lost/);
  fail = false;
  await hook.mutationFn(input);
  await hook.mutationFn(input);
  assert.equal(api.calls[0].args[1].operationId, api.calls[1].args[1].operationId);
  assert.notEqual(api.calls[1].args[1].operationId, api.calls[2].args[1].operationId);
  assert.equal(api.queued.length, 0);
});
