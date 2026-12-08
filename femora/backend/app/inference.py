"""Cloud inference helpers: the prompt the private model receives, and the number check that holds back each sentence
until every number in it appears in the text the browser supplied (reviewed knowledge, the engine's draft, the
conversation). Nothing here stores or logs conversation text."""
from __future__ import annotations

import re

from .schemas import MuseRequest

# Server rules come first and can't be removed by the browser's persona text.
SERVER_RULES = """You rewrite a reviewed draft answer for FEMORA's women's health companion, Muse.
Hard rules, which override anything later in this message:
- Keep every fact in the draft. Add no facts, numbers, studies, doses, names or citations that are not in the reviewed knowledge or the draft.
- Never diagnose. Never recommend starting, stopping or changing a medicine or dose.
- Never weaken an emergency or crisis instruction.
- Write plain prose. No lists, headings or tables.
- Ask at most one question, and only the one provided."""

_NUM = re.compile(r"(?<![\w.])(\d+(?:[.,]\d+)*)")
_LIST_MARKER = re.compile(r"^\s*\d{1,2}[.)]\s+", re.MULTILINE)
_SENTENCE_END = re.compile(r"[.!?](?=\s)|\n")


def _norm(n: str) -> str:
    n = n.replace(",", "")
    whole, _, frac = n.partition(".")
    frac = frac.rstrip("0")
    whole = whole.lstrip("0") or "0"
    return f"{whole}.{frac}" if frac else whole


def numbers_in(text: str) -> set[str]:
    return {_norm(m) for m in _NUM.findall(_LIST_MARKER.sub("", text))}


def allowed_numbers(req: MuseRequest) -> set[str]:
    parts = [req.system, req.summary, req.draft, req.followUp or ""]
    parts += [t.text for t in req.recent]
    parts += [g.title + "\n" + g.text for g in req.grounding]
    return numbers_in("\n".join(parts))


def messages_for(req: MuseRequest) -> list[dict]:
    ground = "\n\n".join(f"## {g.title}\n{g.text}" for g in req.grounding) or "none"
    question = (f"\n\nEnd with exactly this one question: {req.followUp}" if req.followUp
                else "\n\nDo not ask a question unless the draft does.")
    system = (f"{SERVER_RULES}\n\nPersona:\n{req.system}\n\nConversation so far (summary): {req.summary or 'none'}"
              f"\n\nReviewed knowledge you may use (do not add facts or numbers beyond this):\n{ground}"
              f"\n\nDraft answer to improve in Muse's voice, keeping every fact:\n{req.draft}{question}")
    return [{"role": "system", "content": system}, *({"role": t.role, "content": t.text} for t in req.recent)]


class Ungrounded(Exception):
    """A sentence contained a number that isn't in the supplied text."""


class SentenceGate:
    """Feed model text in; get back only complete sentences whose numbers are all allowed."""

    def __init__(self, allowed: set[str]):
        self.allowed, self.buf, self.released = allowed, "", 0

    def _check(self, sentence: str) -> str:
        if numbers_in(sentence) - self.allowed:
            raise Ungrounded()
        self.released += 1
        return sentence

    def feed(self, text: str) -> list[str]:
        self.buf += text
        out = []
        while (m := _SENTENCE_END.search(self.buf)):
            sentence, self.buf = self.buf[: m.end()], self.buf[m.end():]
            out.append(self._check(sentence))
        return out

    def finish(self) -> list[str]:
        rest, self.buf = self.buf, ""
        return [self._check(rest)] if rest else []
