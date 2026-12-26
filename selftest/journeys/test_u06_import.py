"""U06's import step against a stand-in for studio's Import dialog, without a browser."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import u06_steering_cited as u06  # noqa: E402

SENT = "200 POST /api/v1/governance/steering/import"


class _Loc:
    """One control of the dialog: `tid` present or not, and what a press on it does."""

    def __init__(self, page, tid):
        self.page, self.tid, self.first = page, tid, self

    def locator(self, _selector):
        return self

    def count(self):
        return int(self.page.has(self.tid))

    def is_visible(self):
        return self.page.has(self.tid)

    def is_enabled(self, **_kw):
        return self.page.enabled(self.tid)

    def inner_text(self, **_kw):
        return self.page.notes

    def input_value(self, **_kw):
        return self.page.type or ""

    def set_input_files(self, _path):
        self.page.file = True

    def select_option(self, *, label, **_kw):
        if label not in self.page.types:
            raise TimeoutError(f"no option {label}")
        self.page.type = label.lower()

    def click(self, **_kw):
        self.page.click(self.tid)


class _Studio:
    """Studio's Steering page. `types`: the dialog's choices (none: a studio with no choice); `type`: the one chosen
    when the dialog opens; `needs_type`: Import stays off until one is; `stuck`: Import never comes on."""

    def __init__(self, types=("Architecture", "Development"), chosen=None, needs_type=True, stuck=False):
        self.types, self.type, self.needs_type, self.stuck = types, chosen, needs_type, stuck
        self.file, self.sent_as, self.notes, self.writes = False, [], "", []

    def has(self, tid):
        if tid == "steer-import-type":
            return bool(self.types)
        return tid != "steer-import-notes" or bool(self.notes)

    def enabled(self, tid):
        return tid != "steer-import-go" or (self.file and not self.stuck and (self.type is not None or not self.needs_type))

    def click(self, tid):
        if not self.enabled(tid):
            raise TimeoutError("element is not enabled")
        if tid == "steer-import-go":
            self.sent_as.append(self.type)
            self.writes.append(SENT)
            self.notes = f"1 of 1 entry imported: {u06.RULE}"

    def get_by_test_id(self, tid):
        return _Loc(self, tid)

    def goto(self, *_a, **_kw):
        pass

    def reload(self, **_kw):
        pass

    def inner_text(self, _selector):
        return u06.STATEMENT


class _Journey:
    def __init__(self, page, out):
        self.page, self.out, self.origin = page, out, "http://studio.test"
        self.rec, self.checks, self.loaded = {"writes": page.writes, "page_errors": []}, {}, []

    def check(self, name, ok, **detail):
        self.checks[name] = (bool(ok), detail)
        return bool(ok)

    def wait(self, cond, _seconds, _what):
        try:
            return cond() or None
        except Exception:  # noqa: BLE001 - as the driver: the page is still settling
            return None

    def shot(self, *_a):
        pass

    shots = shot


class ImportRule(unittest.TestCase):
    def go(self, page):
        with tempfile.TemporaryDirectory() as out:
            j = _Journey(page, out)
            return j, u06.import_rule(j)

    def failed(self, j):
        return [name for name, (ok, _d) in j.checks.items() if not ok]

    def test_a_studio_that_asks_for_a_type_gets_development(self):
        page = _Studio()
        j, ok = self.go(page)
        self.assertEqual((self.failed(j), ok, page.sent_as), ([], True, ["development"]))
        self.assertIn("rule_imported_in_the_ui", j.checks)
        self.assertIn("rule_listed_in_force", j.checks)

    def test_a_studio_that_opens_on_another_type_still_files_it_under_development(self):
        page = _Studio(chosen="architecture", needs_type=False)
        j, ok = self.go(page)
        self.assertEqual((self.failed(j), ok, page.sent_as), ([], True, ["development"]))

    def test_a_studio_without_the_choice_imports_as_it_is(self):
        page = _Studio(types=(), needs_type=False)
        j, ok = self.go(page)
        self.assertEqual((self.failed(j), ok, page.sent_as), ([], True, [None]))
        self.assertNotIn("import_type_chosen", j.checks)

    def test_import_that_stays_disabled_is_named_and_never_pressed(self):
        page = _Studio(stuck=True)
        j, ok = self.go(page)
        self.assertEqual((self.failed(j), ok, page.sent_as), (["import_button_enabled"], False, []))
        self.assertEqual(j.checks["import_button_enabled"][1]["type"], "development")

    def test_a_choice_with_no_development_is_named(self):
        page = _Studio(types=("Architecture",))
        j, ok = self.go(page)
        self.assertEqual((self.failed(j), ok, page.sent_as), (["import_type_chosen", "import_button_enabled"], False, []))

    def test_the_journey_stops_when_the_rule_was_not_imported(self):
        page = _Studio(stuck=True)
        with tempfile.TemporaryDirectory() as out:
            j = _Journey(page, out)
            j.load = lambda _name: self  # nothing of U04 may run: any use of it fails on a missing attribute
            u06.run(j)
        self.assertEqual(self.failed(j), ["import_button_enabled"])


if __name__ == "__main__":
    unittest.main()
