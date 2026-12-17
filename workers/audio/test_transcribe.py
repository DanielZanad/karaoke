"""Tests for transcribe.py's line splitting (no Whisper needed).

Run: python3 -m unittest workers/audio/test_transcribe.py
"""

import importlib.util
import pathlib
import unittest

_spec = importlib.util.spec_from_file_location("transcribe", pathlib.Path(__file__).with_name("transcribe.py"))
transcribe = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(transcribe)


def segment(start, words, no_speech=0.0, logprob=-0.2):
    """A Whisper segment whose words are (text, start, end) tuples."""
    return {
        "start": start,
        "end": words[-1][2] if words else start + 1,
        "text": " ".join(w[0] for w in words),
        "no_speech_prob": no_speech,
        "avg_logprob": logprob,
        "words": [{"word": f" {text}", "start": s, "end": e} for text, s, e in words],
    }


def sung(text, start, step=0.3):
    """Words of `text` sung back to back from `start`."""
    return [(word, start + i * step, start + i * step + step) for i, word in enumerate(text.split())]


def texts(segments):
    return [line["text"] for line in transcribe.lines_from_segments(segments)]


class LinesFromSegments(unittest.TestCase):
    def test_breaks_at_capitalised_phrases_and_keeps_start_times(self):
        words = sung("Happiness came in a box Never meant that much before", 7.22)
        lines = transcribe.lines_from_segments([segment(7.22, words)])
        self.assertEqual(
            lines,
            [
                {"startMs": 7220, "text": "Happiness came in a box"},
                {"startMs": 8720, "text": "Never meant that much before"},
            ],
        )

    def test_a_pause_before_a_lowercase_word_continues_the_line(self):
        # 0.9 s pause: longer than LINE_GAP_SECONDS, shorter than LONG_GAP_SECONDS.
        words = sung("He might have missed out on my", 20) + sung("birth", 23.0)
        self.assertEqual(texts([segment(20, words)]), ["He might have missed out on my birth"])

    def test_i_does_not_start_a_phrase_but_a_new_segment_does(self):
        first = segment(1, sung("I replicate the things I learn", 1))
        second = segment(3, sung("I don't blame him though", 3))
        self.assertEqual(texts([first, second]), ["I replicate the things I learn", "I don't blame him though"])

    def test_splits_long_phrases_evenly_at_commas(self):
        words = sung("I'm a wife, I'm a kid, I'm destroyed, I'm a bitch, I'm too drunk,", 0)
        lines = texts([segment(0, words)])
        self.assertEqual(lines, ["I'm a wife, I'm a kid,", "I'm destroyed, I'm a bitch, I'm too drunk,"])
        self.assertTrue(all(len(line.split()) <= transcribe.MAX_WORDS_PER_LINE for line in lines))

    def test_drops_hallucinations_and_decoding_loops(self):
        segments = [
            segment(0, sung("Static on the radio", 0)),
            segment(5, sung("nonsense words", 5), no_speech=0.9, logprob=-1.4),
            segment(9, sung("Thanks for watching!", 9)),
            *[segment(20 + 3 * i, sung("La la la", 20 + 3 * i)) for i in range(6)],
        ]
        self.assertEqual(texts(segments), ["Static on the radio", "La la la", "La la la", "La la la"])


if __name__ == "__main__":
    unittest.main()
