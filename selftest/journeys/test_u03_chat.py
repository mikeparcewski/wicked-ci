"""U03 in studio's conversation workspace and in the older chat panel, without a browser: which chat the rail opened, and
that an answer is read from the question's own turn and names the helper that was asked."""
import os
import re
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import u03_chat_answer as u03  # noqa: E402

ANSWER = f'## Answer\nYou asked: "{u03.QUESTION}"\n`add(a, b)` returns `a - b`, the difference.'


class _El:
    def __init__(self, testid, text="", box=None, name=None, **attrs):
        self.name = _El("name", name, {"y": 1}) if name else None  # the helper's name shown on an answer
        self.attrs, self.text, self.box = {"data-testid": testid, **{k.replace("_", "-"): v for k, v in attrs.items()}}, text, box

    def matches(self, sel):
        """A `[name]` / `[name="value"]` selector, or any of several separated by ", "."""
        return any(all(name in self.attrs and (value == "" or self.attrs[name] == value)
                       for name, value in re.findall(r'\[([\w-]+)(?:="([^"]*)")?\]', one)) for one in sel.split(", "))

    def get_attribute(self, name):
        return self.attrs.get(name)

    def inner_text(self):
        return self.text

    def is_visible(self):
        return self.box is not None

    def bounding_box(self):
        return self.box

    def locator(self, sel):
        return _Loc([self.name] if sel == '[data-testid="seat-name"] > span' and self.name else [])

    def fill(self, text):
        self.text = text


class _Loc:
    def __init__(self, items):
        self.items = items

    def count(self):
        return len(self.items)

    @property
    def first(self):
        return self.items[0]

    def filter(self, has_text=None, visible=None):
        return _Loc([e for e in self.items if (has_text is None or has_text in e.text) and (visible is None or e.is_visible() == visible)])

    def evaluate_all(self, js):
        return [{"kind": e.attrs["data-testid"], "turn": e.attrs.get("data-turn"), "text": e.text[:80]} for e in self.items]


class _Chat:
    """The page (and the workspace in it): its elements in the order they are drawn."""

    def __init__(self, *els, workspace=True):
        self.els, self.workspace, self.url = list(els), workspace, "http://x/"

    def locator(self, sel):
        if sel == u03.WORKSPACE:
            return self
        if sel.startswith(u03.WORKSPACE + " "):
            return _Loc([e for e in self.els if self.workspace and e.matches(sel[len(u03.WORKSPACE) + 1:])])
        return _Loc([e for e in self.els if e.matches(sel)])

    def get_by_test_id(self, tid):
        found = _Loc([e for e in self.els if e.attrs["data-testid"] == tid])
        return found if tid != "session-composer-input" and tid != "session-composer-send" else found.first

    def wait_for_timeout(self, ms):
        pass


def bubble(kind, turn, text, top, **attrs):
    return _El(kind, text, {"x": 0, "y": top, "width": 9, "height": 10}, data_turn=turn, **attrs)


def composer():
    return [_El("session-composer-input", box={"y": 90}), _El("chat-cli", "Claude Code", {"y": 90}, data_key="claude",
                                                             aria_label="Answering helper: Claude Code (set for this chat)")]


class WhichChat(unittest.TestCase):
    def test_the_workspace_the_older_panel_and_neither(self):
        self.assertEqual(u03.composer(_Chat(*composer())), "workspace")
        self.assertEqual(u03.composer(_Chat(_El("assist-input", box={"y": 1}), workspace=False)), "panel")
        self.assertIsNone(u03.composer(_Chat(workspace=False)))
        # Another page's own composer is not the chat, and neither is a hidden one.
        self.assertIsNone(u03.composer(_Chat(*composer(), workspace=False)))
        self.assertIsNone(u03.composer(_Chat(_El("session-composer-input"))))


class TheTurn(unittest.TestCase):
    ASKED = bubble("user-bubble", "1", "You\n" + u03.QUESTION, 0)

    def test_only_the_finished_reply_of_the_same_turn_answers(self):
        mine = bubble("seat-bubble", "1", ANSWER, 20, data_pending="false", data_agent="claude")
        self.assertEqual(u03.turn_of(_Chat(self.ASKED, mine)), (self.ASKED, mine))
        for other in (bubble("seat-bubble", "1", "thinking…", 20, data_pending="true", data_agent="claude"),
                      bubble("seat-bubble", "2", ANSWER, 20, data_pending="false", data_agent="claude")):
            with self.subTest(attrs=other.attrs):
                self.assertEqual(u03.turn_of(_Chat(self.ASKED, other)), (self.ASKED, None))

    def test_a_request_without_a_turn_or_asked_twice_is_not_the_question(self):
        self.assertEqual(u03.turn_of(_Chat(_El("user-bubble", u03.QUESTION, {"y": 0}))), (None, None))
        self.assertEqual(u03.turn_of(_Chat(self.ASKED, bubble("user-bubble", "2", u03.QUESTION, 9))), (None, None))


class InTheWorkspace(unittest.TestCase):
    def checks(self, *thread, targets=("claude",)):
        chat = _Chat(*thread, *composer())
        got = {}
        j = SimpleNamespace(page=chat, wait=lambda cond, s, what: cond(), check=lambda name, ok, **kw: got.__setitem__(name, bool(ok)),
                            rec={"posts": [{"status": 202, "method": "POST", "url": "/api/v1/chats/c1/messages", "body": {"text": u03.QUESTION, "targets": list(targets)}}]})
        _El.click = lambda self: None
        chat.els.append(_El("session-composer-send", box={"y": 91}))
        u03.ask_in_workspace(j)
        return {k for k, ok in got.items() if not ok}

    def test_the_answer_under_its_question_from_the_helper_asked_passes(self):
        asked = bubble("user-bubble", "1", u03.QUESTION, 0)
        reply = dict(data_pending="false", data_agent="claude", name="Claude Code")
        self.assertEqual(self.checks(asked, bubble("seat-bubble", "1", ANSWER, 20, **reply)), set())
        self.assertEqual(self.checks(asked, bubble("seat-bubble", "1", ANSWER, 20, **{**reply, "data_agent": "codex"})), {"answer_names_its_helper"})
        self.assertEqual(self.checks(asked, bubble("seat-bubble", "1", ANSWER, 20, **reply), targets=("codex",)), {"answer_names_its_helper"})
        # The key alone is not a name: an answer that shows none, or another helper's, fails.
        for name in (None, "Codex", "Claude", "claude"):
            with self.subTest(name=name):
                self.assertEqual(self.checks(asked, bubble("seat-bubble", "1", ANSWER, 20, **{**reply, "name": name})), {"answer_names_its_helper"})
        self.assertEqual(self.checks(asked, bubble("seat-bubble", "1", f"You asked: {u03.QUESTION}", 20, **reply)), {"the_answer_has_a_body"})
        self.assertEqual(self.checks(bubble("seat-bubble", "1", ANSWER, 0, **reply), bubble("user-bubble", "1", u03.QUESTION, 20)),
                         {"answer_sits_under_its_question", "question_drawn_above_answer"})

    def test_no_finished_answer_fails_every_check_about_it(self):
        self.assertEqual(self.checks(bubble("user-bubble", "1", u03.QUESTION, 0)),
                         {"an_answer_arrives", "answer_sits_under_its_question", "the_answer_has_a_body", "question_drawn_above_answer", "answer_names_its_helper"})


if __name__ == "__main__":
    unittest.main()
