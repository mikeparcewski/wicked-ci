"""U03 (J3, shape): a person asks a question in chat and gets an answer under it, from a named helper.

Path: the rail's Chat -> type a question about the fixture repo -> Send. The rail opens studio's one chat (the
conversation workspace); a studio published before it opens the older chat panel, and the same outcome is read there.
Passes when: the UI opened a chat (POST /chats 201) and sent the message (POST /chats/:id/messages 202); the answer
appears in the thread AFTER the question, visible, with a body that answers THIS question (the stub quotes it and cites
src/add.js), and the helper that answered is the one the person asked, named on the page
(the older panel says so in the answer's own footer); no page error. The stub's wording is not otherwise judged (a stub proves the wire and the layout, not an answer's quality: that is the `live` profile).
"""
import re

QUESTION = "What does add() in src/add.js return?"


# The conversation workspace (studio src/components/chat/ChatWorkspace.tsx), as a selector: its composer and its thread are
# read inside it only, since other studio pages carry the same composer.
WORKSPACE = "section.wk-chatws"


def composer(p):
    """The chat the rail opened, once its message box is on screen: "workspace", "panel" (an earlier studio), or None."""
    if p.locator(f'{WORKSPACE} [data-testid="session-composer-input"]').filter(visible=True).count() == 1:
        return "workspace"
    if p.get_by_test_id("assist-input").count() and p.get_by_test_id("assist-input").first.is_visible():
        return "panel"
    return None


def helper_label(chat):
    """The answering helper's name as the composer's own button says it, without its "(set for this chat)" note."""
    button = chat.get_by_test_id("chat-cli")
    said = button.first.get_attribute("aria-label") if button.count() else ""
    return re.sub(r"\s*\((set for this chat|default)\)\s*$", "", (said or "").replace("Answering helper:", "").strip())


def name_on(answer):
    """The helper's name a person reads on the answer itself (studio ChatThread.tsx "seat-name": the name, then the time),
    or "" when the answer shows none."""
    name = answer.locator('[data-testid="seat-name"] > span')
    return name.first.inner_text().strip() if name.count() == 1 and name.first.is_visible() else ""


def turn_of(chat):
    """`(question, answer)` of the turn that asked QUESTION: its bubble, and the finished reply of the SAME turn. Either
    is None while it is not there; a reply of another turn is never taken for this one's."""
    asked = chat.locator('[data-testid="user-bubble"][data-turn]').filter(has_text=QUESTION)
    if asked.count() != 1:
        return None, None
    turn = asked.first.get_attribute("data-turn")
    reply = chat.locator(f'[data-testid="seat-bubble"][data-turn="{turn}"][data-pending="false"]')
    return asked.first, reply.first if reply.count() == 1 else None


def ask_in_workspace(j):
    p = j.page
    chat = p.locator(WORKSPACE)
    asked, key = helper_label(chat), chat.get_by_test_id("chat-cli").first.get_attribute("data-key")
    chat.get_by_test_id("session-composer-input").fill(QUESTION)
    chat.get_by_test_id("session-composer-send").click()
    j.check("an_answer_arrives", j.wait(lambda: turn_of(chat)[1] is not None, 180, "the answer"))
    p.wait_for_timeout(1500)
    question, ans = turn_of(chat)
    order = chat.locator('[data-testid="user-bubble"], [data-testid="seat-bubble"]').evaluate_all(
        "(es) => es.map(e => ({kind: e.dataset.testid, turn: e.dataset.turn ?? null, text: e.innerText.slice(0, 80)}))")
    turn = question.get_attribute("data-turn") if question is not None else None
    mine = [m["kind"] for m in order if turn is not None and m["turn"] == turn]
    j.check("answer_sits_under_its_question", ans is not None and mine == ["user-bubble", "seat-bubble"], order=order[:6])
    if ans is not None:
        more = ans.locator("button.wk-chat-reply-more")  # a long reply shows its beginning; a person opens the rest
        if more.count() and more.first.get_attribute("aria-expanded") == "false":
            more.first.click()
    text = ans.inner_text() if ans is not None and ans.is_visible() else ""
    j.check("the_answer_has_a_body", has_the_answer(text), text=text[:240])
    qb = question.bounding_box() if question is not None and question.is_visible() else None
    ab = ans.bounding_box() if ans is not None else None
    j.check("question_drawn_above_answer", drawn_above(qb, ab), question=qb, answer=ab)
    # The helper: the answer itself says who gave it, in words, and that is the one the composer named when the person
    # asked. Behind the words, the message went to that helper alone and the reply is its own.
    shown = name_on(ans) if ans is not None else ""
    agent = ans.get_attribute("data-agent") if ans is not None else None
    sent = [w["body"] for w in j.rec["posts"] if re.match(r"^/api/v1/chats/[^/]+/messages$", w["url"]) and isinstance(w["body"], dict)]
    to = [b.get("targets") for b in sent if QUESTION in str(b.get("text"))]
    j.check("answer_names_its_helper", bool(asked) and shown == asked and bool(key) and agent == key and to == [[key]],
            asked=asked, shown_on_the_answer=shown, key=key, answered_by=agent, sent_to=to)


def ask_in_panel(j):
    """The chat of a studio published before the conversation workspace (0.24.4 and earlier)."""
    p = j.page
    p.get_by_test_id("assist-input").fill(QUESTION)
    p.get_by_test_id("assist-send").click()
    answered = j.wait(lambda: p.get_by_test_id("assist-chat-msg").count() > 0 and p.get_by_test_id("assist-answer-footer").count() > 0, 180, "the answer")
    j.check("an_answer_arrives", answered)
    p.wait_for_timeout(1500)
    order = p.evaluate("""() => [...document.querySelectorAll('[data-testid="assist-user-msg"], [data-testid="assist-chat-msg"]')]
                           .map(e => ({kind: e.dataset.testid, text: e.innerText.slice(0, 80)}))""")
    q = next((i for i, m in enumerate(order) if m["kind"] == "assist-user-msg" and QUESTION[:30] in m["text"]), None)
    a = next((i for i, m in enumerate(order) if m["kind"] == "assist-chat-msg" and q is not None and i > q), None)
    j.check("answer_sits_under_its_question", q is not None and a is not None, order=order[:6])
    # The answer itself: visible, completed, and the seat's words about THIS question (the stub's reply quotes it), with
    # its attribution inside the same answer.
    ans = p.get_by_test_id("assist-chat-msg").last
    ans_text = ans.inner_text() if ans.count() and ans.is_visible() else ""
    j.check("the_answer_has_a_body", has_the_answer(ans_text), text=ans_text[:240])
    footer_el = ans.locator('[data-testid="assist-answer-footer"]')
    footer = footer_el.first.inner_text() if footer_el.count() and footer_el.first.is_visible() else ""
    # Rendered placement: the question is visible and drawn above its answer.
    qel = p.get_by_test_id("assist-user-msg").filter(has_text=QUESTION[:30]).last
    qb = qel.bounding_box() if qel.count() and qel.is_visible() else None
    ab = ans.bounding_box() if ans.count() else None
    j.check("question_drawn_above_answer", drawn_above(qb, ab), question=qb, answer=ab)
    # The footer names THE helper this chat asked (the composer's answering-helper button), not just anyone.
    asked = helper_label(p)
    j.check("answer_names_its_helper", bool(asked) and f"Answered by {asked}" in footer, footer=footer[:160], asked=asked)


def has_the_answer(text):
    """The stub's SUBSTANCE (not only its echo of the question): add() returns the difference."""
    return "You asked:" in text and QUESTION in text and "a - b" in text and "the difference" in text


def drawn_above(question, answer):
    return question is not None and answer is not None and question["y"] + question["height"] <= answer["y"] + 1


def run(j):
    p = j.page
    p.goto(j.origin + "/jobs", wait_until="domcontentloaded")
    j.check("rail_chat_visible", j.wait(lambda: p.get_by_test_id("desk-rail-chat").is_visible(), 90, "the rail's Chat"))
    p.get_by_test_id("desk-rail-chat").click()
    chat = j.wait(lambda: composer(p), 30, "the chat composer")
    j.check("composer_opens", chat, chat=chat)
    if not chat:
        return
    (ask_in_workspace if chat == "workspace" else ask_in_panel)(j)
    writes = j.rec["writes"]
    j.check("ui_opened_a_chat", any(re.match(r"201 POST /api/v1/chats$", w) for w in writes), writes=writes)
    j.check("ui_sent_the_message", any(re.match(r"202 POST /api/v1/chats/[^/]+/messages$", w) for w in writes), writes=writes)
    j.shots("U03-chat-answered")
    j.check("no_page_errors", not j.rec["page_errors"], errors=j.rec["page_errors"][:5])
