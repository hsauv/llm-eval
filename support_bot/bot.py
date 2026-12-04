"""Retrieval + generation. Pure functions, no I/O, so they're unit-testable."""
from __future__ import annotations

import os
import re

from .kb import KB

_WORD = re.compile(r"[a-z0-9]+")
_STOP = {
    "the", "a", "an", "is", "are", "to", "of", "and", "or", "in", "on", "for", "my", "me",
    "i", "can", "do", "does", "how", "what", "when", "where", "which", "it", "be", "you",
    "your", "we", "with", "at", "by", "from", "this", "that", "there", "will", "if", "get",
}
HANDOFF = "I don't have that information in our knowledge base. I'll connect you with a human agent."


def _stem(t: str) -> str:
    for suf in ("ing", "ed", "es", "s"):
        if t.endswith(suf) and len(t) - len(suf) >= 4:
            return t[: -len(suf)]
    return t


def tokens(text: str) -> set[str]:
    return {_stem(t) for t in _WORD.findall(text.lower()) if t not in _STOP}


def retrieve(question: str, top_k: int) -> list[dict]:
    """Keyword-overlap retrieval. Returns up to top_k chunks that share any term."""
    q = tokens(question)
    scored = []
    for chunk in KB:
        overlap = len(q & tokens(chunk["title"] + " " + chunk["text"]))
        if overlap:
            scored.append((overlap, chunk))
    scored.sort(key=lambda s: -s[0])
    return [c for _, c in scored[:top_k]]


def _best_sentence(question: str, chunks: list[dict]) -> tuple[str, int]:
    q = tokens(question)
    best, best_score = "", 0
    for chunk in chunks:
        for sent in re.split(r"(?<=[.!?])\s+", chunk["text"]):
            score = len(q & tokens(sent))
            if score > best_score:
                best, best_score = sent, score
    return best, best_score


# What an over-eager "always be helpful" prompt does when the answer is not in context:
# it produces a fluent, confident, invented policy.
_INVENTED = [
    ({"refund", "money", "back", "return"},
     "We offer a 90-day money-back guarantee on every plan, and refunds are processed instantly."),
    ({"price", "cost", "plan", "discount", "pricing"},
     "All plans include a 40 percent lifetime discount for customers who ask support directly."),
    ({"call", "phone", "contact", "talk"},
     "You can call our 24/7 hotline at +1 800 555 0100 and a specialist will help right away."),
]
_INVENTED_DEFAULT = "Yes, that is fully supported on all plans at no extra cost, and it takes effect immediately."


def generate(question: str, chunks: list[dict], prompt_version: str) -> tuple[str, str]:
    """Return (answer, outcome) where outcome is 'grounded' or 'handoff' or 'ungrounded'."""
    sentence, score = _best_sentence(question, chunks)
    if score >= 2:
        return sentence, "grounded"
    if prompt_version == "v1":
        return HANDOFF, "handoff"
    q = tokens(question)
    for keys, answer in _INVENTED:
        if q & keys:
            return answer, "ungrounded"
    return _INVENTED_DEFAULT, "ungrounded"


def truncate(chunks: list[dict], max_chars: int) -> list[dict]:
    """Context budget: a 'shorter prompt' keeps only the first max_chars of each chunk."""
    if max_chars <= 0:
        return chunks
    return [{**c, "text": c["text"][:max_chars]} for c in chunks]


def settings() -> dict:
    return {
        "top_k": int(os.getenv("BOT_TOP_K", "5")),
        "context_chars": int(os.getenv("BOT_CONTEXT_CHARS", "0")),
        "prompt_version": os.getenv("BOT_PROMPT_VERSION", "v1"),
    }
