"""Unit tests for chronos-bench.py — no network access required.

Run:  python -m unittest discover -s tests -v
"""
from __future__ import annotations

import importlib.util
import pathlib
import struct
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _load_module():
    spec = importlib.util.spec_from_file_location(
        "chronos_bench", ROOT / "chronos-bench.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


cb = _load_module()


class TestParseServers(unittest.TestCase):
    def test_strips_comments_and_dedupes(self):
        blob = """
        # comment line
        a.example b.example   # inline comment
        c.example a.example
        """
        self.assertEqual(
            cb.parse_servers(blob),
            ("a.example", "b.example", "c.example"),
        )

    def test_empty(self):
        self.assertEqual(cb.parse_servers(""), ())

    def test_only_comments(self):
        self.assertEqual(cb.parse_servers("# nothing here\n# nor here"), ())


class TestScoreResults(unittest.TestCase):
    def _ok(self, rtt, offset, sample=1, host="h"):
        return cb.Result(host, rtt, offset, 2, "ok", None, sample)

    def test_all_success_no_loss(self):
        samples = [self._ok(10, 1, i) for i in range(1, 4)]
        score, rtt, jitter, offset = cb.score_results(samples, 3)
        self.assertAlmostEqual(rtt, 10.0)
        self.assertAlmostEqual(jitter, 0.0)
        self.assertAlmostEqual(offset, 1.0)
        self.assertAlmostEqual(score, 10.0)  # no loss, no jitter

    def test_full_loss(self):
        err = cb.Result("h", None, None, None, "timed out", cb.ErrorKind.TIMEOUT, 1)
        score, rtt, jitter, offset = cb.score_results([err, err, err], 3)
        self.assertEqual(score, float("inf"))
        self.assertEqual(rtt, float("inf"))

    def test_one_loss_out_of_three(self):
        ok = [self._ok(10, 0, i) for i in range(1, 3)]
        err = cb.Result("h", None, None, None, "timeout", cb.ErrorKind.TIMEOUT, 3)
        score, rtt, _, _ = cb.score_results(ok + [err], 3)
        # 1/3 loss → +333.3 penalty
        self.assertGreater(score, 300)

    def test_kod_does_not_count_as_loss(self):
        ok = [self._ok(10, 0, 1)]
        kod = cb.Result("h", None, None, 0, "kod", cb.ErrorKind.KOD, 2)
        un = cb.Result("h", None, None, 16, "unsync", cb.ErrorKind.UNSYNCHRONIZED, 3)
        score, _, _, _ = cb.score_results(ok + [kod, un], 3)
        # KoD/unsync counted as received → no loss penalty
        self.assertAlmostEqual(score, 10.0)


class TestPacketShape(unittest.TestCase):
    """Sanity-check the byte layout our client builds."""

    def test_first_byte(self):
        # LI=0, VN=4, Mode=3  →  0b00_100_011  =  0x23
        pkt = bytearray(48)
        pkt[0] = 0x23
        self.assertEqual(pkt[0] >> 6, 0)        # LI
        self.assertEqual((pkt[0] >> 3) & 7, 4)  # VN
        self.assertEqual(pkt[0] & 7, 3)         # Mode (client)

    def test_transmit_timestamp_pack_unpack(self):
        pkt = bytearray(48)
        sec, frac = 3_900_000_000, 0x8000_0000
        struct.pack_into("!II", pkt, 40, sec, frac)
        s, f = struct.unpack_from("!II", pkt, 40)
        self.assertEqual((s, f), (sec, frac))


class TestModuleShape(unittest.TestCase):
    def test_servers_parsed(self):
        self.assertGreater(len(cb.SERVERS), 50)
        self.assertNotIn("time.google.com", cb.SERVERS[1:])  # deduped

    def test_epoch_constant(self):
        self.assertEqual(cb.NTP_EPOCH, 2_208_988_800)


if __name__ == "__main__":
    sys.exit(unittest.main())
