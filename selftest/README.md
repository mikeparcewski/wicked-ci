# wicked-selftest (formerly wicked-smoke)

The wicked **product self-test**: one versioned suite that humans, pull-request CI, a governed run's floor and the
release smoke all run. They differ only in the **set** they install and the **profile** they select.

It installs a set of wicked artifacts into a hermetic temp root: `wicked-crew` with its bundled studio, the
`wicked-core-ts` engine addon, `wicked-bus` and the `wicked-garden` plugin. It boots an **ephemeral** daemon with shimmed
seats (no model calls, no credentials, no GitHub) and asserts the WIRE (HTTP JSON, engine events, the filesystem)
step by step. Then it tears everything down. Each step prints one line, `PASS` / `FAIL` / `EXPECTED-FAIL` with the
seconds and the evidence path. A run writes a JSON report and a GitHub step summary, and exits non-zero on any
`FAIL`.

The harness began as wicked-smoke, the artifact-level smoke of the published set. `wicked-smoke [options]` is still
an alias of `wicked-selftest run [options]`, with the same flags, steps and report. With no set flags, it runs exactly
what the smoke always ran: the PUBLISHED tarballs, what a customer's `npm i -g` composes.

### Sets: what gets installed

| Source | `--crew` / `--bus` / `--core-ts` | `--garden` |
|---|---|---|
| published (default) | an npm version or `latest`; for core-ts also `pinned`, whatever crew's range resolves (core-ts `latest` is the same as `pinned` today) | a git tag or `latest` |
| a local pack | a path to a `.tgz` | a path to a `.tgz`, or a directory (a git checkout is exported with `git archive HEAD`) |

A **set file** (`--set <file.json>`) names them together: `{"crew": "wicked-crew-0.18.8+st.abc1234.tgz", "garden":
"wicked-garden-def5678.tgz"}`. Relative paths resolve against the file's directory, and unknown keys are refused.
`wicked-selftest pack` writes one:

```bash
# Tier 1: build crew (with THIS studio bundled) and export garden from checkouts, then run the PR profile on them
node selftest/bin/wicked-selftest.mjs pack --crew-src ../wicked-crew --studio-src ../wicked-studio \
  --garden-src ../wicked-garden --out /tmp/st-packs --build-slot "build-slot --"
node selftest/bin/wicked-selftest.mjs run --set /tmp/st-packs/set.json --profile pr --keep --report-dir ./st-out
```

Every pack is built from `git archive HEAD` of each checkout, inside `--out`, so the checkout is only read. A checkout
with uncommitted or untracked changes is refused unless `--allow-dirty`, which records that they were left out.
`pack` runs the checkouts' own build (npm scripts, tsc, vite), so use it only on trees you trust (mains, your own
branch), or inside a sandbox. `run` never builds anything.

**Tier 2** adds the engine: `--core-src <wicked-core checkout>` runs `npm ci` + `npm run build` (napi build --platform
--release; cargo and a Rust toolchain must be on PATH) in `crates/wicked-core-ts` of the export, and packs that package
with the host's `.node` inside it, its version stamped `+st.<sha7>`, and no platform `optionalDependencies` or scripts.
The set names it as `coreTs`, so crew runs on the engine built from that tree. `--cargo-target <dir>` keeps the cargo
build where a cache can find it.

### Pull-request CI

`.github/workflows/selftest.yml` is the reusable workflow a product repo calls on its pull requests. The repo under
test is packed from the caller's tree at `github.sha` (the PR's merge commit), crew, studio and garden from their `main`
when they are not under test, and `run --set … --profile pr` runs on ubuntu. The engine is crew's published
wicked-core-ts pin (Tier 1) unless wicked-core is the repo under test (Tier 2): an unreleased engine change on core
main is not in a crew, studio or garden PR's set. The caller pins the workflow by
SHA and passes the same SHA as `wicked_ci_ref`:

```yaml
on: { pull_request: { branches: [main] } }
jobs:
  selftest:
    permissions: { contents: read, checks: write }   # checks: the advisory verdict's check run
    uses: mikeparcewski/wicked-ci/.github/workflows/selftest.yml@<sha>
    with: { under_test: crew, wicked_ci_ref: <sha> }   # crew | studio | garden | core
```

It is **advisory** by default: the run job (`… · advisory run`) stays green and writes the suite's real verdict as a
warning annotation, the job summary and the `overall` output. The verdict job then publishes a check run,
`wicked-selftest pr · core · ubuntu-latest · advisory verdict` (`<profile> · <under_test> · <os>[ · <suffix>]`), through the Checks API. Its **conclusion** is the verdict: `success`
only for PASS (or PASS with expected failures) from a run job that succeeded, and `neutral` for everything else
(FAIL, UNEXPECTED-PASS, COULD-NOT-RUN, a PASS with skipped steps, no verdict). Its title is the label (`FAIL U04`).
Neutral never blocks a merge, so a flake can't while the flake rate is measured. Read the verdict from that check
run's **raw conclusion**: only `success` is a suite PASS. GitHub counts `neutral` as passing for merge state and
required checks, so a PR whose verdict is FAIL still reads mergeable (CLEAN); a CI summary must report `neutral` as
"not a pass", not fold it into green. The check run is `success` only when the PR's own tree was tested (no
`head_ref`, not `pull_request_target`), and its name carries the OS (and `artifact_suffix`), so two calls on one
commit never share a check. The verdict job's display name repeats the label for name-only checks lists. The calling job must grant `checks: write` (a called workflow
can only narrow its caller's token); without it GitHub refuses to start the run, and a token that cannot write checks
(a fork's) fails the verdict job instead of hiding the verdict. `advisory: false`
makes a failure fail the job; make the check required in the repo's ruleset at the same time. wicked-ci's own CI calls
it with `head_ref: main` (the `main` set, Tier 1 and Tier 2), not advisory.

### Profiles: what runs

| Profile | Steps | For |
|---|---|---|
| `smoke` (default) | S01 S02 S03 S04 S11 S05 S06 S08 S09 S10 | the release smoke, as it always ran |
| `pr` | S01 S02 S03 S04 S08 U01 U02 U03 U04 U06 S10 | a pull request and a governed run's floor |
| `release` | every step except the opt-in S07 | the release train and the integrator's batch pass |
| `serve` | S01 S02 S03 | `wicked-selftest serve` (then the daemon is held open) |

A profile only selects steps. It never changes what a step asserts. `--steps` and `--profile` are exclusive.

### Studio journeys (U steps)

The U steps drive the **daemon's own studio** in Chromium (Python Playwright), against the same hermetic daemon the
API steps use. Each journey is the person's path to its terminal state, `journeys/<name>.py`, run by
`journeys/driver.py`. The driver records page errors, console errors, every response of 400 or more, and every non-GET
the UI sent (a journey proves what the PERSON's clicks sent, never what a script sent). It aborts every request to any
host but the daemon's origin. It takes the terminal-state screenshots at 1440x700 and 390x844 in Wicked Light and Wicked
Dark, under `evidence/<step>/`.

| Step | Journey | Passes when |
|---|---|---|
| U01 | open studio; the Nerve Center | the Desk's content and `/watch` render with no page error and no 500; the rail tile's tone equals the PAGE's tone; Estate's own entry (the hermetic daemon has no wicked-estate) reads down and is visible, and the page is not called all good |
| U02 | Helpers | `/roster` is the fixture roster; every seat has a row whose VISIBLE status agrees: eligible reads Ready, benched or signed out reads its unavailable state (never Ready), and a signed-out seat has a visible, enabled way forward |
| U03 | ask in chat | the UI opened a chat and sent the message; the answer is drawn under its visible question, has the stub's substance (not only an echo), and comes from the helper the person asked. In studio's conversation workspace the question and the finished answer are read from the SAME turn, and the name shown on the answer (wicked-studio#1671) must be the one the composer named, with the message sent to that helper alone and the reply its own; in the chat panel of a studio published before it (0.24.4 and earlier) the answer's own footer names its helper |
| U04 | a bug fix through studio, to delivery | Settings: QE acceptance off (labelled); New job → `/bug` → corpus → Review plan → the proposal's own Start, once its version has settled (the chat's card calls it "Review plan (proposal v2)"; approving the plan stays its own answer) (on a thin roster, a crew with wicked-crew#1884 asks the stand-in choice on the card: "Use stand-ins for this job", then Start, and the run's record must name that consent and label each stand-in, with no "approve as your own judgment" in place of the judge); the plan and every card answered in the UI (each decision waited on until its POST goes out); the run is completed, the run page shows the delivery, and the branch on the bare origin returns the sum |
| U05 | a broken test is named (`release`) | scenario `fix: break` adds a failing test; the run stops at a card that names it and offers a way forward, and delivers nothing |
| U06 | an imported steering rule is cited (`pr`) | Steering → More → Import rules… with a one-rule markdown doc; the rule is listed in force; a `/bug` run's rule-check card, opened as a person would, lists the rule, and the run's gate carries it; hermetic limit on that path: no judge the engine accepts for the rule check, so the rules read unchecked (the thin-roster card). When the Start asks the stand-in choice and the person takes stand-ins (as in U04), a stand-in judge checks the rules and no rules card comes: the person answers the cards until the run settles, then the run's consent and stand-in labels are checked (a stand-in that answered), the run's recorded rule check names the rule, and the run page's rules list shows it (the run has finished, so the list is read in the run's Details panel: "Evidence and record", then the Checks and Changes sections) |
| U07 | a stalled run reads stalled (`release`) | scenario `fix: stall` makes the fix turn sit silent and idle; with `workerStallMinutes` at 1 (escalation and the silent-turn rung off), `GET /system` and the Nerve Center's Runs row must say stalled, never working. EXPECTED-FAIL `F-CREW-1501` (the engine's 15 s working heartbeat re-arms crew's watchdog) |

A journey needs a Python with Playwright: `--python <path>` or `WICKED_SELFTEST_PYTHON` (browsers from
`PLAYWRIGHT_BROWSERS_PATH` or Playwright's default cache). Without one, the U steps are **SKIPPED** with the reason, and
the verdict line names them (`PASS — SKIPPED U01,U02,U03`); a skip is never a pass. A journey that leaves no result, or
no checks, is an ERROR.

### `wicked-selftest serve`: look at it yourself

```bash
node selftest/bin/wicked-selftest.mjs serve --set /tmp/st-packs/set.json --root /tmp/st-serve
```

`serve` boots the same hermetic daemon (profile `serve`: S01 S02 S03, or your own `--steps`), then holds it open with its
stub seats and the onboarded fixture repo. It prints the studio URL and writes `<root>/serve.json`. Stop it with
Ctrl-C, SIGTERM, or `touch <root>/stop`; the root is removed after, unless `--keep`. This is how a branch is seen
live before it is packaged: nothing reaches outside the root, and the operator's daemons are never touched.

## Why — the classes only visible in composition

Every finding below was green in its repo's own CI when it shipped.

| Class | Findings | Only visible when |
|---|---|---|
| Cross-repo wire composition | F-086 (campaign seam missing `health.usable`), F-E2E-011 (crew `clis: []` × engine empty-eligible bail), F-082 (d.ts template backticks), api-types camelCase drift | the SEEDED workflows launch against the REAL engine addon with the REAL roster shape the daemon hands it |
| Shared process state | F-E2E-021 (two SQLite libraries on one WAL → ghost WAL), F-087 (`GET /runs/:id/diff` 500 on a half-reaped worktree), F-E2E-012 (branch + worktree debris in the customer's clone) | after N launches on a real filesystem + one external `wicked-bus emit` |
| Seat routing | F-7R2-006, F-7R3-001 (quota-dead seat routed), F-088 | a roster with mixed auth: signed-in, signed-out, quota-exhausted, not-installed |
| Governance posture | F-E2E-030 (deliver with no human gate), F-089 (workflow detect-only), F-090 (sentence-fragment units) | launching with the DEFAULT posture and inspecting plan units + gates |
| Packaging | stale studio bundle marker, six napi packages, F-078 lockfile stubs, F-004 headless plugin path | on the PUBLISHED tarball, not the source tree |
| Silent failure | health green while the bus is dead (F-E2E-021), publish warnings dropped (F-E2E-002), `recentErrors` empty | asserting `/diagnostics` after fault injection |

## The steps

| id | name | what it asserts | findings |
|---|---|---|---|
| S01 | boot | `wicked-crew serve --port <free> --db <tmp>/state/core.db` → `/health` + `/diagnostics` component versions equal the installed packages (crew, core-ts, studio bundle); the studio index is served same-origin and its dist marker equals `components.studioBundle`; `recentErrors` empty | packaging |
| S02 | skills | `diagnostics.skills.state == published`, portable count == total, `findings == []`; then the snapshot's recorded rules identity is rewritten to an OLDER version and the daemon restarted → accepted (`published`) with exactly ONE `skills.stale-rules` warning, `current.rules.stale == true`; the boot publish's warnings vs `findings` | F-083, F-E2E-002 |
| S03 | onboard | `POST /repos` (register + onboard the corpus) → the run completes past distribution with `clis: []`, `sessionStarted.cliCount == 0`, every unit a Tool executor (`wicked-estate` shim spawned with the bound `{repo_root}`/`{code_graph_db}`), no "no eligible seat" refusal; then the customer-visible debris (`wicked/<run-id>` branch, `wicked-worktrees/`) — asserted as the customer sees it, labelled | F-E2E-011, F-E2E-012, F-E2E-012-WT |
| S04 | bug-run (mixed roster) | `POST /runs {workflow: bug, humanConfirm: before:1, deliver: pr}` (plus `power: false` on a crew that advertises `capabilities.powerMode`: S04 proves the PHASED run; S11 proves power mode) with claude (signed in), codex (401), copilot (quota), opencode (free tier), pi (absent), smoke-judge (a third live seat, last in the registry — the identity-distinct judge the verify unit needs from core-ts 0.7.40): plan units are whole phases `triage, reproduce, fix, verify, deliver` (F-090); **ballot era (core-ts < 0.7.33)**: codex / copilot / pi benched AND NAMED in `unitDistributed.degradedReason`, no unit routed to them; **teamed era (core-ts ≥ 0.7.33, wicked-core#590 S5 — no ballots)**: codex / pi benched by the launcher and NAMED, no unit routed to them; copilot (reads signed in, out of quota) is found by its first unit, benched for the run and NAMED by `seatBenched`, handed exactly ONE unit turn (later units re-seated, `unitReassigned`), spawned while codex never is, and after the run `GET /roster` reads it `council_eligible: false` with the engine's cause (carried to the next launch); a human gate before the deliver push; the repo-checks floor provisioned `node_modules` INTO the worktree and passed; the run branch landed on a LOCAL bare origin through the `gh` shim with the correction on it; `GET /runs/:id/diff` answers after completion; `GET /runs/:id/acceptance` writes nothing into the customer clone; **S-L1**: one armed `VERDICT: FAIL` from the evaluator seat parks the run at the `verdict_not_pass` escalation gate with deliver undispatched, approve retries and the seat answers PASS; **judge distinctness (core-ts ≥ 0.7.40, wicked-core#774/#780)**: a second short launch on the same roster WITHOUT smoke-judge (every distinct judge dead) parks at a `judge_unavailable` escalation gate naming the dead seats, deliver never dispatched, and is cancelled; **C5 host floor (crew ≥ 0.13.1, core-ts ≥ 0.12.1, wicked-core#976)**: copilot / opencode are benched for governed work UP FRONT and NAMED in `degradedReason` with the host-floor reason (`needs_container_floor` — launcher), every governed unit is seated on claude or `smoke-judge` (launched through `<root>/bin/judge-seat/claude`, the distinct evaluator), copilot / opencode take no worker turn and codex is never spawned; when crew's launch answer lists `smoke-judge` in `leftOut` as sharing claude's CLI (wicked-crew#2379: helpers of one CLI count once), `smoke-judge` takes no unit, and a stand-in counts only in the mixed run, with the launch consent recorded before the first unit and one `claude~<slot>` binding for exactly that unit as its evaluator, and that unit's gates label it and read independence `mixed` (`stand_in` on a step no other helper judges), never on the unit that writes the change (replacing the copilot one-turn / `seatBenched` / roster-carry contract, which needs copilot to be handed a unit); opencode is the distinct judge, so the no-judge launch drops opencode instead of `smoke-judge`; **stand-in crews** (`capabilities.standIns`, api-types 0.228.0, wicked-crew#1888): the mixed run sends `standIns: true` and its record must show the launch consent (`assurance.standInAware`, `standIn` scope `job` via `launch`) and a labelled `<base>~<slot>` binding for every stand-in seated; the no-judge and default-roster launches send no consent and are refused up front (409 `stand_in_choice` or `no_usable_helper`, the body agreeing with its own preflight, no run created: no `runId`, `GET /runs` unchanged, no seat turn; the default refusal's `preflight.signedIn` and `preflight.benched` exclude opencode), so the runtime `judge_unavailable` gate, its seat naming and the undispatched deliver are asserted only on crews without the capability (a consented no-judge run is wicked-ci#87) | F-090, F-7R2-006, F-7R3-001, F-SMOKE-004, F-SMOKE-005, F-E2E-030, F-E2E-029a, F-087, F-E2E-013, F-RC1-131 |
| S11 | bug-run (power mode) | Runs right after S04, on the same corpus and issue; needs S03. On a crew that advertises `capabilities.powerMode` (crew ≥ 0.16.11 runs repo launches in power mode by default): `POST /runs {workflow: bug, deliver: pr, power: true}` with the live seats (claude, opencode, smoke-judge) and the labelled QE skip → `session.power.on`; the build unit runs as one orchestrator session that hands off before the 12-turn cap (the seat shims answer the orchestrator protocol: the first turn applies the fix and ends `HANDOFF:`, a turn over a fixed tree declares `NO CHANGE NEEDED:`); the hand-off passes in one round (each step's last record passed or skipped); the run completes with no failure escalation; the human DELIVER gate pauses it before the push; `repoChecksEvaluated` is emitted; the run branch on the local bare origin carries `a + b` and the `gh` shim opened the PR; on a stand-in crew (`capabilities.standIns`) the launch sends `standIns: true` and the run records that consent and labels every stand-in it seated, as S04's mixed run. A crew without the capability: noted, nothing judged. |
| S05 | bus-health | 8 quick launches back-to-back with `GET /projects/:id/activity` between them and an external `wicked-bus emit` after each (the F-E2E-021 trigger sequence) → 0 "database disk image is malformed" lines in the daemon log; when the bus DOES break, `/diagnostics.recentErrors` must carry it. No WAL fault is injected: truncating the live WAL corrupted the bus that S10 certifies (wicked-crew#1050) | F-E2E-021 |
| S06 | campaign fan-out | `POST /testing/recon` over 2 corpus copies → 201, `campaignRegistered: true` (not the F-086 500), both siblings `awaiting_human` at intake on `GET /campaigns/:id`; then cancelled (no council convenes) | F-086 |
| S07 | interactive (opt-in) | the studio's doc-create path through crew's proxy answers honestly; the bridge is a cold `npx` fetch in v1, so this step is `--steps` opt-in — see TODO in the module | — |
| S08 | chat | the chat wire of the crew it installed. **crew ≥ 0.13.0 (C5 — ACP removed from the seats):** the path wire below on the HEADLESS seat `chat-smoke` instead of the ACP seat: the turn reaches the shim as a headless claude-carrier worker turn (`-p`, the gate hook's `--settings`, stream-json output), and the run shows `unitDistributed` to the seat, `governanceContextArmed`, `unitOutputDelta` and `unitOutputCaptured{governed, ok}` in place of the ACP handshake / `session/prompt` / `acpSessionStarted`; `usage` comes from the stream-json `result`. **crew ≥ 0.8.2 (an ask is a team path):** the ACP seat is re-written `enabled_for_council = true` and the daemon restarted with its defaults; a seat that cannot take a turn (codex) is refused BY NAME; `POST /chats {clis: [acp-smoke]}` → 201 with nothing warmed (no ACP call, no `path` yet, `singleSeat` disclosed); the FIRST message launches the run — 202 `{seats, turnId, runId, stepId: "answer-1"}`, `GET /chats/:id.path` names it with `pa: acp-smoke`; ONE `chatReply {ok: true, run_id, ord, turn_id}` for the PA (the shim's own answer, reached over ACP: handshake + `session/prompt`), the run's events on the ACP carrier for the seat, the transcript's one `user` + one `seat` record; a 20 s step → 202 `answer-2`, a send DURING it → 409 `turn_in_flight` naming the seat and the turn, the slow reply lands `ok: true` after the sleep and stamped, the refused send left no record; a follow-up → 202 `answer-3` on the same run; `DELETE` (End) → `chatClosed {reason: closed}`, `seats: []`, `messages: []`, the run `cancelled`. **crew < 0.8.2 (the pool wire), on a daemon booted with `WICKED_CHAT_TURN_SECS=5`:** `POST /chats` warms the seat (201; the daemon log says it was handed the skills snapshot); one turn → 202, `chatDelta` then `chatReply {ok: true}` with `usage`; a 20 s turn is cut at the 5 s budget → `chatReply {ok: false}` naming the seat, the budget variable and the re-seat remedy, the seat released; the next send with `targets: [acp-smoke]` re-seats it; `DELETE` → `chatClosed {reason: requested}`, `seats: []`, `messages: []` | F-2R2-009, F-RC1-110, F-RC1-112, F-RC1-113, F-RC1-116, F-A6-USAGE |
| S09 | packaging | `wicked-crew --version` prints three `<name> <version>` lines equal to the installed tree (F-003); the installed tree: the host's `wicked-core-ts-<platform>` package is present at the core-ts version and satisfies crew's pin; `dist/studio/index.html` present; nothing the roster displays (`headless_invocation`, `login_invocation`, `binary`) points outside the temp root | six-package train, F-004 |
| S10 | teardown | SIGTERM → exit within 10 s; `wicked-crew status` against the stopped daemon exits ≠ 0 with one remedy line and no stack (F-RC1-044); `bus.db` passes `PRAGMA integrity_check`; the temp root is removed (unless `--keep`) | F-E2E-021b, F-RC1-044 |

Each step is its own module under `lib/steps/` so a failing step names the seam.

## Run it locally

```bash
# defaults: crew latest, core-ts as crew pins it, bus latest, garden latest tag; S01..S04,S11,S05,S06,S08..S10
node selftest/bin/wicked-selftest.mjs run

# a pinned set, keep the root, collect the report + daemon log + evidence
node selftest/bin/wicked-selftest.mjs run --crew 0.7.33 --bus 2.3.4 --garden 12.35.0 \
  --keep --root /tmp/smoke-1 --report-dir ./smoke-out --assert-hermetic

# the PREVIOUS published set, explicitly pinned (the policy must read honestly there too)
node selftest/bin/wicked-selftest.mjs run --crew 0.7.32 --core-ts 0.7.23 --step-timeout 900

# one seam
node selftest/bin/wicked-selftest.mjs run --steps S03,S04
```

Host requirements: node ≥ 22, git, tar, `uv` (crew's skills seed runs `uv sync` for the garden
bundle and BLOCKS the publish without it — the harness exposes the host `uv` through a passthrough
wrapper, never the host PATH), and on Linux `bubblewrap` (the engine's checks sandbox; the workflow
installs it). `npm run check` inside `selftest/` parses every module and the step registry offline.

Options: `--crew --core-ts --bus --garden --steps --root --reuse-root --keep --report --report-dir
--expect-fail --expect-fail-steps --no-expect-fail --allow-unexpected-pass --assert-hermetic
--step-timeout --verbose` (`--help` for the details). `--core-ts <v>` re-pins `wicked-core-ts`
INSIDE the installed crew tree (what a customer's `npm update` composes); `pinned` (default) takes
whatever crew's range resolves — S09's "crew's pin resolves to the installed" check is the intended
signal when a caller pins outside that range. The report is `<root>/report.json`, copied to
`--report-dir`, or to `./wicked-smoke-report.json` when the root is removed without one.
`--step-timeout` raises the built-in ceilings (S01 300 s — also the daemon's boot wait, S04 540 s, S11 540 s,
S05 420 s); a step that hits its ceiling is ABORTED (its wait loops stop), reported `ERROR`, and the
run continues. A COLD first boot publishes the garden bundle (`uv sync` of its pyproject): 5 s on a
hosted runner, 11 minutes on a loaded workstation (load ≈ 30) — raise `--step-timeout` there.

## Hermetic by construction

Everything lives under ONE temp root (default `$RUNNER_TEMP` or the OS temp dir; `--root` to choose;
a non-empty root is refused unless `--reuse-root`): `HOME`, `CLAUDE_CONFIG_DIR`, `WICKED_HOME`,
`WICKED_WORKER_HOME`, `WICKED_BUS_DATA_DIR`, `WICKED_CREW_SYSTEM_SETTINGS`, `WICKED_WORKFLOWS_DIR`,
`WICKED_INTERACTIVE_ROOT`, the npm prefix and cache, the git config — and `TMPDIR` on macOS and
Windows. **On Linux `TMPDIR` is the SYSTEM temp dir by design**: the engine's validator and checks
sandboxes are `bwrap … --tmpfs <std::env::temp_dir()>` with the run dir re-bound inside, and a TMPDIR
under the run root masked the engine's own scratch there (the pinned evidence floor answered "no
coverage report was produced" on ubuntu while macOS passed); Linux therefore runs the configuration
wicked-crew's own deliver e2e uses — what the engine writes under `/tmp` is ephemeral runner state,
and `--assert-hermetic` does not cover `/tmp` there. The PATH the daemon sees is: the shim dir, the temp npm prefix, the
node that runs the harness, and the SYSTEM directories only — never `~/.local/bin`, `~/.cargo/bin` or
a package manager's bin (so a real `claude`, `codex` or `pi` on the host is unreachable). Host tools the
product needs (`uv`, `python3`) reach the run through per-binary passthrough wrappers.
`--assert-hermetic` snapshots the mtimes/sizes under your real `$HOME` before the install (a FULL
bounded walk under the directories the wicked family and the CLIs write — `.claude .config .wicked*
.npm .codex .copilot .pi .local .cargo …` — so an in-place edit of `~/.config/wicked-council/clis.toml`
or a new file four levels down in a plugin cache is caught; `~/Library` is recorded to its
grandchildren; every other top-level directory by its own mtime; entries are visited sorted so the
per-root entry budget cuts at the same place in both snapshots) and
fails the run if anything changed; a `--root` placed under `$HOME` is excluded from the scan. Three
classes are reported as `noise` (printed, kept in the JSON `hermetic.noise`, verdict unchanged) and
are NOT leaks: anything under the macOS user media folders `Movies Music Pictures Public` — a hosted
macOS runner's own daemons write there during a run (`photoanalysisd` under `~/Pictures/Photos
Library.photoslibrary/…`, selftest run 34744141719; a bare mtime move on `~/Movies`, run 34722047107),
nothing wicked does; Apple's own state under `~/Library` — the scan watches only the subtrees a
third-party tool writes to (`Application Support`, `Caches`, `Preferences`, `Logs`, `LaunchAgents`,
`Python`, `pnpm`, `Developer`, `Containers`, …) and inside them treats `com.apple.*`,
`group.com.apple.*`, UUID-named and a few named Apple leaves as noise (a hosted macOS runner churns
`Preferences/com.apple.*.plist`, `Caches/com.apple.*`, `Biome`, `Daemon Containers` for the whole
run — selftest 34746373419), so `~/Library/Caches/ms-playwright (new)` or
`~/Library/Application Support/<tool>` is still `changed`; and a directory whose own mtime moved while
none of its recorded direct children changed, or whose changed descendants are all noise (a
directory's mtime moves only when a direct child is added, removed or renamed — a child created and
removed during the run, or Apple's; the runner does that to `~/Library` itself, run 34745299650). A
leak leaves a file, and a recorded file that is new, removed or modified is still `changed`; a bare
mtime move on a directory whose children were NOT recorded (deeper than the record, or past the
entry budget) stays a real change. On a shared
workstation the scan reports OTHER processes' writes
too (a live daemon's WAL files, another session's tool caches) — it is designed for a dedicated
runner, where it is always on.

**The seat floor (crew ≥ 0.13.0, C5).** A C5 daemon runs governed seats in containers by default and
REFUSES a governed run on a host with no container runtime (a hosted macOS runner has none; the
hermetic PATH hides a workstation's). Every daemon start on a C5 crew therefore carries
`WICKED_SEAT_FLOOR=host` — the labelled interim host floor the operator's own daemon runs, where each
unit runs its CLI's headless mode on the wrapped carrier (`lib/env.mjs` `seatFloorEnv`). Older crews
read no floor variable and get none.

## What is stubbed (and what is not)

Real: the published crew daemon, the published core-ts engine addon (plan → distribute → councils →
gates → repo-checks floor → deliver script), the published bus, the published garden bundle (seeded and
published by the daemon's own skills store), git, the studio dist.

Shimmed (`selftest/shims/*.mjs`, launched through `sh`/`.cmd` wrappers that carry the absolute node path):

| binary | behaviour | why |
|---|---|---|
| `claude` | signed in; ballots vote option 1, judge turns `PASS … PASS`, the `fix` phase corrects `src/add.js`, read-only phases print prose | the one live seat; plain-text stdout rides the engine's passthrough adapter |
| `opencode` | free tier (no credential); same answers as claude | a second live seat so the evaluator can be identity-distinct from the creator |
| `codex` | credential file present, every turn exits 1 "Not logged in … 401" | the engine must learn `not_logged_in` from the ballot, not the probe |
| `copilot` | credential present, every turn exits 1 "exceeded your monthly quota" | the engine must bench `quota_exhausted` |
| `pi` | NOT on PATH | `not_installed` from the spawn error |
| `acp-agent` (seat key `acp-smoke`) | speaks ACP over stdio: `initialize` → `session/new` → `session/prompt` answered with two `agent_message_chunk` deltas and a result carrying `usage`; sleeps `WICKED_SMOKE_ACP_SLEEP_MS` (env) or a per-prompt `smoke-acp-sleep-ms=<n>` token first; every JSON-RPC method recorded | the chat carrier (S08): a chat warms its seats over ACP, and until a seat spoke it a turn could not complete in the smoke — the F-RC1-110/111/112 class landed live. Council-disabled and work-ineligible in the overlay (`seat_eligible_for_work = false`, explicit) so S04's roster is unchanged |
| `chat-agent` (seat key `chat-smoke`, crew ≥ 0.13.0) | headless: a worker turn sleeps for a `smoke-acp-sleep-ms=<n>` token, then answers in claude's stream-json (`assistant` text + a `result` with `usage`) when `--output-format stream-json` is in argv, plain text otherwise; launched through `<root>/bin/chat-seat/claude`; council-disabled and work-ineligible (both flags explicit) until S08 | the chat carrier on a C5 crew: ACP is gone from the seats, and on the host floor the engine runs a governed unit only on a binary whose file stem is `claude` (its gate hook) or a bounded codex — any other seat is refused `needs_container_floor` |
| `smoke-judge` | a custom registry key crew has no credential rule for (`auth: unknown`, council-eligible); answers like claude; written LAST in the overlay so routing is unchanged | from core-ts 0.7.40 a unit's judge must differ from the unit's seat AND its creator, and a benched-out judge pool fails closed (`judge_unavailable`) — with two live seats the verify unit had no judge (crew 0.8.5 release smoke, run 37762305091). On a C5 crew it launches through `<root>/bin/judge-seat/claude` (a claude-stem binary keeps the host floor's per-call check), so it carries governed units as the evaluator distinct from claude, and opencode judges. |
| `gh` | `pr create` prints a URL on a reserved host; `api user` prints an identity | the deliver phase opens its "PR" without GitHub |
| `wicked-estate` | records argv, exits 0 | onboarding's two tool phases run without an estate binary |
| `wicked-core` (CLI) | answers `gate-hook --protocol-version` with the protocol line; allows any hook call | the WRAPPED claude carrier probes it to arm input governance and fails the unit without it ("could not arm input governance: could not run `wicked-core gate-hook --protocol-version`", observed on 0.7.32) — the engine itself is the napi addon inside crew, never shimmed |

Every seat shim answers five prompt kinds, recognised from the prompt text the engine builds: a council
BALLOT (`RECOMMENDATION: 1 …`), an agent JUDGE (`PASS … PASS`), the FAILURE-TRIAGE judge
(`DECISION: ESCALATE`), a RULE CHECK, and a WORKER turn (prose; the `fix` phase corrects `src/add.js`). Every
invocation is recorded in `<root>/shim-calls.ndjson` with its kind and cwd.
The RULE CHECK (core-ts ≥ 0.15.32, wicked-core#1317) is matched first and recorded as `kind: rules`, so S04
never counts a rule judge as a governed worker turn. The engine asks for one `RULE <id>: …` line per steering
rule inside a `BEGIN VERDICTS <nonce>` … `END VERDICTS <nonce>` block. The shims answer it the way the
engine's stub runner does: on the change and at delivery each rule is N/A, naming the changed files the
change prompt lists; a process rule is N/A. POL-2101's record clause has no N/A: the judge looks in each step
record for the whole `Stack check:` sentence that every `_lib.mjs` worker turn ends with, and answers KEPT
quoting it, or BROKEN naming the record without it.
An EVALUATOR turn — a worker prompt carrying core #498's convention sentence (`||| VERDICT (evaluator
unit): make the LAST line of your output exactly VERDICT: PASS or VERDICT: FAIL …`, core-ts ≥ 0.7.26) —
ends with `VERDICT: PASS` (recorded as `kind: verdict`); while the token file named by
`WICKED_SMOKE_VERDICT_FAIL_ONCE` exists, the first such turn consumes it (a rename) and ends
`VERDICT: FAIL` with a finding above the line — how S04 proves the evaluator-verdict gate (F-RC1-131).

The shimmed seats are pinned through a council registry overlay the harness writes into the hermetic
`$HOME/.config/wicked-council/clis.toml` (the registry's documented wholesale-replace hatch): each
record names the ABSOLUTE shim path and — for the five v1 seats — carries no `[cli.acp]` block, so every
unit turn runs on the wrapped one-shot carrier; the sixth record, `acp-smoke`, is the exception: a NEW key
(the merged registry appends it) whose `[cli.acp]` names the ACP-speaking shim with
`acp_input_governance = true` (the engine dispatches a path's `answer-N` step — `executes_code: false` — to
a seat only when its ACP adapter is admitted to input governance; without it the unit is REFUSED) and
which is `enabled_for_council = false` and `seat_eligible_for_work = false` so S04's mixed roster
stays mixed: the chat seat neither votes nor is seated for a unit (the C5 `chat-smoke` record carries
the same two flags). The work flag is explicit because from crew 0.15.2 (crew#916) the two roles are
read separately and an omitted `seat_eligible_for_work` means true: the engine re-seated S04's review
units onto the chat seat, whose shim prints no `VERDICT:` line. S08 re-writes both flags `true`
before its own restart on crew ≥ 0.8.2, where a chat admits only council-enabled seats and its
`answer-N` step is a unit (S08 is the last step that convenes a seat). Two live observations on crew 0.7.32
make the overlay necessary rather than cosmetic —
the daemon prepends its bundled ACP bridges' `node_modules/.bin` to PATH, and that directory carries a
REAL `codex` (`@openai/codex`, a dependency of `codex-acp`) that would win over any shim and call
OpenAI; and an ACP auth refusal on a worker turn is not retried on the wrapped carrier. `pi` is not
overlaid: its bare built-in name must fail to resolve.

The ACP transport is shimmed for ONE seat only (`acp-agent`, above): the real bridges
(`claude-agent-acp`, `opencode acp`, `codex-acp`) are never spawned — the five v1 seats have no
`[cli.acp]`. Not shimmed: `wicked-interactive` (crew spawns it via `npx`, a network fetch) — S07 is
opt-in.

## The expected-fail labelling rule

A check may be tagged with the acceptance finding it detects. `lib/expect.mjs` holds the policy: for
the INSTALLED versions, which findings are KNOWN to still be present. A tagged check that fails is
reported `EXPECTED-FAIL (<finding>: <reason>)` — printed, in the report, never a red job, never
silently skipped. A tagged check that PASSES while its finding is still expected to fail is reported
**`UNEXPECTED-PASS — retire the label`** (step line, JSON `unexpectedPasses`, step summary) and fails
the run with exit 3 unless `--allow-unexpected-pass`: the product changed (or the label was wrong) and
the policy must move the same day. One exception, declared per finding (`FLAKY` in `lib/expect.mjs`):
a class whose failure is timing-dependent in the product — F-7R2-006 / F-7R3-001 fail on every unloaded
runner but the ledger DOES bench a dead seat when its later ballot rounds also fail, which a slow host
makes likely; F-SMOKE-003's PR URL sometimes survives the transcript cap; F-087's diff route answered
200 on one node-26 run in three; F-E2E-021's WAL race stayed clean on 1 of 13 loops on crew 0.7.32 —
reports an unexpected pass
as `~ passed this time … timing-dependent` (printed, in `unexpectedPasses` with `flaky: true`) without
changing the verdict. Rules today, keyed to the REAL fix versions (npm latest 2026-09-14: crew 0.7.34
pinning core-ts ^0.7.25 / bus ^2.3.4 / studio ^0.5.9). There is no placeholder bound any more: the
old `0.7.99` ("no fix version yet") expired silently when crew 0.8.0 published, so an open finding is
keyed to the version it was observed on and moved the day its fix publishes; `npm run check` pins the
edge of the rules that were re-bound):

| finding | expected on | rule |
|---|---|---|
| F-RC1-044 | crew < 0.7.35 | `wicked-crew status` with the daemon down prints the `TypeError: fetch failed` stack (and a non-2xx body as JSON, exit 0) instead of one remedy line + exit 1 (S10, after SIGTERM) — FIXED in crew 0.7.35 (`daemonFetch`); labelled ahead of the publish (FIX-IT-ALL L10-7) so the fixed set must PASS |
| F-003 | crew < 0.7.35 | `wicked-crew --version` answers "Unknown command" instead of the three `<name> <version>` lines of THIS install (S09, compared to the installed tree) — FIXED in crew 0.7.35 |
| F-RC1-131 | core-ts < 0.7.27 | an EVALUATOR unit whose output ends `VERDICT: FAIL` (or has no verdict line) is recorded PASS and the run proceeds to deliver (wicked-core #488, the false-pass class). S04 arms ONE failing verdict through the `WICKED_SMOKE_VERDICT_FAIL_ONCE` token the seat shim consumes and asserts the gate (`gateEscalated.denialSource: evaluator_verdict`; `condition: verdict_not_pass` counts only when the shim log shows the armed FAIL was answered — that condition also names the layer-2 judge's denial on older engines) + 0 `toolExecutorDispatched` for deliver ahead of it — FIXED in core-ts 0.7.27 (FIX-IT-ALL L1 PR-1A); labelled ahead of the publish, so the fixed set must PASS and a stale label reads UNEXPECTED-PASS |
| F-RC1-113 | core-ts < 0.7.26 — FIXED on the 0.7.35 set (wicked-smoke run 34865500000; wicked-ci #31) | a chat seat is warmed with `SkillsDelivery::None` (wicked-core #487 / crew #563): no "handed skills gen" line in the daemon log, no `WICKED_GARDEN_ROOT` on the seat, so the garden skills are unreachable from a chat (S08) |
| F-RC1-110 | core-ts < 0.7.26 — FIXED on the 0.7.35 set (wicked-smoke run 34865500000; wicked-ci #31) | a chat turn cut at `WICKED_CHAT_TURN_SECS` reads `seat '<cli>' turn ended TimedOut: …` — the budget variable and the re-seat remedy are unnamed (crew #562); the cut itself, the seat being named and released, and the `targets` re-seat are asserted UNTAGGED (S08) |
| F-RC1-112 | crew < 0.7.35 — FIXED on the 0.7.35 set (wicked-smoke run 34865500000; wicked-ci #31) | `GET /chats/:id` carries no `messages`: the transcript exists only in the tab that asked (crew #503 = F-085) (S08, after a turn and after close) |
| F-RC1-116 | crew < 0.7.35 — FIXED on the 0.7.35 set (wicked-smoke run 34865500000; wicked-ci #31) | `chatReply` carries no `usage` although the shim reports it on the prompt result — chat turns are unmetered on the wire (wicked-core #412, chat half) (S08) |
| F-A6-USAGE | crew ≥ 0.8.2 (OPEN — wicked-crew#824; move the bound to the fix version when it publishes) | a path turn's `chatReply` carries no `usage` — the ask relay folds the answer unit's output and the unit frames carry none, so a path turn is unmetered on the wire (F-RC1-116's claim on the new wire) (S08, path wire) |
| F-E2E-021 | crew < 0.7.33 (FLAKY) | the bus WAL loop after `GET /projects/:id/activity` + external emit, and its absence from `recentErrors` (S05) — FIXED in crew 0.7.33 (#541 one SQLite library per db file per process, #542 connection-fatal bus errors reach `recentErrors`): S05 PASSES there and is EXPECTED-FAIL on 0.7.32, where the malformed loop is observed on 12 of 13 runs (a clean loop is a disclosed flaky pass, not a verdict) |
| F-E2E-030 | core-ts < 0.7.24 | no human gate before the deliver push under `humanConfirm: before:1` (S04) — the gate landed in the ENGINE (core-ts 0.7.24 `should_pause` before a `deliver` Tool unit), so the rule is keyed to the addon. crew 0.7.33 adds the WIRE around it (`deliverGate` on `POST /runs`, `GET /health.capabilities.deliverGate`, `session.auto_deliver`) — S04 asserts that wire untagged whenever crew ≥ 0.7.33 is installed: the capability must equal (core-ts ≥ 0.7.24) |
| F-E2E-002 | crew < 0.8.6 (FIXED in crew 0.8.6 — one `skills.publish-warning` finding per publish warning) | publish warnings dropped from `/diagnostics.skills.findings` (S02) — the 0.7.33 CHANGELOG carries no fix; an earlier bound of 0.7.33 was a guess |
| F-E2E-012 | every version (by design) | tool-only onboarding keeps `wicked/<run-id>` (S03) — retention, F-7R2-013 |
| F-E2E-012-WT | core-ts < 0.15.49 (FIXED in core-ts 0.15.49, wicked-core#1851: run trees are minted beside the checkout) | the run's worktree sits inside the customer's clone at `wicked-worktrees/` (S03) |
| F-7R2-006 / F-7R3-001 | core-ts < 0.7.25 (FIXED in core-ts 0.7.25 — wicked-core #473 bench-on-abstention; FLAKY while the rule is active) | **observed by this harness on 0.7.23 AND 0.7.24 (crew 0.7.32 and 0.7.33)**: codex failed every round-1 ballot `not_logged_in`, copilot `quota_exhausted` (both classified on `councilSeatFailed.reason`), the dispatcher's own bench answered round 2 with `benched`, and the distribution's ballot ledger benched neither — `degradedReason` named only the launcher-benched seat and `evaluator_distinct` / the judge rotation seated units and judges on the dead codex/copilot. **On core-ts 0.7.25 (crew 0.7.34, run 34798471429) codex and copilot were benched and NAMED and no unit was routed to a dead seat on ubuntu AND macos** — the placeholder bound moved to the real fix version the same day; the smoke still reassigns to a live seat at the escalation gate on the older sets. |
| F-SMOKE-004 | core-ts 0.7.33 (FIXED in core-ts 0.7.34 — wicked-core#689) | **observed by the crew 0.7.45 release smoke (run 36946090323, both legs)**: wicked-core#590 S5 removed the per-phase ballots, so the quota-dead copilot (signed in to the probe) was planned onto both review units; its first refusal benched it for the run, the second unit was still dispatched to it (2 copilot turns), and no frame named the bench. The fix re-seats a later unit planned on a seat the run benched and emits `seatBenched`; labelled before the publish, so the fixed set must PASS. |
| F-SMOKE-005 | crew < 0.7.46 (FIXED in crew 0.7.46) | the same class across runs: the engine's in-run bench was not carried to the next launch, so `GET /roster` still read copilot council-eligible after the mixed run and every new run handed it a unit again. crew 0.7.46 folds `seatBenched` into the roster standing for 30 minutes (and pins core-ts ^0.7.34, which emits it). |
| F-SMOKE-003 | crew < 0.8.5, every node and engine (FIXED in crew 0.8.5 — wicked-crew#851, the completion-window read race; FLAKY while the rule is active) | **observed by this harness**: `session.delivery` reads `stranded` for a run whose branch IS on the origin and whose PR WAS opened. crew derives `delivered` from a `run.delivered` trail entry it records by grepping the deliver transcript for the PR URL (`delivery-index.ts prUrlFrom`); the transcript carries one `deliver: EXCLUDED (scratch-dir): …` line per file the checks floor left under the worktree scratch (npm logs, node's on-disk compile cache — node 24 and 26 both write one) and whether the URL survives the cap varies with that count: selftest run 34722047107 read `delivered` on core-ts 0.7.24 and `stranded` on 0.7.23 on node 24 with byte-identical transcript heads, the run before the reverse. S04 judges delivery from the bare origin (`git ls-remote`) + the `gh` shim call first and labels the product's disagreeing wire value with this finding; a `delivered` reading is disclosed as a flaky pass, not a verdict. |
| F-087 | crew < 0.7.45 AND host node ≥ 26 (FIXED in crew 0.7.45 — the diff's untracked pass skips scratch dirs; FLAKY while the rule is active) | `GET /runs/:id/diff` answers 500 on a COMPLETED run whose worktree scratch holds the checks' compile cache (`git diff --no-index` fails per untracked file) — the F-087 "not robust to what the worktree holds" class, observed by this harness on node 26 hosts; every node 24 runner answered 200 with the same cache present. |
| F-SMOKE-001 | core-ts < 0.7.27 on linux (FIXED in core-ts 0.7.27 — wicked-core #505; regression test wicked-core #460) | the fix unit's floors fail inside the engine's `bwrap` sandbox although the judge PASSED and the worker's write succeeded — deterministic on ubuntu-latest (three root layouts; core-ts 0.7.23, 0.7.24 and 0.7.25), absent on macOS; confirmed by the independent review as a core-ts finding. Shape on 0.7.23/0.7.24: the pinned evidence floor denies "no coverage report was produced … the script denied before writing one" and the run ends. Shape on 0.7.25 (run 34798471429): the creator floor (#476) runs first and its `install` exits 1 in the checks sandbox, the pinned validator denies with the same signature prefixed "the run left a change in its worktree", and #477 parks the run at an `escalation` gate (`floor_failed` / `pinned_validator`) that S04 cancels — recorded as `floorEscalation`. The pipeline checks downstream of `fix` carry this tag ONLY when the fix unit's denial has that signature (a cascade of one finding, not five regressions); "the floor ran" / "install attempted" left the cascade at 0.7.25. |

When a fix ships: flip the rule's version bound (or delete it). If the harness then still reports
EXPECTED-FAIL on the fixed version, the rule is wrong — not the product; if it reports UNEXPECTED-PASS,
the fix landed before the rule moved. `--no-expect-fail` runs strict; `--expect-fail F-…` /
`--expect-fail-steps S05` widen the policy for one run (a release train that knowingly ships with a
class open).

### Gates are judged by kind, never by prompt text

core-ts ≥ 0.7.24 says WHY a run paused on the wire — `awaitingHuman.gateKind` (`run_level` | `def` |
`deliver` | `terminal` | `escalation` | `failure` | `triage`) — and S04 keys every decision on it:
intake/def → approve, deliver → approve (the push goes to the local bare origin through the `gh` shim,
which is what exercises the deliver seam), escalation/failure/triage naming a dead seat → reassign to
a live seat, any other wire escalation → cancel. On an engine without `gateKind` the fallback derives a
kind from the cursor phase and the prompt's OPENING words, records that it guessed, and never cancels
from a guess (a guessed escalation is approved once and re-judged).

## Adding a step

1. Create `lib/steps/S<NN>-<name>.mjs` with the next unused id (S12 at the time of writing) exporting `id`, `name` and
   `async run(ctx, t)`.
2. Assert the WIRE: `t.check(name, ok, detail, { finding, evidence })`; write what you read with
   `t.evidence(name, obj)`; `t.info` for observations that are not verdicts.
3. Tag a check with the finding it detects; add a rule to `lib/expect.mjs` only if the current published
   version is known to exhibit it.
4. Register the id in `lib/args.mjs` (`ALL_STEPS`, and `DEFAULT_STEPS` unless it needs the network or
   more than ~60 s). `ALL_STEPS` is the RUN order (S10's teardown stays last; a step that needs S04's state goes right
   after it, as S11 does); `--steps` ranges are numeric. `npm run check` verifies the registry and the order.
5. Keep the whole default set ≤ 8 minutes on a GitHub runner (S04 is the budget's owner).

`ctx` gives you the layout (`ctx.L`), the hermetic `env`, the `daemon` (start/stop/restart/log
greps), `api()` (a JSON client on the daemon), `tree` + `versions` (the installed artifacts),
`shimCalls()` (every shim invocation with its prompt kind — the ACP seat adds one record per JSON-RPC
method), `lib/ws.mjs`'s `openFrames(daemon.origin)` for the `/ws` stream, and `state` (what earlier steps produced —
`corpus`, `origin`, `repoId`, `bugRunId`).

## Releasing

`wicked-selftest` publishes to npm from `.github/workflows/selftest-release.yml` on a `selftest-v<X.Y.Z>` tag; see
[RELEASING.md](RELEASING.md) (including the one-time first publish).

## Files

```
selftest/
  bin/wicked-selftest.mjs     CLI: `run` (lib/main.mjs) and `pack` (lib/pack.mjs)
  bin/wicked-smoke.mjs        the compatibility alias of `wicked-selftest run`
  lib/main.mjs                orchestration (install → shims → steps → report → cleanup)
  lib/args.mjs                flags, step ranges
  lib/env.mjs                 layout + hermetic env/PATH
  lib/install.mjs             npm -g into the prefix; garden tag → marketplace-cache layout
  lib/shims.mjs               shim wrappers, host passthroughs, seat credential artifacts
  lib/daemon.mjs              serve / health-wait / SIGTERM timing / log greps
  lib/http.mjs lib/proc.mjs lib/runs.mjs lib/corpus.mjs lib/semver.mjs
  lib/ws.mjs                  /ws frame collector (chat replies travel only on /ws)
  lib/expect.mjs              the expected-fail policy
  lib/report.mjs              checks → PASS/FAIL/EXPECTED-FAIL, JSON report, step summary
  lib/hermetic.mjs            $HOME mtime scan (--assert-hermetic)
  lib/steps/S01…S10           one module per seam
  shims/                      claude codex copilot opencode acp-agent gh wicked-estate wicked-core (+ _lib)
  fixtures/corpus/            the fixed repo (initialised into git at run time)
```
