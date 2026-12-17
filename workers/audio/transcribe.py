#!/usr/bin/env python3
"""Transcribes a separated vocal track into timed lyric lines.

Run by the audio worker for `transcribe-vocals` jobs. Writes JSON matching
packages/contracts/transcript.v1.schema.json:

    {"contractVersion": 1, "language": "en", "model": "small",
     "lines": [{"startMs": 5830, "text": "I used to lick cream"}]}

Timings come from this exact audio, so they need no offset. Lines break where
a sung phrase ends (a pause, end punctuation, or a capitalised new phrase);
long phrases are split evenly, preferring commas, and stray one- or two-word
fragments are joined to their neighbour. Silence and music hallucinations
("Thanks for watching", lone ♪) are dropped.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile

#: A new line starts after this much silence before a capitalised word...
LINE_GAP_SECONDS = 0.6
#: ...or this much before any word (a lowercase word usually continues).
LONG_GAP_SECONDS = 1.5
#: Longer phrases are split into balanced lines of at most this many words.
MAX_WORDS_PER_LINE = 8
#: Lines this short are joined to a neighbour sung right next to them.
ORPHAN_WORDS = 2
ORPHAN_GAP_SECONDS = 0.35
MAX_LINE_CHARS = 300
MAX_LINES = 2000

HALLUCINATION = re.compile(
    r"thanks? (you )?for watching|subscribe|subtitles? by|captions? by|amara\.org|transcribed by",
    re.IGNORECASE,
)
#: Capitalised words that do not start a new phrase.
ALWAYS_CAPITALISED = re.compile(r"^(I|I'm|I'll|I've|I'd|God|Lord|Jesus)\W*$")


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _words(segments: list[dict]) -> list[dict]:
    """All sung words in order, without segments Whisper likely invented."""
    words: list[dict] = []
    for segment in segments:
        # Confidently "no speech" and poorly decoded: almost always invented.
        if segment.get("no_speech_prob", 0.0) > 0.6 and segment.get("avg_logprob", 0.0) < -1.0:
            continue
        if HALLUCINATION.search(segment.get("text", "")):
            continue
        segment_words = segment.get("words") or []
        if not segment_words and _clean(segment.get("text", "")):
            # No word timings: treat the segment as one word-like unit.
            segment_words = [{"word": segment["text"], "start": segment["start"], "end": segment["end"]}]
        first = True
        for word in segment_words:
            text = _clean(word.get("word", ""))
            if text:
                words.append(
                    {"text": text, "start": float(word["start"]), "end": float(word["end"]), "opens_segment": first}
                )
                first = False
    return words


def _starts_phrase(previous: dict, word: dict, current_length: int) -> bool:
    gap = word["start"] - previous["end"]
    capitalised = word["text"][0].isupper()
    if gap > LONG_GAP_SECONDS or (gap > LINE_GAP_SECONDS and capitalised):
        return True
    if previous["text"][-1] in ".?!":
        return True
    # Whisper starts segments at pauses in the singing.
    if word["opens_segment"] and capitalised and current_length >= 2:
        return True
    # Whisper capitalises the start of each sung phrase.
    return current_length >= 3 and capitalised and not ALWAYS_CAPITALISED.match(word["text"])


def _good_break(phrase: list[dict], index: int) -> bool:
    """Whether a line may well start at `phrase[index]`."""
    word = phrase[index]
    return phrase[index - 1]["text"].endswith(",") or word["opens_segment"] or word["text"][0].isupper()


def _balanced(phrase: list[dict]) -> list[list[dict]]:
    """Splits a long phrase into even lines, preferring natural breaks."""
    count = -(-len(phrase) // MAX_WORDS_PER_LINE)
    if count <= 1:
        return [phrase]
    cuts: list[int] = []
    for index in range(1, count):
        ideal = round(index * len(phrase) / count)
        options = [i for i in range(ideal - 2, ideal + 3) if (cuts[-1] if cuts else 0) < i < len(phrase)]
        natural = [i for i in options if _good_break(phrase, i)]
        cuts.append(min(natural, key=lambda i: abs(i - ideal)) if natural else ideal)
    bounds = [0, *cuts, len(phrase)]
    return [phrase[a:b] for a, b in zip(bounds, bounds[1:]) if b > a]


def _merge_orphans(lines: list[list[dict]]) -> list[list[dict]]:
    """Joins one- or two-word fragments to the line they are sung with."""
    merged: list[list[dict]] = []
    for line in lines:
        previous = merged[-1] if merged else None
        if (
            previous
            and (len(line) <= ORPHAN_WORDS or len(previous) <= ORPHAN_WORDS)
            and line[0]["start"] - previous[-1]["end"] <= ORPHAN_GAP_SECONDS
            and len(previous) + len(line) <= MAX_WORDS_PER_LINE
            and previous[-1]["text"][-1] not in ".?!"
        ):
            previous.extend(line)
        else:
            merged.append(list(line))
    return merged


def lines_from_segments(segments: list[dict]) -> list[dict]:
    """Turns Whisper segments (with word timestamps) into lyric lines."""
    phrases: list[list[dict]] = []
    for word in _words(segments):
        if phrases and not _starts_phrase(phrases[-1][-1], word, len(phrases[-1])):
            phrases[-1].append(word)
        else:
            phrases.append([word])
    split = [line for phrase in phrases for line in _balanced(phrase)]

    lines: list[dict] = []
    for line in _merge_orphans(split):
        text = _clean(" ".join(word["text"] for word in line))[:MAX_LINE_CHARS]
        if not re.search(r"\w", text):
            continue
        # A decoding loop repeats one line many times; a chorus rarely does 4+.
        if len(lines) >= 3 and all(previous["text"] == text for previous in lines[-3:]):
            continue
        lines.append({"startMs": max(0, round(line[0]["start"] * 1000)), "text": text})
    lines.sort(key=lambda line: line["startMs"])
    return lines[:MAX_LINES]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--model", default="small")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--language", default="")
    args = parser.parse_args()

    import whisper  # imported late so `lines_from_segments` is testable without it

    model = whisper.load_model(args.model, device=args.device)
    result = model.transcribe(
        args.input,
        language=args.language or None,
        word_timestamps=True,
        condition_on_previous_text=False,
        hallucination_silence_threshold=2.0,
        fp16=args.device.startswith("cuda"),
        verbose=None,
    )
    document = {
        "contractVersion": 1,
        "language": result.get("language") or None,
        "model": args.model,
        "lines": lines_from_segments(result.get("segments", [])),
    }
    directory = os.path.dirname(os.path.abspath(args.output))
    with tempfile.NamedTemporaryFile("w", dir=directory, delete=False, suffix=".partial", encoding="utf-8") as handle:
        json.dump(document, handle, ensure_ascii=False)
        temporary = handle.name
    os.replace(temporary, args.output)
    print(f"transcribed {len(document['lines'])} lines, language {document['language']}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
