"""Exercise both window profiles, cache replays and length rejections offline."""

import hashlib
import io
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "suite"))
from context import LENGTHS, sized, sweep
from server import RESERVE, WINDOWS


class Tokenizer:
    """Stand in for an endpoint that rejects inputs beyond the active window."""

    model = "local"

    def __init__(self, window):
        self.window = window
        self.rejections = 0

    def json(self, path, body):
        assert path == "/tokenize" and body["add_generation_prompt"]
        content = body["messages"][-1]["content"]
        count = 100 + len(content) // 3 + content.count("Б")
        if count > self.window:
            self.rejections += 1
            raise HTTPError(
                path, 400, "maximum context length exceeded", {}, io.BytesIO()
            )
        return {"count": count}


class WindowTests(unittest.TestCase):
    def test_longest_samples_preserve_all_three_codes_and_reserve(self):
        for window in WINDOWS:
            server = Tokenizer(window)
            text = "a" * 2800 + "Б" * window * 2
            target = LENGTHS[window][-1]
            turns, answers, used = sized(server, text, target, "series-a")
            self.assertGreaterEqual(used, target - 24)
            self.assertLessEqual(used + RESERVE, window)
            positions = [turns[1]["content"].index(code) for code in answers.values()]
            self.assertEqual(positions, sorted(positions))
            self.assertGreater(server.rejections, 0)

    def test_repeat_uses_the_same_inputs_per_client(self):
        args = SimpleNamespace(lengths=[4096], clients=2, repeat=1, series="pilot")
        waves = []

        def capture(server, sample):
            payload = json.dumps(sample[0]).encode()
            return hashlib.sha256(payload).hexdigest()

        with (
            patch("context.measure", capture),
            patch("context.corpus", return_value="abc " * 9000),
        ):
            sweep(
                Tokenizer(32768),
                args,
                lambda rows, *_, **kw: waves.append((kw["phase"], rows)),
            )
        self.assertEqual([phase for phase, _ in waves], ["first", "repeat"])
        self.assertEqual(waves[0][1], waves[1][1])
        self.assertEqual(len(set(waves[0][1])), args.clients)

    def test_excess_input_is_rejected_before_sampling(self):
        args = SimpleNamespace(lengths=[262144], clients=1, repeat=1, series="pilot")
        with patch("context.corpus", return_value="abc"), self.assertRaises(ValueError):
            sweep(Tokenizer(262144), args, self.fail)


if __name__ == "__main__":
    unittest.main()
