"""U04's choice picker and decision evidence, without a browser."""
import os
import sys
import unittest
from types import SimpleNamespace
from unittest import mock
from unittest.mock import MagicMock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import u04_bug_delivered as u04  # noqa: E402

RULES_CARD = "The rule POL-2101 needs your call before this step can go on"
OTHER_CARD = "The plan is ready for your review"


def pick(card, *choices):
    e, rules = u04.pick_choice(card, [(text, text, key) for text, key in choices])
    return e, rules


class _Button:
    def __init__(self, count=1, error=None):
        self.n, self.error, self.clicks = count, error, 0

    def count(self):
        return self.n

    def is_visible(self):
        return True

    def click(self, timeout=None):
        assert timeout is not None and timeout <= 5000, "a press must not hold on to a button that left the page"
        if self.error:
            raise self.error
        self.clicks += 1


class PressNewJob(unittest.TestCase):
    def press(self, page_button, empty_button, rail_plus):
        page = MagicMock()
        empty_state = MagicMock()
        empty_state.get_by_role.return_value = empty_button
        page.get_by_test_id.side_effect = {"desk-runs-new": page_button, "desk-runs-empty": empty_state, "desk-rail-new-job": rail_plus}.__getitem__
        return u04.press_new_job(page), [b.clicks for b in (page_button, empty_button, rail_plus)]

    def test_presses_exactly_one_control(self):
        self.assertEqual(self.press(_Button(), _Button(), _Button()), (True, [1, 0, 0]))
        self.assertEqual(self.press(_Button(0), _Button(), _Button(0)), (True, [0, 1, 0]))
        self.assertEqual(self.press(_Button(0), _Button(0), _Button()), (True, [0, 0, 1]))

    def test_a_button_replaced_while_it_is_pressed_gives_way_to_the_empty_states(self):
        self.assertEqual(self.press(_Button(error=TimeoutError("detached")), _Button(), _Button(0)), (True, [0, 1, 0]))

    def test_no_control_is_no_press(self):
        self.assertEqual(self.press(_Button(0), _Button(0), _Button(0)), (False, [0, 0, 0]))


class PickChoice(unittest.TestCase):
    def test_qe_skip_requires_its_key_and_specific_wording(self):
        for label in ("Skip QE", "Skip acceptance", "Skip with a reason"):
            with self.subTest(label=label):
                self.assertEqual(pick(OTHER_CARD, (label, None)), (None, False))
        self.assertEqual(pick(OTHER_CARD, ("Skip QE", "skip-qe")), ("Skip QE", False))
        self.assertEqual(pick(OTHER_CARD, ("Skip the acceptance checks", "skip-qe")), ("Skip the acceptance checks", False))
        self.assertEqual(pick(OTHER_CARD, ("Skip with a reason", "skip-qe")), (None, False))
        self.assertEqual(pick(OTHER_CARD, ("Skip QE", "steer")), (None, False))

    def test_delivery_requires_the_label_start_and_cannot_use_a_skip_or_judgment_key(self):
        for label in ("Pushover", "Push", "Do not open the PR", "Do not deliver"):
            with self.subTest(label=label):
                self.assertEqual(pick(OTHER_CARD, (label, None)), (None, False))
        for key in ("skip-rules", "skip-qe", "operator-judgment"):
            with self.subTest(key=key):
                self.assertEqual(pick(OTHER_CARD, ("Deliver", key)), (None, False))
        self.assertEqual(pick(OTHER_CARD, ("Deliver the change", "approve")), ("Deliver the change", False))
        self.assertEqual(pick(OTHER_CARD, ("Open the PR", "steer")), ("Open the PR", False))

    def test_the_keyed_rules_skip_is_taken_on_the_rules_card(self):
        self.assertEqual(pick(RULES_CARD, ("Retry this step", "retry"), ("Skip 5 rules", "skip-rules")), ("Skip 5 rules", True))
        self.assertEqual(pick(RULES_CARD, ("Skip POL-2101", "skip-rules")), ("Skip POL-2101", True))

    def test_the_key_wins_over_an_earlier_lookalike_label(self):
        # An earlier "Skip POL-2101" with another key is not the rules skip; the keyed one is.
        self.assertEqual(pick(RULES_CARD, ("Skip POL-2101", "skip-qe"), ("Skip the rule", "skip-rules")), ("Skip the rule", True))

    def test_wording_fallback_only_without_a_key_and_only_the_whole_label(self):
        self.assertEqual(pick(RULES_CARD, ("Confirm or skip 3 rules", None)), ("Confirm or skip 3 rules", True))
        self.assertEqual(pick(RULES_CARD, ("Skip POL-2101 and all checks", None)), (None, False))
        self.assertEqual(pick(RULES_CARD, ("Skip 5 rules", "send-back")), (None, False))

    def test_a_rules_skip_is_never_taken_off_the_rules_card(self):
        self.assertEqual(pick(OTHER_CARD, ("Skip 5 rules", "skip-rules")), (None, False))
        self.assertEqual(pick(OTHER_CARD, ("Skip QE-123", "skip-rules")), (None, False))
        self.assertEqual(pick(OTHER_CARD, ("Skip PUSH-1", "skip-rules")), (None, False))
        self.assertEqual(pick(OTHER_CARD, ("Approve plan", "approve"), ("Skip 5 rules", None)), ("Approve plan", False))


NOTE = "Hermetic self-test: no distinct judge or QE ledger."


class DecisionMatches(unittest.TestCase):
    def test_plain_approval_requires_boolean_true(self):
        self.assertTrue(u04.decision_matches({"approve": True}, "approve", NOTE))
        for body in (None, [], "approve", {}, {"approve": False}, {"approve": 1}, {"approve": "true"}):
            with self.subTest(body=body):
                self.assertFalse(u04.decision_matches(body, "approve", NOTE))

    def test_rules_skip_requires_the_action_and_every_reason(self):
        valid = {"action": "skip_rules", "skipRules": [{"id": "POL-1", "reason": NOTE}, {"id": "POL-2", "reason": NOTE}]}
        self.assertTrue(u04.decision_matches(valid, "skip_rules", NOTE))
        for body in (
            {**valid, "action": "skip_qe"},
            {"approve": True},
            {**valid, "skipRules": []},
            {**valid, "skipRules": None},
            {**valid, "skipRules": {}},
            {**valid, "skipRules": [None]},
            {**valid, "skipRules": [{"id": "POL-1"}]},
            {**valid, "skipRules": [valid["skipRules"][0], {"id": "POL-2", "reason": "different"}]},
        ):
            with self.subTest(body=body):
                self.assertFalse(u04.decision_matches(body, "skip_rules", NOTE))

    def test_qe_skip_requires_its_action_and_exact_note(self):
        self.assertTrue(u04.decision_matches({"action": "skip_qe", "amend": NOTE}, "skip_qe", NOTE))
        for body in ({"approve": True, "amend": NOTE}, {"action": "skip_rules", "amend": NOTE},
                     {"action": "skip_qe"}, {"action": "skip_qe", "amend": "different"}):
            with self.subTest(body=body):
                self.assertFalse(u04.decision_matches(body, "skip_qe", NOTE))

    def test_a_plain_judgment_carries_no_note(self):
        self.assertTrue(u04.decision_matches({"approve": True}, "operator_judgment", None))
        self.assertTrue(u04.decision_matches({"approve": True, "action": "operator_judgment"}, "operator_judgment", None))
        self.assertFalse(u04.decision_matches({"approve": True, "amend": NOTE}, "operator_judgment", None))
        self.assertFalse(u04.decision_matches({"approve": False}, "operator_judgment", None))

    def test_judgment_requires_approval_a_judgment_action_and_exact_note(self):
        for action in (None, "approve", "operator_judgment"):
            with self.subTest(action=action):
                self.assertTrue(u04.decision_matches({"approve": True, "action": action, "amend": NOTE}, "operator_judgment", NOTE))
        self.assertTrue(u04.decision_matches({"approve": True, "amend": NOTE}, "operator_judgment", NOTE))
        for body in ({"approve": False, "amend": NOTE}, {"amend": NOTE},
                     {"approve": True, "action": "skip_qe", "amend": NOTE},
                     {"approve": True}, {"approve": True, "amend": "different"}):
            with self.subTest(body=body):
                self.assertFalse(u04.decision_matches(body, "operator_judgment", NOTE))


class GatePostFor(unittest.TestCase):
    def sent(self, posts, label="Approve plan", rules_pick=False, since=0):
        j = SimpleNamespace(rec={"posts": posts}, wait=lambda cond, seconds, what: cond())
        return u04.gate_post_for(j, "run-123", since, label, rules_pick, NOTE)

    def test_only_a_successful_post_to_this_runs_exact_gate_counts(self):
        valid = {"status": 200, "method": "POST", "url": "/api/v1/runs/run-123/gate", "body": {"approve": True}}
        self.assertTrue(self.sent([valid]))
        for change in ({"url": "/api/v1/telemetry"}, {"url": "/api/v1/runs/other/gate"},
                       {"url": valid["url"] + "/extra"}, {"url": valid["url"] + "/"},
                       {"method": "PUT"}, {"status": 400}, {"status": 302}, {"body": None},
                       {"body": {"approve": False}}):
            with self.subTest(change=change):
                self.assertFalse(self.sent([{**valid, **change}]))
        self.assertFalse(self.sent([valid], since=1))
        self.assertTrue(self.sent([{**valid, "status": 204}]))

    def test_the_post_body_must_match_the_selected_decision(self):
        post = {"status": 200, "method": "POST", "url": "/api/v1/runs/run-123/gate"}
        for label, rules_pick, body in (
            ("Skip POL-1", True, {"action": "skip_rules", "skipRules": [{"id": "POL-1", "reason": NOTE}]}),
            ("Skip QE", False, {"action": "skip_qe", "amend": NOTE}),
            ("Approve as your own judgment", False, {"approve": True, "action": "operator_judgment", "amend": NOTE}),
        ):
            with self.subTest(label=label):
                self.assertTrue(self.sent([{**post, "body": body}], label, rules_pick))
                self.assertFalse(self.sent([{**post, "body": {"approve": True}}], label, rules_pick))
                self.assertFalse(self.sent([{**post, "body": {**body, "action": "reject"}}], label, rules_pick))


class SteerNote(unittest.TestCase):
    def journey(self, label, key, card):
        j = MagicMock()
        j.origin = "http://127.0.0.1:1234"
        j.rec = {"posts": [], "writes": []}
        j.get.return_value = {"runs": [{"session": {"id": "run-123", "status": "awaiting_human"}}]}
        j.wait.side_effect = lambda cond, seconds, what: cond()
        empty = MagicMock()
        empty.count.return_value = 0
        empty.all.return_value = []
        choice = MagicMock()
        choice.inner_text.return_value = label
        choice.get_attribute.return_value = key
        choices = MagicMock()
        choices.count.return_value = 1
        choices.all.return_value = [choice]
        row = MagicMock()
        row.last.inner_text.return_value = card
        note = MagicMock()
        note.last = note
        note.count.return_value = 1
        note.is_visible.return_value = True
        note.is_enabled.return_value = True
        note.is_editable.return_value = True
        elements = {"session-gate-choice": choices, "session-gate-row": row, "session-gate-note": note}
        j.page.get_by_test_id.side_effect = lambda tid: elements.get(tid, empty)
        return j, note

    def test_a_plain_judgment_without_a_note_box_is_sent_without_a_note(self):
        j, note = self.journey("Approve as your own judgment", "approve", "No helper could check this step independently")
        note.count.return_value = 0
        u04.steer(j, "run-123")
        self.assertFalse(any(call.args[:2] == ("decision_note_field_driven", False) for call in j.check.call_args_list))

    def test_a_required_note_that_cannot_be_driven_fails_before_sending(self):
        for label, key, card in (("Skip QE", "skip-qe", OTHER_CARD),
                                 ("Skip POL-1", "skip-rules", RULES_CARD),
                                 ("Approve as your own judgment", "operator-judgment", "No helper could check this step independently")):
            for unavailable in ("missing", "hidden", "disabled", "readonly", "fill_error"):
                with self.subTest(label=label, unavailable=unavailable):
                    j, note = self.journey(label, key, card)
                    if unavailable == "missing":
                        note.count.return_value = 0
                    elif unavailable == "hidden":
                        note.is_visible.return_value = False
                    elif unavailable == "disabled":
                        note.is_enabled.return_value = False
                    elif unavailable == "readonly":
                        note.is_editable.return_value = False
                    else:
                        note.fill.side_effect = RuntimeError("field detached")
                    u04.steer(j, "run-123")
                    checks = [call for call in j.check.call_args_list if call.args[:2] == ("decision_note_field_driven", False)]
                    self.assertEqual(len(checks), 1)
                    self.assertFalse(any(call.args[0] == "each_decision_is_sent" for call in j.check.call_args_list))



class SettledStart(unittest.TestCase):
    """The proposal's own Start, whatever the card calls it: studio's chat reads "Review plan (proposal v2)" there."""

    def page(self, version="2", phase="proposed", question=0, start=True, enabled=True):
        button = MagicMock()
        button.count.return_value = 1 if start else 0
        button.first.is_visible.return_value = True
        button.first.is_enabled.return_value = enabled
        card = MagicMock()
        card.count.return_value = 1
        card.get_attribute.side_effect = {"data-version": version, "data-phase": phase}.get
        card.get_by_test_id.return_value.count.return_value = question
        card.locator.side_effect = lambda sel: button if sel == '[data-testid="job-passage-reply"][data-reply="start"]' else MagicMock()
        p = MagicMock()
        p.get_by_test_id.return_value.last = card
        return p, button.first

    def test_it_is_taken_once_the_same_version_is_seen_twice(self):
        last = [None]
        self.assertIsNone(u04.settled_start(self.page("1")[0], last))
        self.assertIsNone(u04.settled_start(self.page("2")[0], last))  # the repository's answer made a new version
        p, start = self.page("2")
        self.assertIs(u04.settled_start(p, last), start)

    def test_a_card_that_is_not_ready_starts_the_count_again(self):
        for busy in ({"phase": "revising"}, {"phase": "asking", "question": 1}, {"question": 1}, {"enabled": False}, {"start": False}):
            with self.subTest(busy=busy):
                last = ["2"]
                self.assertIsNone(u04.settled_start(self.page(**busy)[0], last))
                self.assertEqual(last, [None])

    def test_no_start_is_found_by_its_words(self):
        with open(u04.__file__, encoding="utf-8") as f:
            self.assertNotIn('"^Start', f.read())


class ShowJob(unittest.TestCase):
    def test_only_a_folded_card_of_this_run_is_opened(self):
        for count, opened, presses in ((1, None, 1), (1, "", 0), (0, None, 0)):
            with self.subTest(count=count, opened=opened):
                state = {"open": opened}
                card = MagicMock()
                card.count.return_value = count
                card.first.get_attribute.side_effect = lambda name: state[name]
                summary = card.first.locator.return_value
                summary.click.side_effect = lambda **kw: state.__setitem__("open", "")
                p = MagicMock()
                p.locator.return_value = card
                u04.show_job(p, "run-1")
                self.assertEqual(summary.click.call_count, presses)
                self.assertIn('[data-run-id="run-1"]', p.locator.call_args.args[0])


class StandInRecord(unittest.TestCase):
    """wicked-crew#1884: after the person chose stand-ins for the job, the record names the consent and labels each."""

    GOOD = {"assurance": {"standInAware": True, "standIn": {"scope": "job", "by": "ann (human)", "at": 7, "via": "launch"},
                          "standIns": [{"key": "claude~1", "base": "claude", "slot": 1, "role": "judge", "state": "answered"}]}}

    def test_a_whole_record_passes(self):
        self.assertEqual(u04.stand_in_problems(self.GOOD, [{"assigned_cli": "claude~1"}, {"assigned_cli": "claude"}]), [])

    def test_each_way_the_record_falls_short_is_named(self):
        a = self.GOOD["assurance"]
        bad = [
            {},
            {"assurance": {**a, "standInAware": False}},
            {"assurance": {**a, "standIn": {**a["standIn"], "scope": "always", "via": "setting"}}},
            {"assurance": {**a, "standIn": {**a["standIn"], "by": ""}}},
            {"assurance": {**a, "standIns": [{**a["standIns"][0], "key": "claude"}]}},
            {"assurance": {**a, "standIns": [{**a["standIns"][0], "role": "builder"}]}},
            {"assurance": {**a, "standIns": "claude~1"}},
        ]
        for session in bad:
            with self.subTest(session=session):
                self.assertNotEqual(u04.stand_in_problems(session, []), [])

    def test_a_unit_on_a_stand_in_seat_needs_its_binding(self):
        self.assertNotEqual(u04.stand_in_problems(self.GOOD, [{"assigned_cli": "claude~2"}]), [])

    def test_malformed_records_are_named_never_raised(self):
        a = self.GOOD["assurance"]
        for session in ({"assurance": {**a, "standIns": [None]}}, {"assurance": "x"}, {"assurance": {**a, "standIn": "job"}}, None):
            with self.subTest(session=session):
                self.assertNotEqual(u04.stand_in_problems(session, [None, {"assigned_cli": 3}]), [])

    def test_malformed_fields_beside_a_whole_record_are_named_never_raised(self):
        a, b0 = self.GOOD["assurance"], self.GOOD["assurance"]["standIns"][0]
        sessions = [{"assurance": {**a, "standIns": [{**b0, f: []}]}} for f in ("role", "key", "state", "base")]
        sessions.append({"assurance": {**a, "standIns": None}})  # S04: only an omitted list is empty
        for session in sessions:
            with self.subTest(session=session):
                self.assertNotEqual(u04.stand_in_problems(session, []), [])
        for units in (3, "claude~1", {"assigned_cli": "claude~1"}, [None], [{"assigned_cli": []}], [{"assigned_cli": {"x": 1}}]):
            with self.subTest(units=units):
                self.assertNotEqual(u04.stand_in_problems(self.GOOD, units), [])
        omitted = {"assurance": {k: v for k, v in a.items() if k != "standIns"}}
        self.assertEqual(u04.stand_in_problems(omitted, [{"assigned_cli": "claude"}]), [])

    def _record(self, get):
        checks = {}
        j = SimpleNamespace(get=get, state={}, check=lambda name, ok, **kw: checks.__setitem__(name, (ok, kw)))
        u04.stand_in_record(j, "r1", [], used=False)
        return checks

    def test_the_run_read_failing_or_without_units_is_named(self):
        def boom(path):
            raise RuntimeError("busy")
        ok, kw = self._record(boom)["stand_in_record_labelled"]
        self.assertFalse(ok)
        self.assertTrue(any("GET /runs/r1" in p for p in kw["problems"]))
        ok, kw = self._record(lambda path: {"run": {"session": self.GOOD, "units": []}})["stand_in_record_labelled"]
        self.assertFalse(ok)
        self.assertTrue(any("no units" in p for p in kw["problems"]))
        # The read's own shape: `{ run: SessionView }`, a session and its units.
        ok, _ = self._record(lambda path: {"run": {"session": self.GOOD, "units": [{"assigned_cli": "claude~1"}]}})["stand_in_record_labelled"]
        self.assertTrue(ok)

    def test_a_run_settling_between_two_reads_still_meets_the_stop(self):
        # stop_when reads "running", then the loop's own read says "completed": the stop condition wins (codex r1).
        reads = iter([False, True])
        j = SimpleNamespace(page=MagicMock(), state={}, check=MagicMock())
        with mock.patch.object(u04, "run_of", return_value={"session": {"status": "completed"}}):
            out = u04.steer(j, "r1", until=lambda c, t: False, stop_when=lambda: next(reads))
        self.assertEqual(out, {"answered": [], "seen": []})
        j.check.assert_not_called()

    def test_a_timestamp_past_float_range_is_named_never_raised(self):
        a = self.GOOD["assurance"]
        self.assertNotEqual(u04.stand_in_problems({"assurance": {**a, "standIn": {**a["standIn"], "at": 10**400}}}, []), [])

    def test_numbers_are_real_numbers_and_slots_are_u32(self):
        a = self.GOOD["assurance"]
        for session in ({"assurance": {**a, "standIn": {**a["standIn"], "at": True}}},
                        {"assurance": {**a, "standIn": {**a["standIn"], "at": float("inf")}}},
                        {"assurance": {**a, "standIns": [{**a["standIns"][0], "slot": 4294967296, "key": "claude~4294967296"}]}},
                        {"assurance": {**a, "standIns": [{**a["standIns"][0], "slot": True, "key": "claude~True"}]}}):
            with self.subTest(session=session):
                self.assertNotEqual(u04.stand_in_problems(session, []), [])

    def test_the_disclosure_must_say_not_independent(self):
        self.assertTrue(u04.NOT_INDEPENDENT.search("They are not independent reviews."))
        self.assertFalse(u04.NOT_INDEPENDENT.search("Stand-ins are independent reviews."))
        self.assertFalse(u04.NOT_INDEPENDENT.search("No helper could check this independently."))


class U06RecordedRules(unittest.TestCase):
    """U06's stand-in branch reads the rule where the run recorded its rule check. The rows are copied from wicked-crew
    tests/fixtures/stand-in-receipts.wire.json, gateEvaluated ord 3 `assurance.rules` (train-14 proof daemon), with
    their own keys (every row there has a top-level `status`); only long hashes and reasons are shortened."""

    ROWS = [
        {"evidenceKey": "e3cc", "how": "operator", "origin": "operator", "reason": "skipped by local (human)",
         "reviewer": {"by": "reviewer", "cite": "no code", "seat": "claude~1", "status": "kept"}, "ruleId": "POL-2101",
         "status": "skipped"},
        {"blocking": False, "evidenceKey": "2af9", "how": "none", "party": "engine", "reason": "no distinct judge seat",
         "ruleId": "RVWL-1002", "status": "unchecked"},
        {"how": "fact", "origin": "fact", "reason": "selected only for tool tokens", "ruleId": "EDITOR-GRANTS",
         "ruleKey": "1529", "status": "n_a"},
    ]

    def setUp(self):
        import u06_steering_cited as u06
        self.u06 = u06

    def test_the_recorded_rows_are_read_by_rule_id(self):
        events = [{"type": "gateEvaluated", "ord": 3, "assurance": {"rules": self.ROWS}}]
        self.assertEqual(self.u06.recorded_rule_rows(events), ["POL-2101", "RVWL-1002", "EDITOR-GRANTS"])

    def test_only_gate_frames_and_rows_with_an_outcome_count(self):
        events = [
            {"type": "noteAdded", "text": "DEV-ST-U06"},
            {"type": "gateEvaluated", "ord": 2, "assurance": {"rules": [{"ruleId": "DEV-ST-U06"}]}},
            {"type": "gateEvaluated", "ord": 3},
            "junk", None,
        ]
        self.assertEqual(self.u06.recorded_rule_rows(events), [])
        self.assertEqual(self.u06.recorded_rule_rows(None), [])

    def test_the_rule_is_found_on_any_gate(self):
        events = [{"type": "gateEvaluated", "ord": 2, "assurance": {"rules": []}},
                  {"type": "gateEvaluated", "ord": 4, "assurance": {"rules": [dict(self.ROWS[1], ruleId="DEV-ST-U06")]}}]
        self.assertIn("DEV-ST-U06", self.u06.recorded_rule_rows(events))

if __name__ == "__main__":
    unittest.main()


class _Loc:
    """A Playwright locator stand-in over a list of fake elements."""

    def __init__(self, items):
        self.items = items

    def count(self):
        return len(self.items)

    @property
    def first(self):
        return self.items[0]

    def nth(self, i):
        return self.items[i]


class _El:
    def __init__(self, page, attrs=None, on_click=None, text="", summary=False):
        self.page, self.attrs, self.on_click, self.text = page, dict(attrs or {}), on_click, text
        self.summary = _El(page, on_click=lambda: self.attrs.__setitem__("open", "")) if summary else None

    def get_attribute(self, name):
        return self.attrs.get(name)

    def click(self, timeout=None):
        self.page.clicks.append(self.attrs.get("testid") or self.attrs.get("data-section") or "summary")
        if self.on_click:
            self.on_click()

    def locator(self, sel):
        return _Loc([self.summary] if sel == "summary" and self.summary else [])

    def inner_text(self, timeout=None):
        return self.text if "open" in self.attrs else "2 rules checked"


class _FinishedRunPage:
    """A finished, delivered run's page as studio renders it: no gate row; the Details panel's Checks and Changes
    sections start folded, the run's rules list is inside the delivery receipt in Changes (AssuranceReceipt.tsx
    "assurance-rules"), and the "Evidence and record" link opens Checks (RunTab.tsx)."""

    def __init__(self, rules_in="changes"):
        self.open = {"checks": False, "changes": False}
        self.clicks = []
        self.rules_in = rules_in
        self.list = _El(self, {"testid": "assurance-rules" if rules_in == "changes" else "run-tab-rules"},
                        text="2 rules checked\nDEV-ST-U06 applied\nPOL-2101 skipped", summary=True)

    def _open(self, s):
        self.open[s] = True

    def get_by_test_id(self, tid):
        if tid == "run-tab-glance-evidence":
            return _Loc([_El(self, {"testid": tid}, on_click=lambda: self._open("checks"))])
        return _Loc([self.list] if tid == self.list.attrs["testid"] and self.open[self.rules_in] else [])

    def locator(self, sel):
        if sel.startswith('[data-testid="run-panel-toggle"]'):
            s = sel.split('data-section="')[1].split('"')[0]
            return _Loc([_El(self, {"data-section": s, "aria-expanded": "true" if self.open[s] else "false"},
                             on_click=lambda: self._open(s))])
        wanted = [t.split('"')[1] for t in sel.split(", ")]
        shown = self.list.attrs["testid"] in wanted and self.open[self.rules_in]
        return _Loc([self.list] if shown else [])


class U06FinishedRunRules(unittest.TestCase):
    """On the stand-in path U06's run has finished when the page is read: no gate row is open, so the rules list is in
    the run's Details panel (wicked-crew#1963's selftest found `session-gate-rules` empty on that page)."""

    def setUp(self):
        import u06_steering_cited as u06
        self.u06 = u06

    def test_the_rule_is_read_from_the_delivery_receipt_after_opening_changes(self):
        page = _FinishedRunPage("changes")
        self.assertIn("DEV-ST-U06", self.u06.finished_run_rules_text(page))
        self.assertEqual(page.clicks, ["run-tab-glance-evidence", "changes", "summary"])

    def test_the_rule_is_read_from_the_checks_section(self):
        page = _FinishedRunPage("checks")
        self.assertIn("DEV-ST-U06", self.u06.finished_run_rules_text(page))
        self.assertNotIn("checks", page.clicks)  # the Evidence link already opened it

    def test_a_gate_row_list_alone_finds_nothing_on_a_finished_run(self):
        page = _FinishedRunPage("changes")
        self.assertEqual(page.locator('[data-testid="session-gate-rules"]').count(), 0)

    def test_every_studio_rules_list_is_read(self):
        for tid in ("session-gate-rules", "run-tab-rules", "assurance-rules"):
            self.assertIn(f'[data-testid="{tid}"]', self.u06.RULE_LISTS)
