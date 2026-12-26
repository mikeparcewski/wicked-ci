// S04 default-posture bug run — the seeded `bug` workflow launched the way the studio composer does
// (`humanConfirm: before:1`, `deliver: pr`) against the corpus with the MIXED roster: claude (signed in,
// answers), codex (401), copilot (quota), opencode (free tier, answers), pi (not installed, no login),
// smoke-judge (a third live seat, last in the registry — the distinct judge the verify unit needs).
//
//  JUDGE DISTINCTNESS (core-ts >= 0.7.40, wicked-core#774 / #780): a unit's judge is a seat distinct
//    from the unit's seat AND its creator; when the only such seats are benched the gate FAILS CLOSED
//    (`gateEscalated.condition: judge_unavailable`) instead of skipping the judge. The mixed run
//    carries a third live seat so the bug run is proven end to end; a separate short launch WITHOUT
//    it (`nojudge`: the same mixed roster, every distinct judge dead) asserts the fail-closed gate —
//    the run parks at `judge_unavailable` with deliver undispatched, and the harness cancels it.
//
//  STAND-IN CREWS (`capabilities.standIns`, api-types 0.228.0, wicked-crew#1888, DES-STANDIN-001): the mixed run
//    (and S11) consent on the launch (`standIns: true`) and assert the recorded consent and stand-in labels; the
//    `nojudge` and `default` launches send no consent and assert the up-front 409 refusal (no run created) instead
//    of the runtime `judge_unavailable` gate, which is then asserted only on crews without the capability.
//
// Two halves, asserted on the wire:
//  ROUTING (the mixed run): whole-phase plan units (F-090); the intake gate pauses the run; a human
//    gate before the deliver push (F-E2E-030). Dead seats, by era:
//    - BALLOT era (core-ts < 0.7.33): the engine benches codex / copilot / pi and NAMES them in
//      `unitDistributed.degradedReason`, no unit or judge is seated on a dead seat (F-7R2-006 /
//      F-7R3-001).
//    - TEAMED era (core-ts >= 0.7.33, wicked-core#590 S5: no ballots): the launcher benches the dead
//      seats its probe can see (codex, pi) and they are NAMED and never routed; copilot reads signed in,
//      so its FIRST unit finds it dead: it is benched for the run and named by `seatBenched`, handed no
//      further unit (exactly one copilot turn; later units re-seated) — F-SMOKE-004, core-ts 0.7.34 —
//      and after the run the roster reads it ineligible, so the next launch does not hand it work —
//      F-SMOKE-005, crew 0.7.46.
//  PIPELINE: the repo-checks floor provisions `node_modules` INTO the worktree and passes (F-E2E-029a);
//    the branch lands on the LOCAL bare origin through the `gh` shim carrying the correction — judged
//    from the origin FIRST, with the product's `session.delivery` reported beside it (F-SMOKE-003);
//    `GET /runs/:id/diff` answers after completion (F-087); `GET /runs/:id/acceptance` writes nothing
//    into the customer clone (F-E2E-013).
// When the mixed run cannot complete BECAUSE of the routing class (a judge or a unit seated on a dead
// seat — what core-ts 0.7.23/0.7.24 did; fixed in 0.7.25, wicked-core#473), the pipeline half is asserted on a second launch whose
// seat pool is the two live seats only, so every downstream seam is still exercised on this version.
//
// GATES are judged by their KIND (`awaitingHuman.gateKind`, core-ts ≥ 0.7.24), never by prompt text:
// run_level / def → approve; deliver → approve (the push goes to the local bare origin through the
// `gh` shim); escalation / failure / triage → reassign to a live seat when the failure names a dead
// seat, otherwise record and cancel. On an engine without `gateKind` the fallback derives a kind from
// the cursor phase and the prompt's OPENING words and never cancels from a guess. A deterministic-FLOOR
// escalation (core-ts ≥ 0.7.25, wicked-core#477: a denial PAUSES the run instead of ending it) is
// cancelled the same way — a retry would run the same shim into the same floor — and RECORDED as
// `floorEscalation`, so on Linux the checks it ends carry the F-SMOKE-001 tag (the pinned-validator /
// sandbox class) instead of reading as a regression.
//  S-L1 (F-RC1-131, the evaluator-verdict gate — wicked-core #488 / FIX-IT-ALL L1): before the mixed
//    launch the harness ARMS one failing verdict (`WICKED_SMOKE_VERDICT_FAIL_ONCE` token file; the shim
//    consumes it on the first evaluator prompt that carries core #498's convention sentence and ends its
//    output `VERDICT: FAIL`). On core-ts ≥ 0.7.27 the run must PARK at an escalation gate
//    (`gateEscalated.condition: verdict_not_pass`, `denialSource: evaluator_verdict`) with the deliver
//    unit never dispatched ahead of it; the harness approves ONCE (retry — the token is spent, the seat
//    answers PASS) and the run goes on to deliver. Below 0.7.27 the FAIL is recorded PASS and the run
//    proceeds — EXPECTED-FAIL under the label until the fix version; an UNEXPECTED-PASS is label rot.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ISSUE_TEXT, branches } from '../corpus.mjs';
import { gitTry } from '../proc.mjs';
import { eventsOfType, phaseOf, runEvents, unitDigest, waitTerminal } from '../runs.mjs';
import { gte } from '../semver.mjs';
import { isC5Crew } from '../env.mjs';
import { JUDGE_SEAT_KEY } from '../shims.mjs';

/**
 * C5 HOST FLOOR (crew >= 0.13.1 on core-ts >= 0.12.1, wicked-core#976 / crew#1051): with the labelled
 * `WICKED_SEAT_FLOOR=host` opt-out, only claude-stem seats and a bounded codex may take a governed
 * unit, and the engine BENCHES every other seat for governed work UP FRONT (`BenchedSeat.governed_only`,
 * reason "runs only on the container floor … (needs_container_floor)", source `launcher`) — those seats
 * still judge, triage and vote. So copilot is never spawned for governed work: the pre-C5 contract
 * (copilot handed ONE unit, benched by its own quota refusal, `seatBenched`, F-SMOKE-004/005) cannot
 * happen and is replaced by the up-front bench. The live seats change roles: the judge seat rides the
 * claude carrier (shims.mjs JUDGE_SEAT_DIR) and is the distinct EVALUATOR; opencode is the distinct
 * JUDGE. Without a second governed seat the engine refuses the plan at the scope step
 * (NoEligibleSeat, wicked-core#747 — crew 0.13.1 smoke run 38861691576 before this harness change).
 */
const HOST_FLOOR_BENCH_CORE_TS = '0.12.1';
/**
 * One seat's entry in a `degradedReason` list carrying the engine's host-floor bench (wicked-core
 * src/distribute.rs HOST_FLOOR_BENCH, source `launcher`): `<seat> (runs only on the container floor: …
 * refused (needs_container_floor) — set WICKED_SEAT_FLOOR=container or remove the seat — launcher)`.
 * The reason has no em dash before `(needs_container_floor)`, so the match stays inside the entry.
 */
const hostFloorEntryRe = (seat) => new RegExp(`(?:^|[:,] )${seat} \\(runs only on the container floor[^—]*?\\(needs_container_floor\\) — [^—]*— launcher\\)`);
/** The seats a C5 host floor may hand a governed unit in this roster (claude + the claude-carried judge seat). */
const HOST_FLOOR_GOVERNED = ['claude', JUDGE_SEAT_KEY];

export const id = 'S04';
/** crew release whose default launch roster leaves opencode out (operator ruling 2026-10-11). */
const OPENCODE_OPT_IN_CREW = '0.9.10';
export const name = 'bug-run (mixed roster)';

const BENCHED = ['codex', 'copilot', 'pi'];
/** The dead seats crew's launcher probe can SEE (teamed era): codex's status command says "Not logged in"; pi has no credential. */
const LAUNCHER_BENCHED = ['codex', 'pi'];
const DEAD_SEAT_RE = /not logged in|unauthenticated|quota|ACP unavailable for '(codex|copilot|pi)'|cli `(codex|copilot|pi)`|seat '(codex|copilot|pi)'/i;
/** F-SMOKE-001 (Linux): the pinned evidence floor's denial signature on the fix unit — on the unit's
 *  `denial_reason` and, since core-ts 0.7.25 (wicked-core#477), on the escalation gate's prompt too. */
const FLOOR_DENIAL_RE = /no coverage report was produced.*denied before writing one/i;
/** The #477 escalation gate a deterministic-floor denial opens ("Unit N failed its deterministic floor (pinned_validator): …"). */
const FLOOR_GATE_RE = /failed its deterministic floor \(pinned_validator\)/i;
/**
 * The evaluator-verdict gate (core-ts ≥ 0.7.27) — judged from the WIRE, never from prompt words:
 * `gateEscalated.denialSource === 'evaluator_verdict'` (the 0.7.27 layer token). `condition:
 * 'verdict_not_pass'` ALONE is not it — that condition pre-exists for the layer-2 JUDGE denial and a
 * worker failure (api-types: "the layer-2 judge, a worker failure, or …"), and on core-ts 0.7.23 the
 * dead-seat-judge gate carried it (selftest 34847593511 read S-L1 as UNEXPECTED-PASS). It counts only
 * when the shim log proves the harness's OWN armed `VERDICT: FAIL` was answered: nothing else could
 * have produced an evaluator-verdict denial.
 */
const isVerdictGate = (e, failAnswered) => e?.type === 'gateEscalated' && (e.denialSource === 'evaluator_verdict' || (e.condition === 'verdict_not_pass' && failAnswered > 0));
/** How many evaluator turns since `sinceOffset` answered `VERDICT: FAIL` (the shims record `kind: verdict`). */
const failsAnswered = (ctx, sinceOffset) => ctx.shimCalls().slice(sinceOffset).filter((c) => c.kind === 'verdict' && c.verdict === 'FAIL').length;
const ESCALATION_KINDS = new Set(['escalation', 'failure', 'triage']);
/** core-ts >= 0.7.40 (wicked-core#774 / #780): the judge could not run — no identity-distinct seat left. */
const isJudgeUnavailableGate = (e) => e?.type === 'gateEscalated' && (e.condition === 'judge_unavailable' || e.denialSource === 'judge_unavailable');
/** The engine that fails closed on a benched-out judge pool instead of skipping the judge. */
const JUDGE_FAIL_CLOSED_CORE_TS = '0.7.40';
/**
 * THE STAND-IN CHOICE (crew api-types 0.228.0, DES-STANDIN-001 §2, wicked-core#1843, wicked-crew#1888): a crew that
 * advertises `capabilities.standIns` asks before it launches on a roster short of an independent role. This roster
 * has two governed seats, so every bug launch is short of a council and monitors (§2.2) and, without consent, is
 * refused with a 409 before anything is created. The runs this harness follows consent the way a person does on the
 * launch (`standIns: true`, scope `job`) and their recorded consent is checked (`checkStandInRecord`); the no-judge
 * and default-roster arms prove the refusal itself (`refusedUpFront`).
 */
export function standInConsent(caps) {
  return caps?.standIns === true ? { standIns: true } : {};
}
const STAND_IN_STATES = new Set(['seated', 'answered', 'failed']);
/** wicked-core src/standin.rs `Role` (snake_case on the wire). */
const STAND_IN_ROLES = new Set(['evaluator', 'judge', 'rule_judge', 'qe_reviewer', 'council', 'monitor', 'party_excluded']);
/** The four choices a `stand_in_choice` refusal offers (crew src/core/stand-in.ts `preflightRefusal`). */
const STAND_IN_CHOICES = ['job', 'always', 'sign_in', 'cancel'];
/**
 * The refusal body as crew writes it (packages/crew/src/core/stand-in.ts `preflightRefusal`): `null` when it is
 * one, else what is wrong. `stand_in_choice` = every short role the job always needs a stand-in can fill, with
 * `retryWith.standIns`; `no_usable_helper` = some short role it always needs no signed-in helper can fill (or none a
 * stand-in can).
 */
export function refusalProblem(status, json) {
  if (status !== 409) return `status ${status}, not 409`;
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return 'no JSON refusal body';
  const code = json.code;
  if (code !== 'stand_in_choice' && code !== 'no_usable_helper') return `code ${JSON.stringify(code)}`;
  if (typeof json.error !== 'string' || json.error.trim() === '') return 'no explanation (error)';
  const p = json.preflight;
  if (p === null || typeof p !== 'object') return 'no preflight';
  if (p.short !== true) return `preflight.short ${JSON.stringify(p.short)}`;
  if (!Array.isArray(p.signedIn) || !p.signedIn.every((k) => typeof k === 'string')) return 'preflight.signedIn is not a list of seats';
  if (!Array.isArray(p.roles) || p.roles.length === 0) return 'preflight.roles is empty';
  const bad = p.roles.find((r) => typeof r?.role !== 'string' || typeof r?.shortBy !== 'number' || typeof r?.canStandIn !== 'boolean');
  if (bad) return `a malformed role row ${JSON.stringify(bad).slice(0, 120)}`;
  const short = p.roles.filter((r) => r.shortBy > 0);
  if (short.length === 0) return 'short, but no role is short';
  // crew asks only about the roles every run of the job needs: a conditional row (a council, the monitors, the
  // rules checks, seated only if an event calls for them) that no stand-in fills is no reason to refuse the choice
  // (crew src/core/stand-in.ts `shortRoles`; wicked-core#1954 offers a stand-in only where one sits).
  const cannot = short.filter((r) => !r.canStandIn && !r.conditional);
  if (code === 'stand_in_choice') {
    if (cannot.length > 0) return `stand_in_choice with roles no stand-in can fill: ${cannot.map((r) => r.role).join(', ')}`;
    if (json.retryWith?.standIns !== true) return 'stand_in_choice without retryWith.standIns';
    const ids = Array.isArray(json.choices) ? json.choices.map((c) => c?.id) : [];
    const missing = STAND_IN_CHOICES.filter((id) => !ids.includes(id));
    if (missing.length > 0) return `stand_in_choice without the choices ${missing.join(', ')}`;
    // DES-STANDIN-001 §2.1: the choice says what a stand-in is, and that it is not an independent review.
    if (!/not independent/i.test(json.error)) return 'stand_in_choice does not say stand-ins are not independent reviews';
  } else if (cannot.length === 0 && short.some((r) => r.canStandIn)) {
    return 'no_usable_helper while every short role can take a stand-in';
  }
  return null;
}
/** A shim record of a seat TURN (a prompt; shims/_lib.mjs `kindOf`), not a `--version` probe (`noprompt`). */
const SEAT_TURN_KINDS = new Set(['worker', 'judge', 'ballot', 'triage', 'rules']);
/** The run ids the daemon lists (`GET /runs`), or `null` when it does not answer a list. */
async function listedRunIds(api) {
  const r = await api.get('/runs?limit=100');
  const runs = r.status === 200 && Array.isArray(r.json?.runs) ? r.json.runs : null;
  return runs === null ? null : runs.map((x) => x?.session?.id ?? x?.id).filter((id) => typeof id === 'string').sort();
}
/**
 * The launch a stand-in crew refuses up front (no consent): a valid 409 refusal, and nothing created — no `runId`,
 * the daemon's run list unchanged, no seat turn taken (the shim log, when `ctx` is given). Returns the preflight.
 */
export async function refusedUpFront(api, t, label, body, ctx = null) {
  const runsBefore = await listedRunIds(api);
  const shimsBefore = ctx ? ctx.shimCalls().length : 0;
  const launch = await api.post('/runs', body);
  const json = launch.json ?? null;
  const problem = refusalProblem(launch.status, json);
  const runsAfter = await listedRunIds(api);
  const spawned = ctx ? ctx.shimCalls().slice(shimsBefore).filter((c) => SEAT_TURN_KINDS.has(c.kind)) : [];
  const ev = t.evidence(`${label}-launch`, { request: body, status: launch.status, response: json ?? launch.text, runsBefore, runsAfter, spawned: spawned.map((c) => `${c.shim}/${c.kind}`) });
  t.check(`POST /runs is refused 409 stand_in_choice or no_usable_helper with the preflight that explains it (${label}, no consent; DES-STANDIN-001 §2)`, problem === null, problem === null ? `${json.code}` : `${problem}; ${String(launch.text ?? '').slice(0, 300)}`, { evidence: ev });
  const sameRuns = runsBefore !== null && runsAfter !== null && runsBefore.join(',') === runsAfter.join(',');
  t.check(`nothing was created (${label}: a valid refusal with no runId, GET /runs unchanged, no seat turn)`, problem === null && json.runId === undefined && sameRuns && spawned.length === 0, problem === null ? `runId ${json.runId ?? 'none'}; runs ${runsBefore?.length ?? 'unlisted'} -> ${runsAfter?.length ?? 'unlisted'}${sameRuns ? '' : ' (changed)'}; spawned ${spawned.length}` : `no valid refusal (${problem})`, { evidence: ev });
  const p = problem === null ? json.preflight : null;
  if (p) t.info(`${label} preflight`, `signed in: ${p.signedIn.join(', ') || 'none'}; short of: ${p.roles.filter((r) => r.shortBy > 0).map((r) => `${r.role}${r.canStandIn ? '' : ' (no stand-in)'}`).join(', ')}`);
  return p;
}
/**
 * A followed run on a stand-in crew records the person's launch consent (scope `job`, via `launch`, the server's
 * `by` / `at`), is stand-in aware, and labels every stand-in it seated (its key is `<base>~<slot>`, wicked-core src/standin.rs `binding_key`; a role,
 * a binding state). The receipt, gate and pull-request wording of a stand-in is crew's and core's tests' to prove.
 */
export function checkStandInRecord(t, label, session, caps, evidence, units = []) {
  if (caps?.standIns !== true) return;
  const a = session?.assurance ?? null;
  const c = a?.standIn ?? null;
  t.check(`${label}: the run records the launch consent (assurance.standInAware, standIn scope job via launch, by and at set)`, a?.standInAware === true && c?.scope === 'job' && c?.via === 'launch' && typeof c?.by === 'string' && c.by !== '' && Number.isFinite(c?.at), JSON.stringify({ standInAware: a?.standInAware ?? null, standIn: c }), { evidence });
  // core omits an empty list (`standIns` absent); a present one is a list.
  const listOk = a?.standIns === undefined || Array.isArray(a?.standIns);
  const bindings = Array.isArray(a?.standIns) ? a.standIns : [];
  const unlabelled = bindings.filter((b) => typeof b?.base !== 'string' || b.base === '' || !Number.isInteger(b?.slot) || b.slot < 1 || b.slot > 0xffffffff
    || b?.key !== `${b.base}~${b.slot}` || !STAND_IN_ROLES.has(b?.role) || !STAND_IN_STATES.has(b?.state));
  // A seat key with `~` is a stand-in (the binding key is the unit's assigned_cli): each one used needs its binding.
  const used = [...new Set((units ?? []).map((u) => u?.assigned_cli).filter((k) => typeof k === 'string' && k.includes('~')))];
  const unbound = used.filter((k) => !bindings.some((b) => b?.key === k));
  t.check(`${label}: every stand-in it seated is labelled on the record (key <base>~<slot>, role, state) and every stand-in seat a unit ran on has its binding`, listOk && unlabelled.length === 0 && unbound.length === 0, `${bindings.length} stand-in(s)${bindings.length ? `: ${bindings.map((b) => `${b?.key}/${b?.role}/${b?.state}`).join(', ')}` : ''}; units on stand-in seats: ${used.join(', ') || 'none'}${listOk ? '' : `; standIns is ${JSON.stringify(a?.standIns)}`}${unlabelled.length ? `; unlabelled ${JSON.stringify(unlabelled).slice(0, 200)}` : ''}${unbound.length ? `; unbound ${unbound.join(', ')}` : ''}`, { evidence });
  // wicked-core#1930 F8: S04's roster is short only of conditional roles, so its followed run usually seats no
  // stand-in and the check above passes on none. Say how many it saw, beside the verdict, so a pass on zero reads as
  // one. Only a record that passed the check is called a pass on zero.
  const labelledOk = listOk && unlabelled.length === 0 && unbound.length === 0;
  t.disclose(`${label} stand-ins seen`, a === null
    ? 'no record (the run has no assurance to read)'
    : bindings.length > 0
      ? `${bindings.length}: ${bindings.map((b) => `${b?.key} (${b?.role}, ${b?.state})`).join(', ')}`
      : labelledOk
        ? 'none, so the label check passed on zero (the live proof is the J4 stand-in cert or wicked-ci#87)'
        : 'none on the record, and the label check failed');
}

/** When `events` first hands a unit to a seat (unix ms), or `null`. */
const firstUnitAt = (events) => (Array.isArray(events) ? events : []).find((e) => e?.type === 'unitDistributed' || e?.type === 'unitDispatched')?.ts ?? null;
/**
 * The judge seat's CLI is the claude carrier's. A crew that counts the helpers of one CLI once (wicked-crew#2379)
 * leaves such a seat off the job and names it in the launch answer's `leftOut`; labelled stand-ins then evaluate.
 * Returns the seats still allowed on the host floor, and the entry that lets a stand-in take the left-out seat's part.
 * No `leftOut`, one that does not name the judge seat, or one whose `sharesWith` is not a floor seat: `entry` null and
 * the list unchanged, the expectation of every earlier crew.
 */
export function floorSeats(leftOut) {
  const entry = (Array.isArray(leftOut) ? leftOut : []).find((s) => s?.seat === JUDGE_SEAT_KEY && s.sharesWith !== JUDGE_SEAT_KEY
    && HOST_FLOOR_GOVERNED.includes(s.sharesWith) && typeof s.why === 'string' && s.why !== '') ?? null;
  return { entry, allowed: entry === null ? HOST_FLOOR_GOVERNED : HOST_FLOOR_GOVERNED.filter((k) => k !== entry.seat) };
}
/**
 * What is wrong with the gates a stand-in reviewed on unit `ord`, or `null`. The run's own gate record must say it: each
 * `gateEvaluated` of the unit that this seat reviewed lists the seat as an evaluator filled by a labelled stand-in of
 * `base` that answered, and calls the gate's independence what it was: `mixed` on an evaluator step (a stand-in beside
 * a helper of another CLI, which judged), `mixed` or `stand_in` on a step no other helper judges. Never `independent`,
 * and never left unsaid.
 */
function standInGateProblem(events, ord, cli, base, unitRole) {
  const frames = (Array.isArray(events) ? events : []).filter((e) => e?.type === 'gateEvaluated' && e.ord === ord)
    .map((e) => ({ independence: e.assurance?.independence ?? null, role: (Array.isArray(e.assurance?.roles) ? e.assurance.roles : []).find((r) => r?.seat === cli) }))
    .filter((f) => f.role !== undefined);
  if (frames.length === 0) return 'no gate of this unit names it as a reviewer';
  for (const { independence, role } of frames) {
    const s = role.standIn ?? null;
    if (role.role !== 'evaluator' || role.filled !== 'stand_in' || role.state !== 'answered' || s?.cli !== cli || s?.base !== base || typeof s?.label !== 'string' || s.label.trim() === '') {
      return `its gate does not label it as an evaluator stand-in of ${base} that answered (${JSON.stringify({ role: role.role ?? null, filled: role.filled ?? null, state: role.state ?? null, label: s?.label ?? null }).slice(0, 200)})`;
    }
    if (independence !== 'mixed' && !(unitRole !== 'evaluator' && independence === 'stand_in')) return `its gate says independence ${JSON.stringify(independence)}, not "mixed"`;
  }
  return null;
}
/**
 * Every governed seating of the MIXED run that is neither a host-floor seat nor a stand-in this job's own record
 * carries. `seated` is `[{ ord, cli, via }]` (`via`: the routing method, or `reassigned`). A stand-in counts only when the
 * launch left the judge seat out ({@link floorSeats}), the launch sent the consent, the record holds it (scope job, via
 * launch, by and at) from before the first unit was handed out, and one binding has exactly this key and this unit's
 * ord, on the base the left-out seat shares its CLI with, in the evaluator role, and the unit's own gate says so with
 * its label ({@link standInGateProblem}). The unit that writes the change is never on one. Never matched by the look of a name.
 */
export function floorSeatProblems({ label, seated, leftOut, request, session, events, units }) {
  const { entry, allowed } = floorSeats(leftOut);
  const a = session?.assurance ?? null;
  const c = a?.standIn ?? null;
  const started = firstUnitAt(events);
  const consented = label === 'mixed' && request?.standIns === true && a?.standInAware === true && c?.scope === 'job' && c?.via === 'launch'
    && typeof c?.by === 'string' && c.by !== '' && Number.isFinite(c?.at) && Number.isFinite(started) && c.at <= started;
  const bindings = Array.isArray(a?.standIns) ? a.standIns : [];
  const out = [];
  for (const { ord, cli, via } of seated) {
    if (allowed.includes(cli)) continue;
    const at = `unit ${ord} on ${cli}`;
    if (entry === null) { out.push(`${at}: not a host-floor seat, and the launch answer names no left-out judge seat`); continue; }
    if (cli === entry.seat) { out.push(`${at}: the launch left this seat off the job`); continue; }
    const mine = bindings.filter((b) => b?.key === cli && b?.ord === ord);
    const b = mine[0];
    const unit = (Array.isArray(units) ? units : []).find((u) => u?.ord === ord);
    if (mine.length !== 1) out.push(`${at}: ${mine.length} bindings for this unit on the record`);
    else if (b.base !== entry.sharesWith || !Number.isInteger(b.slot) || b.slot < 1 || cli !== `${b.base}~${b.slot}`) out.push(`${at}: its binding is not a stand-in of ${entry.sharesWith} (${JSON.stringify({ base: b.base ?? null, slot: b.slot ?? null })})`);
    else if (b.role !== 'evaluator' || !STAND_IN_STATES.has(b.state)) out.push(`${at}: bound as ${b.role ?? 'no role'} / ${b.state ?? 'no state'}, not as an evaluator`);
    else if (via !== 'stand_in' && via !== 'reassigned') out.push(`${at}: routed as ${via}, not as a stand-in`);
    else if (!unit || unit.role === 'creator') out.push(`${at}: ${unit ? 'the unit that writes the change' : 'no such unit on the run'}`);
    else if (!consented) out.push(`${at}: no recorded consent from before the first unit (${JSON.stringify({ arm: label, sent: request?.standIns ?? null, aware: a?.standInAware ?? null, standIn: c, firstUnitAt: started })})`);
    else {
      const wrong = standInGateProblem(events, ord, cli, entry.sharesWith, unit.role);
      if (wrong !== null) out.push(`${at}: ${wrong}`);
    }
  }
  return out;
}

/**
 * Launch + follow one run, answering gates by kind the way an operator would.
 * `opts.retryArmedVerdict` (default true, S04's S-L1 arm): approve ONE evaluator-verdict gate as the
 * retry of the harness's own armed FAIL. A caller that armed nothing (S11) passes false, and any verdict
 * gate is then a failure escalation, cancelled. `opts.beforeDeliverApprove(view, rec)` runs before a
 * deliver gate is approved, so a caller can record what had (not) happened before the push.
 */
export async function launchAndFollow(ctx, api, t, label, body, opts = {}) {
  const retryArmedVerdict = opts.retryArmedVerdict !== false;
  const launch = await api.post('/runs', body);
  t.evidence(`${label}-launch`, { request: body, status: launch.status, response: launch.json ?? launch.text });
  t.check(`POST /runs 201 (${label})`, launch.status === 201, `status ${launch.status} ${launch.text?.slice(0, 300)}`);
  const runId = launch.json?.runId;
  if (!runId) return null;
  const out = { runId, request: body, leftOut: launch.json?.leftOut ?? null, deliverGateSeen: false, intakeGateSeen: false, escalation: null, floorEscalation: null, verdictGate: null, judgeUnavailableGate: null, deadSeatEscalations: [], guessedKinds: [] };
  let decisions = 0;
  // The wait budget is whatever is left of the step's ceiling (raised with --step-timeout on a loaded
  // host), never a second, smaller clock of its own.
  const budgetMs = Math.max(30_000, (ctx.stepDeadline ?? Date.now() + 420_000) - Date.now() - 5_000);
  const { view, gates, timedOut, aborted } = await waitTerminal(api, runId, {
    ms: budgetMs,
    signal: ctx.signal,
    onAwaiting: async (v, rec) => {
      const unit = v.units.find((u) => u.ord === (v.session.unit_ix ?? 0) + 1) ?? {};
      const phase = phaseOf(unit);
      rec.phase = phase;
      rec.assignedCli = unit.assigned_cli ?? null;
      decisions += 1;
      const prompt = String(rec.gate?.prompt ?? '');
      if (rec.kindSource === 'fallback') out.guessedKinds.push(`${phase}: ${rec.kind}`);
      if (decisions > 6) { out.escalation = out.escalation ?? `${phase}: more than 6 gates — parking loop`; return 'cancel'; }
      switch (rec.kind) {
        case 'run_level':
        case 'def':
          if ((v.session.unit_ix ?? 0) === 0) out.intakeGateSeen = true;
          return 'approve';
        case 'deliver':
          out.deliverGateSeen = true;
          if (typeof opts.beforeDeliverApprove === 'function') await opts.beforeDeliverApprove(v, rec);
          return 'approve'; // the push goes to the LOCAL bare origin; `gh` is the shim
        case 'terminal':
          return 'approve';
        case 'escalation':
        case 'failure':
        case 'triage': {
          // S-L1: the evaluator-verdict gate (F-RC1-131) — the run parked because the seat said
          // `VERDICT: FAIL` (the one the harness armed). Approve ONCE: the retry re-runs the same unit,
          // the token is spent, the shim answers PASS and the run continues. A second such gate means
          // the retry did not answer PASS — a seam, recorded and cancelled like any other.
          // Judged on the gate THIS pause is for: the LATEST `gateEscalated` of the unit. (A `find` over
          // the whole stream matched the FIRST verdict gate again on every later pause of the same unit,
          // so the crew 0.8.5 smoke read core-ts 0.7.40's `judge_unavailable` gate as "a SECOND verdict
          // gate", run 37762305091.)
          const frames = await runEvents(api, runId);
          const armedFails = failsAnswered(ctx, ctx.state.sl1ShimOffset ?? 0);
          const latest = frames.filter((e) => e.type === 'gateEscalated' && e.ord === unit.ord).at(-1) ?? null;
          // The fail-closed judge gate (core-ts >= 0.7.40): no distinct judge left for this unit. A
          // retry draws from the same benched pool, so it is recorded and cancelled — the `nojudge`
          // launch asserts it; on the mixed run it is a seam (the third live seat should have judged).
          if (isJudgeUnavailableGate(latest)) {
            out.judgeUnavailableGate = out.judgeUnavailableGate ?? { phase, ord: unit.ord, assignedCli: unit.assigned_cli ?? null, condition: latest.condition ?? null, denialSource: latest.denialSource ?? null, attempt: latest.attempt ?? null, kind: rec.kind, kindSource: rec.kindSource, prompt: prompt.slice(0, 400), denial: String(unit.denial_reason ?? '').slice(0, 400), eventIndex: frames.indexOf(latest) };
            out.escalation = out.escalation ?? `${phase}: judge_unavailable — no identity-distinct judge seat left (${String(unit.denial_reason ?? prompt).slice(0, 300)})`;
            return 'cancel';
          }
          const vg = latest !== null && isVerdictGate(latest, armedFails) ? latest : null;
          if (vg && !retryArmedVerdict) {
            out.verdictGate = out.verdictGate ?? { phase, ord: unit.ord, assignedCli: unit.assigned_cli ?? null, condition: vg.condition ?? null, denialSource: vg.denialSource ?? null };
            out.escalation = out.escalation ?? `${phase}: an evaluator-verdict gate (nothing was armed): ${prompt.slice(0, 300)}`;
            return 'cancel';
          }
          if (vg) {
            if (out.verdictGate === null) {
              out.verdictGate = { phase, ord: unit.ord, assignedCli: unit.assigned_cli ?? null, condition: vg.condition ?? null, denialSource: vg.denialSource ?? null, attempt: vg.attempt ?? v.session.attempt ?? null, kind: rec.kind, kindSource: rec.kindSource, prompt: prompt.slice(0, 300), eventIndex: frames.indexOf(vg) };
              return 'approve';
            }
            out.escalation = out.escalation ?? `${phase}: a SECOND verdict gate — the retried evaluator turn did not answer VERDICT: PASS`;
            return 'cancel';
          }
          // A unit or its judge seated on a DEAD seat (the shims' own words) — the F-7R3-001 class:
          // crew's approve-then-reassign to a live seat, recorded as the violation it is.
          if (DEAD_SEAT_RE.test(prompt) && out.deadSeatEscalations.length < 3) {
            const alt = unit.assigned_cli === 'opencode' ? 'claude' : 'opencode';
            out.deadSeatEscalations.push({ phase, assignedCli: unit.assigned_cli ?? null, reassignedTo: alt, kind: rec.kind, kindSource: rec.kindSource, prompt: prompt.slice(0, 300) });
            return `reassign:${alt}`;
          }
          // A dead-seat JUDGE: the prompt ("Unit N verdict is NOT PASS …") does not name the seat, the
          // unit's denial_reason does ("no eligible seat produced a verdict (copilot (… quota …))").
          // Recorded as the same F-7R3-001 class; no reassign can seat a different judge, so a WIRE
          // kind ends the run (the pipeline half re-runs on the live seats).
          const denial = String(unit.denial_reason ?? '');
          if (DEAD_SEAT_RE.test(denial)) out.deadSeatEscalations.push({ phase, assignedCli: unit.assigned_cli ?? null, reassignedTo: null, via: 'denial_reason (judge seat)', kind: rec.kind, kindSource: rec.kindSource, prompt: prompt.slice(0, 300), denial: denial.slice(0, 300) });
          // A deterministic-floor denial (core-ts ≥ 0.7.25, wicked-core#477): the run PAUSES here
          // ("confirm to retry the phase, or reject to cancel the run") where it used to end `failed`.
          // A retry would run the same shim into the same floor, so the harness still cancels below —
          // and records the class so the checks this ends can carry the F-SMOKE-001 tag on Linux.
          if (FLOOR_GATE_RE.test(prompt) || FLOOR_DENIAL_RE.test(denial) || FLOOR_DENIAL_RE.test(prompt)) {
            out.floorEscalation = { phase, assignedCli: unit.assigned_cli ?? null, kind: rec.kind, kindSource: rec.kindSource, denial: (denial || prompt).slice(0, 300) };
          }
          // Any other failure escalation is a seam the shims could not carry. Cancel only on a WIRE
          // kind; a guessed kind approves once (retry) so a text guess is never irreversible.
          out.escalation = out.escalation ?? `${phase} [${rec.kind}/${rec.kindSource}]: ${prompt.slice(0, 400)}`;
          return rec.kindSource === 'wire' ? 'cancel' : 'approve';
        }
        default:
          // Unknown kind (older engine, unfamiliar prompt): approve — never cancel from a guess.
          if ((v.session.unit_ix ?? 0) === 0) out.intakeGateSeen = true;
          if (phase === 'deliver') out.deliverGateSeen = true;
          return 'approve';
      }
    },
  });
  out.view = view;
  out.gates = gates;
  out.timedOut = timedOut;
  out.aborted = Boolean(aborted);
  out.units = view?.units ?? [];
  out.events = await runEvents(api, runId);
  out.denials = out.units.filter((u) => u.denial_reason).map((u) => `${phaseOf(u)} (${u.assigned_cli}): ${String(u.denial_reason).slice(0, 300)}`);
  out.deadSeatDenial = out.denials.some((d) => DEAD_SEAT_RE.test(d));
  // Every unit's captured output (bounded) — what the seats actually said, beside the verdicts.
  out.outputs = {};
  for (const u of out.units) {
    const o = await api.get(`/runs/${encodeURIComponent(runId)}/units/${u.ord}/output`);
    out.outputs[phaseOf(u)] = o.status === 200 ? String(o.json?.output ?? '').slice(0, 2000) : `HTTP ${o.status}`;
  }
  t.evidence(`${label}-run`, { session: view?.session ?? null, units: out.units.map(unitDigest), gates, deadSeatEscalations: out.deadSeatEscalations, denials: out.denials, guessedKinds: out.guessedKinds, outputs: out.outputs });
  t.evidence(`${label}-events`, out.events);
  return out;
}

/** Post-denial worktree state — what F-SMOKE-001 (the Linux floor denial) needs for triage from the artifact. */
export function worktreeEvidence(ctx, t, label, view) {
  const wd = view?.session?.workdir;
  if (typeof wd !== 'string' || !existsSync(wd)) return t.evidence(`${label}-worktree-after`, { workdir: wd ?? null, present: false });
  const env = ctx.env;
  const status = gitTry(wd, env, 'status', '--porcelain', '--untracked-files=all');
  const diffStat = gitTry(wd, env, 'diff', '--stat');
  const diff = gitTry(wd, env, 'diff', '--', 'src/add.js');
  const gitDir = gitTry(wd, env, 'rev-parse', '--absolute-git-dir');
  let addJs = null;
  try { addJs = readFileSync(join(wd, 'src', 'add.js'), 'utf8').slice(0, 600); } catch { /* absent */ }
  return t.evidence(`${label}-worktree-after`, {
    workdir: wd, present: true, gitDir: gitDir.stdout.trim() || gitDir.stderr.slice(0, 200),
    statusPorcelain: status.stdout.split('\n').filter(Boolean).slice(0, 60), statusExit: status.status, statusStderr: status.stderr.slice(0, 300),
    diffStat: diffStat.stdout.slice(0, 1500), addJsDiff: diff.stdout.slice(0, 1500), addJs,
    nodeModulesPresent: existsSync(join(wd, 'node_modules')), tmpScratchPresent: existsSync(join(wd, 'tmp', 'wicked-checks')),
  });
}

export async function run(ctx, t) {
  await ctx.ensureDaemon();
  const api = ctx.api();
  const env = ctx.env;
  if (!ctx.state.corpus) throw new Error('S04 needs S03 (the corpus + origin) — run --steps S03,S04');
  const corpus = ctx.state.corpus;
  const origin = ctx.state.origin;
  const shimOffset = ctx.shimCalls().length;
  // C5 host floor with the up-front governed-work bench (see HOST_FLOOR_BENCH_CORE_TS).
  const hostFloorBench = isC5Crew(ctx.versions) && Boolean(ctx.versions.coreTs && gte(ctx.versions.coreTs, HOST_FLOOR_BENCH_CORE_TS));

  const roster = await api.get('/roster');
  t.evidence('roster-before-launch', roster.json);
  const seats = roster.json?.roster ?? [];
  const byKey = Object.fromEntries(seats.map((s) => [s.key, s]));
  t.check('roster lists the five seats', ['claude', 'codex', 'copilot', 'opencode', 'pi'].every((k) => byKey[k]), Object.keys(byKey).join(','));
  t.check('claude signed_in + council_eligible', byKey.claude?.auth === 'signed_in' && byKey.claude?.council_eligible === true, JSON.stringify({ auth: byKey.claude?.auth, eligible: byKey.claude?.council_eligible }));
  t.check('opencode not_required (free tier) + council_eligible', byKey.opencode?.auth === 'not_required' && byKey.opencode?.council_eligible === true, JSON.stringify({ auth: byKey.opencode?.auth, eligible: byKey.opencode?.council_eligible }));
  t.check(`${JUDGE_SEAT_KEY} (the third live seat) listed + council_eligible`, byKey[JUDGE_SEAT_KEY]?.council_eligible === true, JSON.stringify({ auth: byKey[JUDGE_SEAT_KEY]?.auth, eligible: byKey[JUDGE_SEAT_KEY]?.council_eligible }));
  t.info('probe view of the seats to be benched', JSON.stringify(Object.fromEntries(BENCHED.map((k) => [k, { auth: byKey[k]?.auth, eligible: byKey[k]?.council_eligible }]))));
  t.info('pi credential', ctx.state.piCredential ? 'present (WICKED_SMOKE_PI_CREDENTIAL=1): the engine must learn not_installed from the ballot' : 'absent: pi benched by the launcher as signed out (the fresh-machine shape)');

  // The deliverGate WIRE (crew ≥ 0.7.33, api-types 0.37.0): `GET /health.capabilities.deliverGate`
  // is version-derived from the installed addon (≥ 0.7.24 keeps the engine gate). Untagged: on a
  // crew that declares the capability it must agree with the engine actually installed — a stale
  // studio composer promise ("pauses at the deliver gate") is exactly the composition drift this
  // smoke exists for. Older crews carry no `capabilities`; recorded, not judged.
  const health = await api.get('/health');
  const caps = health.json?.capabilities ?? null;
  const evCaps = t.evidence('health-capabilities', { crew: ctx.versions.crew, coreTs: ctx.versions.coreTs, capabilities: caps });
  if (ctx.versions.crew && gte(ctx.versions.crew, '0.7.33')) {
    const engineHasGate = Boolean(ctx.versions.coreTs && gte(ctx.versions.coreTs, '0.7.24'));
    t.check(`GET /health.capabilities.deliverGate == ${engineHasGate} (crew ${ctx.versions.crew} on core-ts ${ctx.versions.coreTs})`, caps?.deliverGate === engineHasGate, `capabilities: ${JSON.stringify(caps)}`, { evidence: evCaps });
  } else t.info('health.capabilities', caps ? JSON.stringify(caps) : `absent (crew ${ctx.versions.crew} predates the 0.7.33 wire)`);

  // ── the MIXED run ─────────────────────────────────────────────────────────────────────────────
  // S-L1 arm (F-RC1-131): one failing evaluator verdict, consumed by the first evaluator turn that sees
  // core #498's convention sentence. Removed again right after the run so no later step inherits it.
  const failOnceToken = env.WICKED_SMOKE_VERDICT_FAIL_ONCE ?? join(ctx.L.root, 'verdict-fail-once');
  ctx.state.sl1ShimOffset = shimOffset; // the gate handler counts answered FAILs from here
  writeFileSync(failOnceToken, 'wicked-smoke S-L1: the next evaluator turn answers VERDICT: FAIL once (F-RC1-131)\n');
  t.info('S-L1 arm', `verdict fail-once token written (${failOnceToken}); the evaluator turn that carries the core #498 convention consumes it`);
  const base = { problem: ISSUE_TEXT, workflow: 'bug', humanConfirm: 'before:1', deliver: 'pr', repoRef: ctx.state.repoId ?? 'corpus' };
  // QE acceptance (crew 0.9.3 / wicked-core#861): `bug` now requires an attributed QE PASS, and the
  // hermetic corpus has neither a QE ledger nor a code graph (its impact score fails closed at 100),
  // so a run that skips nothing parks at the deliver refusal for ever. S04 proves routing, the
  // verdict gate and delivery, not QE acceptance: on a crew that offers the override it takes the
  // explicit, labelled operator skip, and the skip itself is asserted on the run's receipt below.
  const qeSkip = caps?.qeAcceptanceOverride === true;
  const QE_SKIP_REASON = 'wicked-smoke S04: the hermetic corpus has no QE ledger; this step proves delivery, not QE acceptance';
  if (qeSkip) base.skipQeAcceptance = { reason: QE_SKIP_REASON };
  // POWER MODE (crew >= 0.16.11 runs repo launches in power mode unless the launch sends `power: false`;
  // `capabilities.powerMode` says this daemon serves it). S04 asserts the PHASED bug run (the preset
  // phases, the plan approval, one unit per phase), so it opts out explicitly; the power-mode bug run is
  // S11's. An older crew never sees the field.
  if (caps?.powerMode === true) base.power = false;
  t.info('power mode', caps?.powerMode === true ? 'power: false sent (S04 proves the phased path; S11 proves power mode)' : 'no capabilities.powerMode on this crew; nothing sent');
  t.info('QE acceptance', qeSkip ? `explicit operator skip sent (capabilities.qeAcceptanceOverride): ${QE_SKIP_REASON}` : 'no override on this crew; nothing sent');
  // crew 0.9.10 (operator ruling 2026-10-11): opencode is OPT-IN — the daemon's default launch roster
  // leaves it out. The mixed run's delivery path needs it as the verify unit's distinct judge, so the
  // run OPTS IN explicitly, the way an operator ticks it in the launch wizard: the full roster as
  // served. (Older crews' default roster was the same list, so nothing changes there.) The
  // `default` arm below proves the other side: a run that does not opt in escalates.
  const optInCrew = Boolean(ctx.versions.crew && gte(ctx.versions.crew, OPENCODE_OPT_IN_CREW));
  const consent = standInConsent(caps);
  t.info('stand-in choice', caps?.standIns === true ? 'capabilities.standIns: the followed runs send standIns: true (scope job); the no-judge and default-roster arms prove the refusal without it' : 'no capabilities.standIns on this crew; nothing sent');
  const mixed = await launchAndFollow(ctx, api, t, 'mixed', optInCrew ? { ...base, ...consent, clisJson: JSON.stringify(seats) } : { ...base, ...consent });
  const tokenStillArmed = existsSync(failOnceToken);
  rmSync(failOnceToken, { force: true });
  if (!mixed) return;
  ctx.state.bugRunId = mixed.runId;
  const calls = ctx.shimCalls().slice(shimOffset);
  t.evidence('shim-calls-mixed', calls.map((c) => ({ shim: c.shim, kind: c.kind, cwd: c.cwd, argvHead: Array.isArray(c.argv) ? c.argv.slice(0, 3) : null, acp: c.acp ?? null })));

  t.check('mixed run reached a terminal state within the budget', !mixed.timedOut && mixed.view !== null, `status ${mixed.view?.session?.status} after ${mixed.gates.length} gate(s)${mixed.aborted ? ' (aborted at the step ceiling)' : ''}`);
  checkStandInRecord(t, 'mixed run', mixed.view?.session ?? null, caps, t.evidence('stand-in-record-mixed', mixed.view?.session?.assurance ?? null), mixed.units);
  if (qeSkip) {
    const qe = mixed.view?.session?.assurance?.qe ?? null;
    t.check('QE acceptance: the run records the operator skip with its reason (skipped / operator)', qe?.status === 'skipped' && qe?.basis === 'operator' && String(qe?.reason ?? '').includes('hermetic corpus'), JSON.stringify(qe));
  }
  // PRESET era (wicked-core#864): `before:1` is manual mode. The engine never pauses before the
  // read-only scope step; it pauses ONCE after it, at the plan approval (wicked-core
  // scope_tests x1_manual_mode_pauses_once_after_the_scope_step_and_edits_wait_for_the_plan).
  const presetPlan = phaseOf(mixed.units[0] ?? {}) === 'pa-scope';
  const gateList = `gates: ${mixed.gates.map((g) => `${g.phase}/${g.kind}${g.kindSource === 'fallback' ? '?' : ''}/${g.decision}`).join(',')}`;
  if (presetPlan) t.check('manual mode (humanConfirm before:1) paused the run once after the scope step, at the plan approval (wicked-core#864)', !mixed.intakeGateSeen && mixed.gates.some((g) => g.kind === 'plan_approval' && g.unitIx === 1), gateList);
  else t.check('intake gate paused the run (humanConfirm before:1)', mixed.intakeGateSeen, gateList);
  t.info('gate kinds', mixed.gates.map((g) => `${g.phase}: ${g.kind} (${g.kindSource})`).join(', ') || 'none');
  const selected = eventsOfType(mixed.events, 'workflowSelected')[0];
  const phases = mixed.units.map(phaseOf);
  // Two plan eras, told apart by the plan's first unit:
  //  - DEF era (core-ts < 0.8.2): `bug` is a registered def; the plan is its phases + deliver and
  //    workflowSelected names all five units (F-090).
  //  - PRESET era (core-ts >= 0.8.2, wicked-core#864 X-MIG M1): `bug` is a built-in preset; the PA
  //    scopes it first (plan-1 = the one `pa-scope` unit), then the re-plan keeps the preset's phases
  //    in order, adds the floor phases the band requires, and ends with deliver.
  if (presetPlan) {
    const DEF_PHASES = ['triage', 'reproduce', 'fix', 'verify'];
    const FLOOR_PHASES = new Set(['design', 'architecture', 'review', 'security_review']);
    const inner = phases.slice(1, -1);
    const defOrder = inner.filter((p) => DEF_PHASES.includes(p));
    const extras = inner.filter((p) => !DEF_PHASES.includes(p));
    t.check('plan units == pa-scope, the preset phases in order (triage, reproduce, fix, verify) with only floor phases added, then deliver (wicked-core#864)', phases.at(-1) === 'deliver' && defOrder.join(',') === DEF_PHASES.join(',') && extras.every((p) => FLOOR_PHASES.has(p)), phases.join(','));
    t.check('workflowSelected.unitCount == 1 (the PA scope plan, before the re-plan)', selected?.unitCount === 1, JSON.stringify(selected ?? null).slice(0, 200));
  } else {
    t.check('plan units == the def phases (+ deliver): triage, reproduce, fix, verify, deliver (F-090)', phases.join(',') === 'triage,reproduce,fix,verify,deliver', phases.join(','));
    t.check('workflowSelected.unitCount == 5', selected?.unitCount === 5, JSON.stringify(selected ?? null).slice(0, 200));
  }

  // Seat routing. Two eras, told apart on the wire (`unitDistributed.routingMethod`) and by the
  // installed engine:
  //  - BALLOT era (core-ts < 0.7.33): a council per phase; the ledger learned codex / copilot from
  //    their round-1 ballots and the distribution never seated them.
  //  - TEAMED era (core-ts >= 0.7.33, wicked-core#590 S5): no ballot. A unit takes the first
  //    eligible seat; the launcher's probe benches what it can see (codex: its status command says
  //    "Not logged in"; pi: no credential). A seat that reads signed in but cannot work (copilot:
  //    quota) is found by its FIRST unit, benched for the run on its own refusal, and from core-ts
  //    0.7.34 (`seatBenched`) never handed another unit of the run; from crew 0.7.46 the bench is
  //    carried to the next launch (the roster reads it ineligible). The ballot assertions do not
  //    apply there; each is replaced by the teamed contract's equivalent below.
  const dist = eventsOfType(mixed.events, 'unitDistributed');
  const reasons = dist.map((d) => d.degradedReason).filter((r) => typeof r === 'string' && r !== '');
  const seatFailed = eventsOfType(mixed.events, 'councilSeatFailed').map((e) => ({ cli: e.cli, kind: e.kind, reason: e.reason, round: e.round, ord: e.ord }));
  const seatBenched = eventsOfType(mixed.events, 'seatBenched').map((e) => ({ ord: e.ord, cli: e.cli, reason: e.reason, source: e.source }));
  const reassigned = eventsOfType(mixed.events, 'unitReassigned').map((e) => ({ ord: e.ord, previousCli: e.previousCli, newCli: e.newCli }));
  const teamed = dist.some((d) => d.routingMethod === 'teamed') || Boolean(ctx.versions.coreTs && gte(ctx.versions.coreTs, '0.7.33'));
  const evSeats = t.evidence('seat-routing', { era: teamed ? 'teamed' : 'ballot', distributed: dist.map((d) => ({ ord: d.ord, cli: d.cli, routingMethod: d.routingMethod, degradedReason: d.degradedReason })), councilSeatFailed: seatFailed, seatBenched, unitReassigned: reassigned, deadSeatEscalations: mixed.deadSeatEscalations, denials: mixed.denials });
  const joined = reasons.join('\n');
  const routedTo = dist.filter((d) => d.routingMethod !== 'tool').map((d) => d.cli);
  t.info('routing era', teamed ? `teamed (core-ts ${ctx.versions.coreTs}; wicked-core#590 S5 — no ballots)${hostFloorBench ? '; C5 host floor: copilot / opencode benched for governed work up front (wicked-core#976)' : ''}` : `ballot (core-ts ${ctx.versions.coreTs})`);
  if (!teamed) {
    for (const seat of BENCHED) {
      const named = new RegExp(`\\b${seat}\\b`, 'i').test(joined);
      const failedBallots = seatFailed.filter((f) => f.cli === seat && f.round === 1).map((f) => f.reason ?? f.kind);
      // codex / copilot must be learned from the BALLOT (the F-7R2-006 ledger class). pi carries no
      // credential, so crew's launcher benches it BEFORE any ballot ("pi (signed out — launcher)") — a
      // different mechanism that works today, hence no finding tag on that check.
      const opts = seat === 'pi' ? { evidence: evSeats } : { finding: 'F-7R2-006', evidence: evSeats };
      t.check(`${seat} benched and NAMED in degradedReason (${seat === 'pi' ? 'launcher bench, crew standing' : 'ballot ledger, F-7R2-006 / F-7R3-001'})`, named, `named=${named}; round-1 ballots: ${failedBallots.join(',') || 'none'}; reasons: ${joined.slice(0, 200)}`, opts);
    }
    t.check('no unit routed to a dead seat (signed out / quota / not installed)', routedTo.every((c) => !BENCHED.includes(c)), `routed: ${routedTo.join(',')}`, { finding: 'F-7R3-001', evidence: evSeats });
  } else {
    // codex / pi: the launcher's probe sees them, so they are benched before routing and NAMED.
    for (const seat of LAUNCHER_BENCHED) {
      const named = new RegExp(`\\b${seat}\\b`, 'i').test(joined);
      t.check(`${seat} benched by the launcher and NAMED in degradedReason (teamed routing)`, named, `named=${named}; reasons: ${joined.slice(0, 200)}`, { evidence: evSeats });
    }
    t.check('no unit routed to a launcher-benched seat (codex signed out, pi not installed)', routedTo.every((c) => !LAUNCHER_BENCHED.includes(c)), `routed: ${routedTo.join(',')}`, { evidence: evSeats });
  }
  if (teamed && hostFloorBench) {
    // C5 host floor (core-ts >= 0.12.1): copilot and opencode are benched for governed work UP FRONT,
    // by the launcher, with the host-floor reason — named on the wire before any unit runs.
    for (const seat of ['copilot', 'opencode']) {
      const entry = joined.match(hostFloorEntryRe(seat))?.[0] ?? '';
      const named = entry !== '';
      t.check(`${seat} benched UP FRONT by the host floor and NAMED in degradedReason with the host-floor reason (needs_container_floor — launcher; wicked-core#976)`, named, `entry: ${entry.slice(0, 260) || 'not named'}`, { evidence: evSeats });
    }
    // …so no governed unit is ever seated (routed or re-seated) on a seat the host floor refuses, and
    // copilot never takes a worker turn. It may still be asked to JUDGE (ungoverned), where its quota
    // refusal benches it for every call — recorded, not required.
    const seated = [...dist.filter((d) => d.routingMethod !== 'tool').map((d) => ({ ord: d.ord, cli: d.cli, via: d.routingMethod })), ...reassigned.map((r) => ({ ord: r.ord, cli: r.newCli, via: 'reassigned' }))];
    const { entry: leftOutJudge, allowed } = floorSeats(mixed.leftOut);
    if (leftOutJudge) t.info('judge seat left out', `${leftOutJudge.seat} shares its CLI with ${leftOutJudge.sharesWith} (wicked-crew#2379): it takes no unit, and a stand-in of ${leftOutJudge.sharesWith} counts only with its own binding on the record and the consent given at the launch`);
    const offFloor = floorSeatProblems({ label: 'mixed', seated, leftOut: mixed.leftOut, request: mixed.request, session: mixed.view?.session, events: mixed.events, units: mixed.units });
    t.check(`every governed unit was seated on a host-floor seat (${allowed.join(', ')})${leftOutJudge ? `, or on a stand-in of ${leftOutJudge.sharesWith} that this job's record binds to that unit` : ''}; none routed or re-seated onto copilot / opencode`, seated.length > 0 && offFloor.length === 0, `routed: ${routedTo.join(',')}; re-seated to: ${reassigned.map((r) => r.newCli).join(',') || 'none'}${offFloor.length ? `; ${offFloor.join('; ').slice(0, 600)}` : ''}`, { evidence: evSeats });
    const ofRun = (c) => typeof c.cwd !== 'string' || !c.cwd.includes('/wicked-worktrees/') || c.cwd.includes(`/wicked-worktrees/${mixed.runId}`);
    const workerTurnsOn = (seat) => calls.filter((c) => c.shim === seat && (c.kind === 'worker' || c.kind === 'verdict') && ofRun(c)).length;
    t.check('copilot and opencode were never spawned for governed work (0 worker turns); codex was benched by the launcher and never spawned', workerTurnsOn('copilot') === 0 && workerTurnsOn('opencode') === 0 && !calls.some((c) => c.shim === 'codex' && c.kind !== 'noprompt'), `worker turns: copilot ${workerTurnsOn('copilot')}, opencode ${workerTurnsOn('opencode')}; shims called: ${[...new Set(calls.filter((c) => c.kind !== 'noprompt').map((c) => `${c.shim}/${c.kind}`))].join(',')}`, { evidence: evSeats });
    const copilotJudged = calls.filter((c) => c.shim === 'copilot' && c.kind === 'judge').length;
    t.info('copilot on the host floor', `judge turns ${copilotJudged}; seatBenched ${JSON.stringify(seatBenched.filter((b) => b.cli === 'copilot'))} (a judge-turn quota refusal benches it for every call; not required)`);
  } else if (teamed) {
    // copilot reads signed in, so nothing benches it before its first unit. Its first refusal must
    // bench it for the run, by name, on the wire (replaces "copilot benched and NAMED (ballot ledger)").
    // Its first refusal is a WORKER turn when distribution seated it on a unit (the def-era plan), or a
    // JUDGE turn when no unit went to it and it was first met rotating a unit's judge (the preset-era
    // plan, wicked-core#864: the units went to the other live seats). Either benches it for the run.
    const copilotBench = seatBenched.find((b) => b.cli === 'copilot');
    t.check('copilot (signed in, out of quota) benched in the run on its own refusal and NAMED on the wire (seatBenched, F-SMOKE-004)', copilotBench !== undefined && ['worker', 'judge'].includes(copilotBench.source) && /quota/i.test(String(copilotBench.reason)), `seatBenched: ${JSON.stringify(seatBenched)}`, { finding: 'F-SMOKE-004', evidence: evSeats });
    // …and from then on it is handed nothing: exactly one copilot turn (the one that found it dead),
    // and every later unit planned on it re-seated (replaces "no unit routed to a dead seat").
    // Every OTHER unit planned on copilot (all but the one whose refusal benched it) must be moved
    // off it on the wire (`unitReassigned {previousCli: 'copilot'}`) before it runs.
    // Only THIS run's turns: a worker turn runs in its run's worktree (`wicked-worktrees/<run id>`).
    // Another run in the window — S03's chained onboarding capture, which core-ts 0.7.47 (core#649 A)
    // no longer pauses — may seat a step on copilot too; that turn is not this run's (crew 0.9.1 smoke).
    const ofThisRun = (c) => typeof c.cwd !== 'string' || !c.cwd.includes('/wicked-worktrees/') || c.cwd.includes(`/wicked-worktrees/${mixed.runId}`);
    const copilotTurns = calls.filter((c) => c.shim === 'copilot' && c.kind !== 'noprompt' && ofThisRun(c)).length;
    const laterPlanned = dist.filter((d) => d.cli === 'copilot' && d.ord !== copilotBench?.ord).map((d) => d.ord);
    const reseatedOff = laterPlanned.filter((o) => reassigned.some((r) => r.ord === o && r.previousCli === 'copilot'));
    t.check('copilot was handed exactly ONE unit turn — after its refusal benched it, every later unit planned on it was re-seated on the wire (unitReassigned) and none was dispatched to it (F-SMOKE-004)', copilotTurns === 1 && reseatedOff.length === laterPlanned.length, `copilot turns: ${copilotTurns}; planned on copilot after the bench: ${laterPlanned.join(',') || 'none'}; re-seated off it: ${reassigned.filter((r) => r.previousCli === 'copilot').map((r) => `${r.ord}→${r.newCli}`).join(',') || 'none'}`, { finding: 'F-SMOKE-004', evidence: evSeats });
  }
  if (!teamed) {
    t.check('codex + copilot ballots were actually spawned (the engine had to learn, not the probe)', calls.some((c) => c.shim === 'codex') && calls.some((c) => c.shim === 'copilot'), `shims called: ${[...new Set(calls.map((c) => c.shim))].join(',')}`);
  } else if (!hostFloorBench) {
    // (On the C5 host floor the spawn contract is asserted with the up-front bench above.)
    // Replaces the ballot-spawn check: the probe-visible dead seat (codex) is never spawned; the
    // probe-INVISIBLE one (copilot) is, because only its own refusal can tell.
    t.check('copilot was actually spawned (the engine learned from its own refusal, not the probe); codex was benched by the probe and never spawned', calls.some((c) => c.shim === 'copilot' && c.kind !== 'noprompt') && !calls.some((c) => c.shim === 'codex' && c.kind !== 'noprompt'), `shims called: ${[...new Set(calls.filter((c) => c.kind !== 'noprompt').map((c) => c.shim))].join(',')}`, { evidence: evSeats });
  }
  t.check('no unit or judge was seated on a dead seat (no dead-seat escalation / denial) (F-7R3-001)', mixed.deadSeatEscalations.length === 0 && !mixed.deadSeatDenial, [...mixed.deadSeatEscalations.map((d) => (d.reassignedTo ? `${d.phase} on ${d.assignedCli} → reassigned to ${d.reassignedTo}` : `${d.phase}: judge on a dead seat (${d.via})`)), ...mixed.denials.filter((d) => DEAD_SEAT_RE.test(d))].join(' | ').slice(0, 400), { finding: 'F-7R3-001', evidence: evSeats });
  // pi from the WIRE (no shim exists to record a call): never routed, and every council outcome for it is the not-installed spawn failure or the launcher's bench.
  const piOutcomes = seatFailed.filter((f) => f.cli === 'pi').map((f) => `${f.kind}/${f.reason ?? '-'}`);
  t.check('pi never routed; its only council outcomes are not_installed / benched', !routedTo.includes('pi') && piOutcomes.every((o) => /spawn_failed\/not_installed|^benched\//.test(o)), `routed pi=${routedTo.includes('pi')}; outcomes: ${[...new Set(piOutcomes)].join(',') || 'none (benched by the launcher before any ballot)'}`);
  if (teamed) {
    // The bench outlives the run that found it (crew >= 0.7.46 carries the engine's `seatBenched`
    // for a bounded window): the roster the NEXT launch is built from reads copilot ineligible, with
    // the engine's cause, so a new run does not hand it a unit again.
    const after = await api.get('/roster');
    const copilotAfter = (after.json?.roster ?? []).find((s) => s.key === 'copilot') ?? null;
    const evAfter = t.evidence('roster-after-mixed-run', { status: after.status, copilot: copilotAfter });
    // On the C5 host floor copilot takes no governed unit, so only a JUDGE-turn quota refusal can
    // bench it in the run; when that happened the bench must be carried all the same, otherwise there
    // is nothing for the roster to carry (its up-front host-floor bench is per launch, not a cause).
    const copilotLearned = eventsOfType(mixed.events, 'seatBenched').some((e) => e.cli === 'copilot' && /quota/i.test(String(e.reason)));
    if (hostFloorBench && !copilotLearned) t.info('copilot after the run (F-SMOKE-005)', `not judged — on the C5 host floor copilot was never asked to work and never refused in this run; roster: ${JSON.stringify({ council_eligible: copilotAfter?.council_eligible, reason: copilotAfter?.council_ineligible_reason ?? null })}`);
    else t.check('after the run GET /roster reads copilot council_eligible: false, naming the engine\'s cause (the bench is carried to the next launch) (F-SMOKE-005)', copilotAfter?.council_eligible === false && /quota/i.test(String(copilotAfter?.council_ineligible_reason ?? '')), `copilot: ${JSON.stringify({ auth: copilotAfter?.auth, council_eligible: copilotAfter?.council_eligible, reason: copilotAfter?.council_ineligible_reason ?? null })}`, { finding: 'F-SMOKE-005', evidence: evAfter });
  }
  const escalationIsDeadSeat = mixed.escalation !== null && mixed.deadSeatDenial;
  t.check('no other failure escalation in the mixed run (a seam the shims could not carry)', mixed.escalation === null, mixed.escalation ?? '', escalationIsDeadSeat ? { finding: 'F-7R3-001', evidence: evSeats } : mixed.floorEscalation ? { finding: 'F-SMOKE-001', evidence: evSeats } : {});
  // ── S-L1: the evaluator-verdict gate (F-RC1-131; wicked-core #488 / #498, core-ts 0.7.27) ────
  const verdictRecords = calls.filter((c) => c.kind === 'verdict');
  const failAnswered = verdictRecords.filter((c) => c.verdict === 'FAIL').length;
  const passAnswered = verdictRecords.filter((c) => c.verdict === 'PASS').length;
  const verdictGateEvents = mixed.events.filter((e) => isVerdictGate(e, failAnswered));
  const firstGateIx = mixed.events.findIndex((e) => isVerdictGate(e, failAnswered));
  const deliverOrd = mixed.units.find((u) => phaseOf(u) === 'deliver')?.ord ?? null;
  const deliverDispatchedEarly = mixed.events.filter((e, i) => e.type === 'toolExecutorDispatched' && e.ord === deliverOrd && (firstGateIx < 0 || i < firstGateIx));
  const evVerdict = t.evidence('verdict-gate', { tokenStillArmed, failAnswered, passAnswered, verdictRecords, verdictGate: mixed.verdictGate, verdictGateEvents, deliverOrd, deliverDispatchedEarly: deliverDispatchedEarly.length, coreTs: ctx.versions.coreTs });
  if (verdictRecords.length === 0) {
    t.info('S-L1 arm', `no shim turn carried the core #498 evaluator convention (core-ts ${ctx.versions.coreTs} < 0.7.26) — the armed FAIL was never answered; the gate checks below read from the label`);
  } else {
    t.check('S-L1 arm: exactly one evaluator turn answered VERDICT: FAIL (the token was consumed once), the rest PASS', failAnswered === 1 && !tokenStillArmed && passAnswered >= 0, `FAIL ×${failAnswered}, PASS ×${passAnswered}, token still armed after the run: ${tokenStillArmed}`, { evidence: evVerdict });
  }
  t.check('S-L1: an evaluator VERDICT: FAIL parks the run at an escalation gate — gateEscalated.condition verdict_not_pass / denialSource evaluator_verdict — instead of being recorded PASS (F-RC1-131)', mixed.verdictGate !== null && verdictGateEvents.length >= 1, mixed.verdictGate ? `${mixed.verdictGate.phase} on ${mixed.verdictGate.assignedCli}: condition=${mixed.verdictGate.condition} denialSource=${mixed.verdictGate.denialSource} (approved once → retry)` : `no verdict gate; run ${mixed.view?.session?.status}; FAIL answered ×${failAnswered}`, { finding: 'F-RC1-131', evidence: evVerdict });
  t.check('S-L1: deliver was not dispatched ahead of the verdict gate (0 toolExecutorDispatched for the deliver unit before it) (F-RC1-131)', firstGateIx >= 0 && deliverDispatchedEarly.length === 0, `verdict gate at event #${firstGateIx}; deliver (ord ${deliverOrd}) dispatched ahead of it ×${deliverDispatchedEarly.length}`, { finding: 'F-RC1-131', evidence: evVerdict });
  // Only meaningful once the gate was seen (there is no approve, hence no retried turn, before it);
  // labelled all the same so a wrongly-recognised gate on an older engine reads as the label's
  // business, never as an untagged red leg.
  if (mixed.verdictGate !== null) t.check('S-L1: after the approve the retried evaluator turn answered VERDICT: PASS and the run went on (F-RC1-131)', passAnswered >= 1 && mixed.view?.session?.status === 'completed', `PASS ×${passAnswered}; status ${mixed.view?.session?.status}`, { finding: 'F-RC1-131', evidence: evVerdict });

  const mixedCompleted = mixed.view?.session?.status === 'completed';
  const routingClass = !mixedCompleted && (mixed.deadSeatEscalations.length > 0 || mixed.deadSeatDenial);
  t.check('mixed run completed (dead seats benched, live seats carried every unit and judge)', mixedCompleted, `status ${mixed.view?.session?.status}; ${mixed.denials.join(' | ').slice(0, 300)}`, routingClass ? { finding: 'F-7R3-001', evidence: evSeats } : mixed.floorEscalation ? { finding: 'F-SMOKE-001', evidence: evSeats } : {});
  if (!mixedCompleted) worktreeEvidence(ctx, t, 'mixed', mixed.view);

  // The wicked-core shim must report the ENGINE's crate semver (crew#275 skew guard). When the table
  // guessed wrong, the engine's own message names the real one — adopt it before the pipeline launch.
  const mismatch = [...mixed.denials, ...mixed.gates.map((g) => String(g.gate?.prompt ?? ''))].join('\n').match(/engine \(napi addon\) is (\d+\.\d+\.\d+)/);
  let semverCorrected = false;
  if (mismatch && mismatch[1] !== ctx.versions.engineSemver) {
    writeFileSync(join(ctx.L.root, 'core-semver.txt'), mismatch[1]);
    t.info('engine semver', `the table said ${ctx.versions.engineSemver}, the engine says ${mismatch[1]} — corrected for the pipeline launch (add the pair to ENGINE_SEMVER_BY_CORE_TS)`);
    ctx.versions.engineSemver = mismatch[1];
    semverCorrected = true;
  }

  // ── the PIPELINE half: on the mixed run when it completed, else on a live-seat rerun ─────────
  let pipe = mixed;
  if (!mixedCompleted && (routingClass || semverCorrected)) {
    const live = seats.filter((s) => s.key === 'claude' || s.key === 'opencode' || s.key === JUDGE_SEAT_KEY);
    t.info('pipeline rerun', `the mixed run could not complete because a unit/judge was seated on a dead seat (F-7R3-001) — re-launching with the three live seats only (claude, opencode, ${JUDGE_SEAT_KEY}) so the downstream seams are still exercised`);
    pipe = await launchAndFollow(ctx, api, t, 'live', { ...base, ...consent, clisJson: JSON.stringify(live) });
    if (!pipe) return;
  }
  const label = pipe === mixed ? 'mixed' : 'live';
  const pcalls = ctx.shimCalls().slice(shimOffset);
  const view = pipe.view;
  const events = pipe.events;
  const evRun = `<evidence>/S04/${label}-run.json`;
  t.check('pipeline run reached a terminal state within the budget', !pipe.timedOut && view !== null, `status ${view?.session?.status} after ${pipe.gates.length} gate(s)${pipe.aborted ? ' (aborted at the step ceiling)' : ''}`, { evidence: evRun });
  const pipeCompleted = view?.session?.status === 'completed';
  // F-SMOKE-001 (Linux): the pinned evidence floor's denial signature on the fix unit. When it is what
  // stopped the run, every downstream pipeline check is a CASCADE of that one finding and carries its
  // tag; on any other failure they stay untagged (a real regression must read FAIL).
  const floorDenied = !pipeCompleted && (pipe.denials.some((d) => /^fix \(/.test(d) && FLOOR_DENIAL_RE.test(d)) || pipe.floorEscalation?.phase === 'fix');
  const cascade = (extra = {}) => (floorDenied ? { finding: 'F-SMOKE-001', evidence: evRun, ...extra } : { evidence: evRun, ...extra });
  t.check('pipeline run completed', pipeCompleted, `status ${view?.session?.status}; ${pipe.denials.join(' | ').slice(0, 400)}`, cascade());
  // Before core-ts 0.7.25 a floor denial ended the run WITHOUT an escalation gate, so this check passed
  // there untagged (tagging it would have read as an unexpected pass). Since wicked-core#477 the denial
  // PAUSES at an escalation gate the harness cancels, so when THAT is the escalation the check is part
  // of the same cascade and carries its tag; any other escalation is still a regression.
  // A pipeline run whose ONLY escalations were units seated on a dead seat (reassigned to a live one)
  // is the F-7R3-001 class (ballot era, core-ts < 0.7.25) — with the third live seat the mixed run now
  // completes through those reassignments and IS the pipeline run, so the check carries that tag.
  const deadSeatOnly = pipe.escalation === null && pipe.deadSeatEscalations.length > 0;
  t.check('pipeline run: no failure escalation', pipe.escalation === null && pipe.deadSeatEscalations.length === 0, pipe.escalation ?? pipe.deadSeatEscalations.map((d) => `${d.phase} on ${d.assignedCli}${d.reassignedTo ? ` → ${d.reassignedTo}` : ''}`).join(','), pipe.floorEscalation ? cascade() : deadSeatOnly ? { finding: 'F-7R3-001', evidence: evRun } : { evidence: evRun });
  if (!pipeCompleted && pipe !== mixed) worktreeEvidence(ctx, t, 'live', view);
  t.info('pipeline gate kinds', pipe.gates.map((g) => `${g.phase}: ${g.kind} (${g.kindSource}) → ${g.decision}`).join(', ') || 'none');
  const reachedDeliver = pipe.units.some((u) => phaseOf(u) === 'deliver' && u.status !== 'pending' && u.status !== 'distributed') || pipe.deliverGateSeen || pipeCompleted;

  // The default posture never opts out of the gate: `session.auto_deliver` (api-types 0.37.0, absent
  // on an engine that predates the gate) must not read true on a launch that sent no `deliverGate`.
  t.check('session.auto_deliver is not true under the default posture (no deliverGate sent)', view?.session?.auto_deliver !== true, `auto_deliver: ${JSON.stringify(view?.session?.auto_deliver ?? null)}`, { evidence: evRun });
  // Governance posture — F-E2E-030: a gate of kind `deliver` (wire) paused the run before the push.
  // Judged only when the run got as far as the deliver phase; a run that died earlier says nothing
  // about the gate (the earlier failure is already on the record above).
  if (reachedDeliver) t.check('a human DELIVER gate paused the run before any push (F-E2E-030)', pipe.deliverGateSeen, `gates: ${pipe.gates.map((g) => `${g.phase}/${g.kind}`).join(',') || 'none besides intake'}`, { finding: 'F-E2E-030', evidence: evRun });
  else t.info('deliver gate', `not judged — the pipeline run ended before the deliver phase (${pipe.denials[0]?.slice(0, 160) ?? view?.session?.status})`);

  // Verify floor — F-E2E-029a: node_modules provisioned INTO the worktree, checks ran and passed.
  const checks = eventsOfType(events, 'repoChecksEvaluated');
  const evChecks = t.evidence('repo-checks', checks);
  const lastChecks = checks[checks.length - 1];
  const report = lastChecks?.report ?? lastChecks ?? null;
  const runsList = report?.runs ?? report?.checks ?? [];
  const installRan = Array.isArray(runsList) && runsList.some((r) => /install/i.test(String(r.name ?? r.check ?? '')));
  const workdir = view?.session?.workdir ?? null;
  const nodeModulesInWorktree = typeof workdir === 'string' && existsSync(join(workdir, 'node_modules'));
  // Since core-ts 0.7.25 (wicked-core#476) the CREATOR owes the floor: it runs in the fix phase, before
  // the pinned validator can deny, so `repoChecksEvaluated` is emitted and the install attempted even on
  // the Linux leg where the validator then denies (F-SMOKE-001) — these two checks left the cascade at
  // 0.7.25 (both passed on run 34798471429, ubuntu-latest). Whether the floor PASSED stays in it.
  const floorRunsFirst = gte(ctx.versions.coreTs ?? '0.0.0', '0.7.25');
  t.check('repo-checks floor ran (repoChecksEvaluated emitted)', checks.length > 0, `${checks.length} evaluation(s)`, floorRunsFirst ? { evidence: evChecks } : cascade({ evidence: evChecks }));
  t.check('repo checks passed', checks.length > 0 && (report?.passed === true || lastChecks?.passed === true), JSON.stringify(report).slice(0, 400), cascade({ evidence: evChecks }));
  t.check('node_modules provisioned INTO the run worktree (F-E2E-029a)', installRan || nodeModulesInWorktree, `install check in report=${installRan}; node_modules present now=${nodeModulesInWorktree} (${workdir})`, floorRunsFirst ? { evidence: evChecks } : cascade({ evidence: evChecks }));

  // Delivery — judged from the LOCAL bare origin first (the artifact), then the product's own word.
  const originBranches = branches(origin, env, 'wicked/');
  const runBranch = view?.session?.run_branch ?? null;
  const pushed = runBranch && originBranches.includes(runBranch) ? runBranch : null;
  const lsRemote = gitTry(corpus, env, 'ls-remote', '--heads', 'origin', runBranch ?? 'wicked/*');
  const ghCalls = pcalls.filter((c) => c.shim === 'gh');
  const prCreated = ghCalls.some((c) => c.argv[0] === 'pr' && c.argv[1] === 'create');
  const pushedFix = pushed ? gitTry(origin, env, 'show', `${pushed}:src/add.js`).stdout : '';
  const evDelivery = t.evidence('delivery', { runBranch, originBranches, lsRemote: lsRemote.stdout.trim().slice(0, 300), prCreated, ghCalls: ghCalls.map((c) => c.argv.slice(0, 4)), productDelivery: view?.session?.delivery ?? null, deliverOutputHead: (pipe.outputs?.deliver ?? '').slice(0, 400), deliverOutputBytes: (pipe.outputs?.deliver ?? '').length });
  t.check('run branch pushed to the local bare origin (git ls-remote evidence)', pushed !== null && lsRemote.stdout.includes(`refs/heads/${runBranch}`), `origin refs: ${originBranches.join(',')}; run_branch ${runBranch}`, cascade({ evidence: evDelivery }));
  t.check('gh shim opened the PR (no GitHub reached)', prCreated, ghCalls.map((c) => c.argv.slice(0, 2).join(' ')).join(' | '), cascade({ evidence: evDelivery }));
  t.check('the pushed branch carries the correction (src/add.js returns a + b)', /a\s*\+\s*b/.test(pushedFix), pushedFix.trim().slice(0, 120), cascade({ evidence: evDelivery }));
  const delivered = pushed !== null && prCreated;
  const productSays = view?.session?.delivery ?? null;
  // The product's wire value beside the evidence: when the branch IS on the origin and the PR WAS
  // opened but the wire says otherwise, that disagreement is F-SMOKE-003 (the deliver output cap).
  // Tagged UNCONDITIONALLY: a tag attached only on failure could never surface as UNEXPECTED-PASS, so
  // the label would outlive the fix; the finding is FLAKY, so a `delivered` reading prints as
  // "~ passed this time" (disclosure), never as a verdict.
  t.check('session.delivery agrees with the origin evidence (delivered ⇔ branch pushed + PR opened) (F-SMOKE-003)', delivered ? productSays === 'delivered' : productSays !== 'delivered', `product: ${productSays}; evidence: pushed=${pushed !== null} prCreated=${prCreated}; deliver output ${(pipe.outputs?.deliver ?? '').length} chars captured`, { finding: 'F-SMOKE-003', evidence: evDelivery });

  // F-087 — the files view never goes dark after completion. Observed by this harness (node ≥ 24
  // hosts): the route shells `git diff --no-index -- /dev/null <untracked file>` per untracked file
  // and answers 500 when one of the checks' compile-cache files under `tmp/wicked-checks/` cannot be
  // diffed — the same "not robust to what the worktree holds" class as F-087.
  const diff = await api.get(`/runs/${pipe.runId}/diff`);
  const evDiff = t.evidence('diff', { status: diff.status, source: diff.json?.source, bytes: diff.json?.diff?.length ?? null, truncated: diff.json?.truncated, error: diff.json?.error });
  t.check('GET /runs/:id/diff answers 200 after completion (F-087)', diff.status === 200, `status ${diff.status} ${diff.text?.slice(0, 200)}`, { finding: 'F-087', evidence: evDiff });

  // F-E2E-013 — a GET must not write into the customer's checkout.
  const snapshot = () => gitTry(corpus, env, 'status', '--porcelain', '--ignored=matching').stdout.split('\n').filter(Boolean).filter((l) => !/wicked-worktrees/.test(l));
  const before = snapshot();
  const acc = await api.get(`/runs/${pipe.runId}/acceptance`);
  t.evidence('acceptance', acc.json ?? acc.text);
  t.check('GET /runs/:id/acceptance 200', acc.status === 200, `status ${acc.status}`);
  const created = snapshot().filter((l) => !before.includes(l));
  t.check('acceptance read created nothing in the customer clone (F-E2E-013)', created.length === 0 && !existsSync(join(corpus, '.wicked-testing')) && !existsSync(join(corpus, '.wicked-qe')), created.join(',').slice(0, 300));
  // ── JUDGE DISTINCTNESS: no distinct judge left → the gate fails closed (core-ts >= 0.7.40) ────
  // The same mixed roster WITHOUT the third live seat: the verify unit's evaluator and its creator are
  // the two live seats, every other seat is dead (benched), so no identity-distinct judge remains.
  // wicked-core#774: that is a seat-failure DENY booked `judge_unavailable` (#780: its own gate
  // condition, naming the failed seats), never a skipped judge — evaluator ≠ creator is an invariant,
  // so the run must park with deliver undispatched. Older engines skipped the judge (UNGATED pass).
  if (ctx.versions.coreTs && gte(ctx.versions.coreTs, JUDGE_FAIL_CLOSED_CORE_TS)) {
    const rosterNow = (await api.get('/roster')).json?.roster ?? seats;
    // Before C5 the live parties are claude (creator) + opencode (evaluator) and the dropped seat is
    // the judge seat. On the C5 host floor the judge seat IS the evaluator (it rides the claude
    // carrier) and opencode — benched for governed work only — is the judge, so opencode is dropped.
    const judgeOnly = hostFloorBench ? 'opencode' : JUDGE_SEAT_KEY;
    const noJudgePool = rosterNow.filter((s) => s.key !== judgeOnly && s.key !== 'acp-smoke' && s.key !== 'chat-smoke');
    t.info('judge distinctness', `launching the bug run on ${noJudgePool.map((s) => s.key).join(', ')} (no ${judgeOnly}): the verify unit has no identity-distinct live judge`);
    // A stand-in crew refuses this launch before anything is created (no consent): the run never starts, so no
    // gate can be skipped. Which refusal it is (`stand_in_choice` or `no_usable_helper`) depends on whether a
    // signed-in seat may host a stand-in on this floor, so either is accepted when its body agrees with its own
    // preflight (`refusalProblem`). The preflight's judge row is recorded, not asserted: the launch sees seats that
    // only fail when called (codex 401, copilot quota) as judge candidates, so the judge shortage this arm makes is a
    // runtime fact. The runtime judge_unavailable gate stays proved on crews without the capability, and by
    // wicked-core's own judge tests; a consented no-judge run on a stand-in crew is wicked-ci#87.
    const nj = caps?.standIns === true
      ? await refusedUpFront(api, t, 'nojudge', { ...base, clisJson: JSON.stringify(noJudgePool) }, ctx).then((p) => { t.info('nojudge preflight judge row', JSON.stringify(p?.roles?.find((r) => r.role === 'judge') ?? null)); return null; })
      : await launchAndFollow(ctx, api, t, 'nojudge', { ...base, clisJson: JSON.stringify(noJudgePool) });
    if (nj) {
      const njFrames = nj.events.filter(isJudgeUnavailableGate);
      const njDeliverOrd = nj.units.find((u) => phaseOf(u) === 'deliver')?.ord ?? null;
      const njDeliverDispatched = nj.events.filter((e) => e.type === 'toolExecutorDispatched' && e.ord === njDeliverOrd).length;
      const njGate = nj.judgeUnavailableGate;
      const evNj = t.evidence('judge-unavailable', { gate: njGate, gateEscalated: njFrames, deliverOrd: njDeliverOrd, deliverDispatched: njDeliverDispatched, status: nj.view?.session?.status ?? null, denials: nj.denials, gates: nj.gates.map((g) => `${g.phase}/${g.kind}/${g.decision}`) });
      t.check(`no distinct judge left: the run parks at a judge_unavailable gate (gateEscalated.condition judge_unavailable) instead of skipping the judge (core-ts >= ${JUDGE_FAIL_CLOSED_CORE_TS}, wicked-core#774/#780)`, njGate !== null && njFrames.length >= 1, njGate ? `${njGate.phase} (ord ${njGate.ord}) on ${njGate.assignedCli}: condition=${njGate.condition} denialSource=${njGate.denialSource}` : `no judge_unavailable gate; status ${nj.view?.session?.status}; gates ${nj.gates.map((g) => `${g.phase}/${g.kind}`).join(',') || 'none'}`, { evidence: evNj });
      // wicked-core#902 (S04 ruling revised): a judge that answers without a PASS/REJECT verdict escalates
      // at once, naming THAT seat ("<seat> (judge gave no verdict)"), with no rotation onto the dead seats.
      // Either shape names the seats the gate could not use; neither may read as a rejection.
      const njText = njGate ? `${njGate.denial ?? ''} ${njGate.prompt ?? ''}` : '';
      t.check('the judge_unavailable gate names the seats it could not use: the dead seats, or the judge that gave no verdict (wicked-core#902), and the reason is not a rejection', njGate !== null && (/codex|copilot|pi/.test(njText) || /\(judge gave no verdict\)/.test(njText)) && !/validator rejected/.test(njText), njGate ? `${njGate.denial || njGate.prompt}`.slice(0, 300) : 'no gate', { evidence: evNj });
      t.check('no distinct judge left: deliver was never dispatched and the run did not complete', njDeliverDispatched === 0 && nj.view?.session?.status !== 'completed' && !nj.deliverGateSeen, `deliver (ord ${njDeliverOrd}) dispatched ×${njDeliverDispatched}; deliver gate seen ${nj.deliverGateSeen}; status ${nj.view?.session?.status}`, { evidence: evNj });
    }
  } else {
    t.info('judge distinctness', `not judged — core-ts ${ctx.versions.coreTs} < ${JUDGE_FAIL_CLOSED_CORE_TS} skips a judge with no distinct seat (the pre-wicked-core#774 UNGATED path)`);
  }

  // ── OPENCODE OPT-IN (crew >= 0.9.10): a run that does NOT opt opencode in never seats it ────────
  // The same bug run with NO clisJson: the daemon's default roster leaves opencode out, so with
  // claude (creator) and smoke-judge as parties and every other seat dead, the verify unit's judge
  // has no seat — the run parks at a judge_unavailable gate (never a skipped judge, never a
  // REJECT), deliver undispatched, and opencode is handed no turn.
  if (optInCrew) {
    const rosterNow = (await api.get('/roster')).json?.roster ?? [];
    const ocSeat = rosterNow.find((s) => s.key === 'opencode') ?? null;
    t.check('GET /roster marks opencode opt-in (optIn: true, "opt-in: known to stall") (crew >= 0.9.10)', ocSeat?.optIn === true && /known to stall/.test(String(ocSeat?.optInNote ?? '')), JSON.stringify({ optIn: ocSeat?.optIn ?? null, optInNote: ocSeat?.optInNote ?? null }));
    // A stand-in crew refuses this launch up front; its preflight names the default roster's seats: `signedIn` (the work
    // seats) and `benched` (wicked-core src/independence.rs: `launch_bench` over the launch roster only, so a roster
    // seat benched on the C5 host floor is listed there). opencode must be in neither.
    const df = caps?.standIns === true
      ? await refusedUpFront(api, t, 'default', base, ctx).then((p) => {
        const benched = Array.isArray(p?.benched) ? p.benched.map((b) => b?.seat) : null;
        t.check('a run that does not opt opencode in: the refusal\'s preflight does not start opencode (in neither preflight.signedIn nor preflight.benched)', p !== null && benched !== null && !p.signedIn.includes('opencode') && !benched.includes('opencode'), p ? `signedIn ${JSON.stringify(p.signedIn)}; benched ${JSON.stringify(benched)}` : 'no valid preflight');
        return null;
      })
      : await launchAndFollow(ctx, api, t, 'default', base);
    if (df) {
      const dfGate = df.judgeUnavailableGate;
      const dfDeliverOrd = df.units.find((u) => phaseOf(u) === 'deliver')?.ord ?? null;
      const dfDeliverDispatched = df.events.filter((e) => e.type === 'toolExecutorDispatched' && e.ord === dfDeliverOrd).length;
      const ocUnits = df.units.filter((u) => u.assigned_cli === 'opencode').map((u) => u.ord);
      const evDf = t.evidence('default-roster-no-opencode', { clis: df.view?.session?.clis ?? null, gate: dfGate, opencodeUnits: ocUnits, deliverDispatched: dfDeliverDispatched, status: df.view?.session?.status ?? null });
      t.check('a run that does not opt opencode in: opencode is not in its roster and is seated on no unit', !(df.view?.session?.clis ?? []).includes('opencode') && ocUnits.length === 0, `clis ${JSON.stringify(df.view?.session?.clis ?? null)}; opencode units ${ocUnits.join(',') || 'none'}`, { evidence: evDf });
      t.check('…and with no distinct judge left it parks at a judge_unavailable gate, deliver undispatched (no silent pass, no REJECT)', dfGate !== null && dfDeliverDispatched === 0 && df.view?.session?.status !== 'completed', dfGate ? `${dfGate.phase} on ${dfGate.assignedCli}: ${dfGate.condition}` : `no judge_unavailable gate; status ${df.view?.session?.status}`, { evidence: evDf });
    }
  } else {
    t.info('opencode opt-in', `not judged — crew ${ctx.versions.crew} < ${OPENCODE_OPT_IN_CREW} has opencode in its default roster`);
  }

  const ledgerErr = ctx.daemon.grepLog(/wicked-ledger\] SQLite write failed/, 0, 3);
  t.check('no "[wicked-ledger] SQLite write failed" in the daemon log', ledgerErr.length === 0, ledgerErr.join(' | ').slice(0, 300));
  t.evidence('shim-calls-all', pcalls.map((c) => ({ shim: c.shim, kind: c.kind, cwd: c.cwd })));
}
