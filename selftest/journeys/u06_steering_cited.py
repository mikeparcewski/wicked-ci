"""U06 (J7, hermetic): a steering rule imported in studio is in force for the next governed run, and the run cites it.

Path: Steering -> More -> Import rules… -> filed under Development -> a markdown rule doc (one rule, `DEV-ST-U06`) ->
Import -> the rule is listed in force; then as U04 (Settings, New job -> /bug -> corpus -> Start) up to the review's rule check card. Passes when the
import went through the UI, the rule is listed on the Steering page, the run's gate (the wire) carries the rule among
the rules it checked, and the card's own rule list, opened as a person would, names it.

What this does not cover: a judge's verdict ON the rule. The hermetic roster has no judge the engine accepts for the
rule check, so every rule in force reads "unchecked" and needs the person's call (the thin-roster card, as in U04).
Two branches. A crew that never asks the stand-in choice: as above, the rule reads "unchecked" on the thin-roster card.
A crew that asks it at a chat job's Start (wicked-crew#1884): the launch takes stand-ins for the job as U04's does, a
stand-in judge checks the rule, so no rules card comes: the person answers the cards until the run settles, then the
run's record must name the consent and label each stand-in (one that answered), no card may have asked the person's
own judgment in place of the judge, the run's recorded rule check must name the rule, and the run page's rules list
must show it. A rules card that still comes keeps the first branch's checks.
A plan citing a rule is the `plan.compose` testing rules' path; a doctrine rule like this one is cited at review.
"""
import json
import os
import re

RULE = "DEV-ST-U06"
STATEMENT = "add() in src/add.js returns the sum of its two arguments, never their difference."
# The type the rule is filed under, by the name the Import dialog shows.
RULE_TYPE = "Development"
INTENT = "add() in src/add.js returns a - b; fix it so it returns the sum (U06: a steering rule applies)."


def doc():
    return "\n".join([
        "---", "id: selftest-u06", "title: Self-test U06 rule", "status: active", "date: 2026-11-11", "---",
        "# Self-test U06 rule", "", "## Rules", "", f"- `{RULE}` (error): {STATEMENT}", ""])


def choose_type(j):
    """File the rule under Development, as a person does. From "All rules", studio keeps Import off until a type is
    chosen (studio#1570); an earlier studio opens on a type of its own; one without the choice is left as it is.
    Returns the type now chosen, or None without the choice."""
    control = j.page.get_by_test_id("steer-import-type")
    if not control.count():
        return None
    why = None
    try:
        control.first.select_option(label=RULE_TYPE, timeout=10000)
    except Exception as err:  # noqa: BLE001 - named in the check, never raised
        why = f"{type(err).__name__}: {err}"[:300]
    chosen = control.first.input_value(timeout=5000)
    j.check("import_type_chosen", why is None and chosen == RULE_TYPE.lower(), type=chosen, error=why)
    return chosen


def import_rule(j):
    """Import the rule through the page. False when studio never let it be imported (Import stayed disabled)."""
    p = j.page
    p.goto(j.origin + "/steering/policies", wait_until="domcontentloaded")
    j.check("steering_page_renders", j.wait(lambda: p.get_by_test_id("steer-surface").is_visible(), 90, "the Steering page"))
    p.get_by_test_id("steer-more").first.click()
    j.wait(lambda: p.get_by_test_id("steer-import").count() > 0 and p.get_by_test_id("steer-import").first.is_visible(), 20, "the Import item")
    p.get_by_test_id("steer-import").first.click()
    j.check("import_dialog_opens", j.wait(lambda: p.get_by_test_id("steer-import-dialog").is_visible(), 20, "the Import dialog"))
    chosen = choose_type(j)
    path = os.path.join(j.out, "u06-rule.md")
    with open(path, "w") as f:
        f.write(doc())
    p.get_by_test_id("steer-import-file").locator("input[type=file]").set_input_files(path)
    go = p.get_by_test_id("steer-import-go")
    if not j.wait(lambda: go.is_enabled(), 20, "the Import button to be enabled"):
        j.check("import_button_enabled", False, type=chosen, file=os.path.basename(path),
                why="Import stayed disabled with a file chosen, so no rule was imported")
        j.shot("U06-import-disabled")
        return False
    n0 = len(j.rec["writes"])
    go.click()
    sent = j.wait(lambda: any(re.match(r"200 POST /api/v1/governance/steering/import", w) for w in j.rec["writes"][n0:]), 30, "the import to send")
    notes = j.wait(lambda: p.get_by_test_id("steer-import-notes").count() > 0 and p.get_by_test_id("steer-import-notes").inner_text().strip(), 30, "the import's result")
    # The receipt says what happened: exactly this one rule imported, nothing skipped or refused.
    ok = bool(sent) and bool(notes) and re.search(r"\b1 of 1 entr(y|ies) imported\b", notes or "") is not None and RULE in (notes or "") \
        and re.search(r"fail|refus|reject|skipp", notes or "", re.I) is None
    j.check("rule_imported_in_the_ui", ok, writes=j.rec["writes"][n0:], notes=(notes or "")[:300])
    j.shot("U06-imported")
    p.get_by_test_id("steer-import-cancel").click()
    p.reload(wait_until="domcontentloaded")
    # The list shows a rule by its statement (its title), not its id.
    j.check("rule_listed_in_force", j.wait(lambda: "never their difference" in p.inner_text("body"), 60, "the rule in the list"))
    j.shots("U06-steering")
    return True


def rule_rows(doc):
    """Every rule id a structured rule-check row names in `doc` (a row: an object with a rule id and its outcome)."""
    out = []
    if isinstance(doc, dict):
        rid = doc.get("ruleId") or doc.get("rule_id")
        if isinstance(rid, str) and any(k in doc for k in ("verdict", "status", "outcome", "result", "state")):
            out.append(rid)
        for v in doc.values():
            out += rule_rows(v)
    elif isinstance(doc, list):
        for v in doc:
            out += rule_rows(v)
    return out


def recorded_rule_rows(events):
    """Every rule id the run's recorded rule checks name (each `gateEvaluated` frame's `assurance.rules`)."""
    out = []
    for e in events if isinstance(events, list) else []:
        if isinstance(e, dict) and e.get("type") == "gateEvaluated" and isinstance(e.get("assurance"), dict):
            out += rule_rows(e["assurance"].get("rules") or [])
    return out


# Where studio lists a run's checked rules (studio src/components/session): an open gate row's list
# (GateRow.tsx, "session-gate-rules"), and, in the run's Details panel, the Checks section's list (RunTab.tsx,
# "run-tab-rules") or the delivery receipt's list in the Changes section (AssuranceReceipt.tsx "assurance-rules",
# rendered by RunTab.tsx's delivery block). A finished run has no open gate row, so only the panel's lists are there.
RULE_LISTS = '[data-testid="session-gate-rules"], [data-testid="run-tab-rules"], [data-testid="assurance-rules"]'
# The panel sections that hold those lists (RunTab.tsx: the Checks and Changes sections).
RULE_SECTIONS = ("checks", "changes")


def finished_run_rules_text(p):
    """The text of every rules list on a run page, after opening what a person opens to see it: the Details panel's
    "Evidence and record" link (it opens the Checks section), the Checks and Changes sections if still folded, and each
    list's own disclosure. A click that fails raises, for the caller's wait to retry."""
    evidence = p.get_by_test_id("run-tab-glance-evidence")
    if evidence.count():
        evidence.first.click(timeout=3000)
    for section in RULE_SECTIONS:
        toggle = p.locator(f'[data-testid="run-panel-toggle"][data-section="{section}"]')
        if toggle.count() and toggle.first.get_attribute("aria-expanded") != "true":
            toggle.first.click(timeout=3000)
    lists = p.locator(RULE_LISTS)
    acc = []
    for i in range(lists.count()):
        el = lists.nth(i)
        summary = el.locator("summary")
        if el.get_attribute("open") is None and summary.count():
            summary.first.click(timeout=3000)
        acc.append(el.inner_text(timeout=3000))
    return "\n".join(acc)


def stand_in_branch(j, rid, u04, note, cards):
    """Stand-ins for this job (a thin roster, wicked-crew#1884): a stand-in judge checks the rules, so no card asks the
    person's call on them and the run goes on to its delivery. The person answers the cards that come; the rule is then
    read where the run recorded its rule check, and on the run page's rules list."""
    p = j.page

    def settled():
        st = ((u04.run_of(j, rid) or {}).get("session") or {}).get("status")
        return st in ("completed", "failed", "cancelled")

    hit = u04.steer(j, rid, until=note, stop_when=settled)
    j.rec["cards"] = cards
    if not hit:
        return
    # The person chose stand-ins for the job: the record names that consent and labels each stand-in, and no card asked
    # the person's own judgment in place of the missing judge.
    # With no rules card, a stand-in judge checked the rules: the record must show a stand-in that answered.
    u04.stand_in_record(j, rid, hit.get("answered") or [], used="card" not in hit)
    if "card" in hit:
        # A rules card came after all (a rule the stand-in left to the person): the plain path's checks follow.
        return hit
    try:
        events = (j.get(f"/runs/{rid}/events") or {}).get("events") or []
    except Exception as err:  # noqa: BLE001 - named in the check, never raised
        events, why = [], f"{type(err).__name__}: {err}"[:300]
    else:
        why = None
    rows = recorded_rule_rows(events)
    j.check("rule_in_the_runs_rule_check", RULE in rows, rules=rows[:30], error=why)
    # The run page: the run's "N rules checked" list names the rule (the person's way to see it applied). The run has
    # finished, so no gate row is open: the list is in the run's Details panel, under "Evidence and record".
    p.goto(f"{j.origin}/s/run%3A{rid}", wait_until="domcontentloaded")
    seen = {"listed": ""}

    def rule_listed():
        seen["listed"] = finished_run_rules_text(p)
        return RULE in seen["listed"]

    # The page reads the run after it loads: wait for its rules lists (a click or read that fails is retried, then named).
    j.check("run_page_lists_the_rule", bool(j.wait(rule_listed, 30, "the run page's rules list to name the rule")), rules=seen["listed"][:1200])
    j.shots("U06-cited")
    j.check("no_page_errors", not j.rec["page_errors"], errors=j.rec["page_errors"][:5])
    return None


def run(j):
    p = j.page
    u04 = j.load("u04_bug_delivered")
    if not import_rule(j):
        return
    u04.qe_off(j)
    rid = u04.launch(j, INTENT, "U06")
    if not rid:
        return
    cards = []

    def note(card, choices):
        cards.append(card[:1500])
        return bool(u04.RULES_CARD.search(card))

    if j.state.get("standIns"):
        hit = stand_in_branch(j, rid, u04, note, cards)
    else:
        hit = u04.steer(j, rid, until=note)
        j.rec["cards"] = cards
    if not hit:
        return
    # The wire: the CURRENT gate's structured rule rows (the rule check of this review step) hold the rule by its id;
    # the id appearing anywhere else in the gate (a note, a prompt) does not count.
    gate = j.get(f"/runs/{rid}/gate") or {}
    rows = rule_rows(gate)
    j.check("rule_in_the_gates_rule_check", any(r == RULE for r in rows), rules=rows[:30])
    # The card's "N rules checked" line opens to every rule's row: the person's way to see which rules applied. Only
    # the current gate's own list counts (the last gate row in the thread).
    rules = p.get_by_test_id("session-gate-row").last.get_by_test_id("session-gate-rules")
    listed = ""
    if rules.count():
        if rules.get_attribute("open") is None:
            rules.locator("summary").first.click()
            p.wait_for_timeout(600)
        listed = rules.inner_text()
    j.check("card_lists_the_rule", RULE in listed, rules=listed[:1200], card=hit["card"][:400])
    j.shots("U06-cited")
    j.check("no_page_errors", not j.rec["page_errors"], errors=j.rec["page_errors"][:5])
