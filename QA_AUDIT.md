# Poultry Prophet QA audit

Date: 2026-11-29  
Branch: `system-diagnostic`  
Scope: static review, unit checks, production build, Chromium desktop/mobile flows, and Firefox/WebKit smoke coverage.

## Executive result

The build and static checks are healthy, but the app is not ready for a clean QA sign-off. I found three product issues to fix and four QA/infrastructure discrepancies.

No product code was changed during this audit. The findings below are ordered by risk.

## Product findings

### P1 — Abandoned refresh-lease recovery sends duplicate refresh requests

Status: confirmed and deterministic.

Evidence:

- `e2e/auth-persistence.spec.ts` test `recovers an abandoned refresh lease without requiring another sign-in` expects one refresh request but receives two.
- The failure reproduces in Chromium and in both mobile Chromium projects (`360px` and `390px`).
- The same test seeds an expired auth lease and records the refresh-cookie sequence. The first expected request is `pp_refresh=first-refresh`; the actual request count becomes `2`.
- Relevant implementation paths are `lib/api-client.ts` (`refreshAccessToken`) and `lib/auth-context.tsx` (session hydration/visibility retry).

Impact: when refresh-token rotation is enabled, the second request can reuse a stale or already-rotated cookie. That can cause avoidable refresh failures, session invalidation, or inconsistent auth state after recovering from a closed tab.

Fix needed:

1. Keep abandoned-lease reset and retry inside one deduplicated refresh promise.
2. Ensure hydration, visibility, and retry callbacks cannot start a second refresh after the recovery request has completed.
3. Add an assertion for exactly one refresh request and the expected cookie sequence in desktop and mobile coverage.

### P1 — Manager-only Operations/Finance access is inconsistent on direct navigation

Status: confirmed frontend authorization gap; backend enforcement was not verifiable from this frontend-only audit.

Evidence:

- `app/(app)/layout.tsx` applies `<RouteGuard>` without `managerOnly`.
- `app/(app)/operations/page.tsx` has no `RouteGuard` or manager-role check, yet renders farm-wide analytics and `FinanceWorkspace`.
- `app/(app)/finance/page.tsx` redirects directly into `/operations?section=finance`.
- `components/app-shell.tsx` hides these links from handlers in the navigation, so the menu behavior and deep-link behavior disagree.
- `PRODUCT.md` defines operations summaries, expenses, and recorded income as manager review responsibilities.

Impact: an authenticated handler can manually open `/operations` or `/finance`. If the backend does not reject every related request, manager-level farm analytics and finance controls/data are exposed. Even with backend rejection, the frontend still presents a privileged route instead of redirecting consistently.

Fix needed:

1. Add a manager-only route guard around Operations/Finance, or a manager-only layout for those routes.
2. Confirm backend `403` behavior for analytics, finance reads, and finance writes.
3. Add an end-to-end handler test for direct `/operations` and `/finance` navigation, including the absence of privileged API calls and controls.

### P2 — Mobile selection review loses the “Recorded deaths” context on the Health tab

Status: confirmed in both mobile projects.

Evidence:

- `e2e/selection-review-flow.spec.ts` test `stacks vaccination and health history on mobile and omits the duplicate population section` fails at the assertion for `Report summary` / `Recorded deaths` on both `360px` and `390px` viewports.
- `app/(app)/batches/[batchId]/selection/page.tsx` renders `ReportMetricStrip` only inside `<TabsContent value="overview">`.
- Selecting `<TabsContent value="health">` therefore removes the population/death summary from the visible page, leaving only vaccination and health history.

Impact: while reviewing health records on a phone, the user loses the population and death context needed to interpret the records. This is especially confusing because the test and product layout intentionally avoid duplicating the population section.

Fix needed:

1. Render a compact persistent report summary outside the tab panels, or keep a condensed summary visible on mobile while Health is selected.
2. Preserve the current no-duplicate behavior for the overview content.
3. Keep the mobile assertion for `Recorded deaths` as a regression test.

## Additional second-pass findings

### P1 — Handlers can configure a vaccination schedule from a batch

Status: confirmed by source inspection.

Evidence:

- `app/(app)/batches/[batchId]/page.tsx` renders `<VaccinationPlanCard batch={batch} canEditSchedule />` without checking the current role.
- The nearby comment says managers can set the schedule while handlers should only see the next dated step.
- `components/vaccination-plan-card.tsx` uses `canEditSchedule` to fetch saved programs and render `Set vaccination schedule`, `Change schedule`, and assignment controls.

Impact: a handler who opens a batch can be presented with manager configuration controls and can enqueue create/assign/replace schedule commands. Backend rejection would reduce the impact but would still leave the UI misleading and the permission boundary inconsistent.

Fix needed:

1. Pass `isManager` into `canEditSchedule` and hide schedule configuration from handlers.
2. Confirm the schedule mutation endpoints enforce manager authorization.
3. Add a handler batch-detail test that verifies the schedule is read-only.

### P2 — Farm-wide alert counts and alert rows can remain stale after acknowledgement

Status: confirmed cache-key mismatch by source inspection.

Evidence:

- `qk.alertsFarmSummary` and `qk.alertsFarmPage(...)` are separate query-key branches from `qk.alertsFarmRoot`.
- `useAcknowledgeAlert` invalidates only `qk.alertsFarmRoot`, not the farm summary used by the shell badge.
- `useAcknowledgeFarmAlert` invalidates the summary, but still does not invalidate `qk.alertsFarmPage(...)`, which is the query rendered by `app/(app)/alerts/page.tsx`.
- `components/app-shell.tsx` reads `alertSummary.activeTotal` for the unread badge, and the alerts page reads the paged query for its rows.

Impact: after acknowledging an alert, the batch page can leave the global badge wrong, and the Alerts page can keep showing the acknowledged row until a timer/refocus causes a refetch. This makes the app disagree with the user’s completed action.

Fix needed:

1. Invalidate `qk.alertsFarmSummary` and `qk.alertsFarmPageRoot` (add a page-root key if needed) from every acknowledgement path.
2. Invalidate the summary when a new batch event changes alert state.
3. Add an acknowledgement test that checks both the row and the shell badge.

### P2 — Offline product records are queued, but product history is not offline-aware

Status: high-confidence gap from the offline data flow.

Evidence:

- `useCreateFarmInput` persists batch product records to the outbox when offline.
- `useFarmInputPage` calls `inputApi.page(filters)` directly and has no offline snapshot fallback or queued-`FARM_INPUT` merge.
- Batch product history and the manager Products → History view both use `useFarmInputPage`.
- Existing product outbox coverage verifies durable replay, but not whether the queued record remains visible in product history before sync.

Impact: after a handler records a product while offline, the app confirms that it was saved on the device, but the batch history can show an empty/stale list or fail to load until the backend is reachable. This weakens the core offline-first workflow and can lead to duplicate re-entry.

Fix needed:

1. Add an offline fallback for paged farm-input history.
2. Merge pending `FARM_INPUT` operations into the visible batch/farm history with a pending-sync label.
3. Add reload-while-offline coverage that asserts the new record remains visible.

### P2 — Daily measurement success text claims queuing even when the feature is disabled

Status: confirmed messaging discrepancy.

Evidence:

- `hooks/use-records.ts` sends measurements directly to `recordApi.create` unless `NEXT_PUBLIC_OFFLINE_DAILY_RECORDS === "true"`; offline saving is explicitly rejected otherwise.
- `components/batch-log-section.tsx` always shows `Measurement saved on this device and queued for sync` after a successful mutation.

Impact: in the default/direct-online path, the confirmation tells the user the record was queued when it was actually sent immediately. If the offline flag is disabled, the message also conflicts with the offline error shown when disconnected.

Fix needed:

1. Return an explicit queued/direct result from `useCreateRecord`.
2. Show a queued message only for the outbox path; show a normal saved message for the direct API path.
3. Add online and offline-flag variants to the measurement E2E test.

## QA and infrastructure discrepancies

### P2 — Playwright default host disagrees with fixture preconditions

`playwright.config.ts` defaults `PLAYWRIGHT_BASE_URL` to `http://127.0.0.1:3000`, while multiple fixtures explicitly require the hostname `localhost`. Running the suite with the default config therefore fails before exercising the app. The reliable run required:

```powershell
$env:PLAYWRIGHT_BASE_URL = "http://localhost:3000"
pnpm exec playwright test --project=chromium
```

Fix the default URL or make fixtures derive their hostname from `baseURL`; do not hard-code a conflicting host check.

### P2 — Products history test is not responsive and has an ambiguous selector

`e2e/products-manager.spec.ts` expects a desktop `<table>` on every project, but the product UI intentionally renders mobile cards below the `md` breakpoint. On desktop, `getByText("Recovery Plus", { exact: true })` matches both the mobile card and desktop table DOM nodes.

Fix by adding stable component test IDs and asserting the table on desktop versus the card on mobile. Scope text assertions to the intended container.

### P2 — Firefox and WebKit coverage is unavailable in the local test environment

The cross-browser smoke command could not launch because the Firefox and WebKit Playwright binaries are not installed. No product conclusion should be drawn from those six failures.

Install the configured browsers locally and in CI, for example with the project’s Playwright browser-install step, then rerun the smoke set.

### P3 — Lint has 12 unused-variable warnings in ignored `.100x` verification fixtures

`pnpm run lint` exits successfully, but all 12 warnings are inside `.100x/red/**/verify/dashboard-priority-check.mjs`. They are not product-code failures, but they add noise to the QA signal.

Either exclude `.100x` from lint or clean the fixture variables.

## Checks run

| Check | Result |
| --- | --- |
| `node --test tests/*.test.cjs` | Passed |
| `pnpm run lint` | Passed with 12 `.100x` warnings |
| `pnpm exec tsc --noEmit` | Passed after the build generated Next types |
| `pnpm run build:webpack` | Passed; 23/23 static pages generated |
| Chromium E2E with `localhost` base URL | 117 passed, 2 failed, 66 skipped |
| Mobile Chromium 360/390 E2E | 354 passed, 6 failed, 10 skipped |
| Firefox/WebKit smoke | Blocked by missing browser binaries |

The first TypeScript invocation overlapped the Next build and reported missing generated `.next` type files. A sequential rerun passed; this was a tooling race, not a source error.

## Recommended fix order

1. Fix the duplicate auth refresh request.
2. Add the manager-only Operations/Finance route boundary and handler deep-link tests.
3. Restore the persistent mobile selection summary.
4. Repair the Playwright host and responsive selectors.
5. Install Firefox/WebKit and rerun the full matrix.

After those changes, rerun the full Chromium/mobile suite and the cross-browser smoke set before sign-off.
