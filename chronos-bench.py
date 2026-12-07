"""chronos-bench — benchmark and rank public NTP servers.

Probes each host N times over UDP/123, validates every reply (mode, version,
stratum, KoD, originate-timestamp echo), computes RTT and clock offset using
the standard four-timestamp algorithm, and prints a leaderboard ranked by a
composite score of RTT, jitter, and packet loss.

Run `python chronos-bench.py --help` for CLI options.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import csv
import enum
import json
import math
import socket
import statistics
import struct
import sys
import time
from dataclasses import dataclass
from typing import Optional

# ---------------------------------------------------------------------------
# Built-in server list. Parsed at import time; see parse_servers() below.
# Lines are whitespace-separated; "#" starts a comment (inline or full-line).
# ---------------------------------------------------------------------------
RAW_SERVERS = """
# Google
 time.google.com time1.google.com time2.google.com time3.google.com time4.google.com time.android.com
# Amazon
 time.aws.com amazon.pool.ntp.org 0.amazon.pool.ntp.org 1.amazon.pool.ntp.org 2.amazon.pool.ntp.org 3.amazon.pool.ntp.org
# Cloudflare / Facebook / Microsoft / Apple
 time.cloudflare.com time.facebook.com time1.facebook.com time2.facebook.com time3.facebook.com time4.facebook.com time5.facebook.com time.windows.com
 time.apple.com time-macos.apple.com time-ios.apple.com time1.apple.com time2.apple.com time3.apple.com time4.apple.com time5.apple.com time6.apple.com time7.apple.com time.euro.apple.com
# Legacy HP/DEC names (slashes in source treated as separate hosts)
 clepsydra.dec.com clepsydra.labs.hp.com clepsydra.hpl.hp.com usno.labs.hp.com
# NIST and Colorado
 time-a-g.nist.gov time-b-g.nist.gov time-c-g.nist.gov time-d-g.nist.gov time-a-wwv.nist.gov time-b-wwv.nist.gov time-c-wwv.nist.gov time-d-wwv.nist.gov time-a-b.nist.gov time-b-b.nist.gov time-c-b.nist.gov time-d-b.nist.gov time.nist.gov time-e-b.nist.gov time-e-g.nist.gov time-e-wwv.nist.gov time-nw.nist.gov time-a.nist.gov time-b.nist.gov utcnist.colorado.edu utcnist2.colorado.edu
# Regional / institutional providers
 ntp1.vniiftri.ru ntp2.vniiftri.ru ntp3.vniiftri.ru ntp4.vniiftri.ru ntp.sstf.nsk.ru ntp1.niiftri.irkutsk.ru ntp2.niiftri.irkutsk.ru vniiftri.khv.ru vniiftri2.khv.ru ntp21.vniiftri.ru ntp.mobatime.ru
 ntp0.ntp-servers.net ntp1.ntp-servers.net ntp2.ntp-servers.net ntp3.ntp-servers.net ntp4.ntp-servers.net ntp5.ntp-servers.net ntp6.ntp-servers.net ntp7.ntp-servers.net
 ntp1.stratum1.ru ntp2.stratum1.ru ntp3.stratum1.ru ntp4.stratum1.ru ntp5.stratum1.ru ntp1.stratum2.ru ntp2.stratum2.ru ntp3.stratum2.ru ntp4.stratum2.ru ntp5.stratum2.ru stratum1.net ntp.time.in.ua ntp2.time.in.ua ntp3.time.in.ua ntp.ru ts1.aco.net ts2.aco.net ntp1.net.berkeley.edu ntp2.net.berkeley.edu ntp.gsu.edu tick.usask.ca tock.usask.ca ntp.nsu.ru ntp.psn.ru ntp.rsu.edu.ru ntp.nict.jp x.ns.gin.ntt.net y.ns.gin.ntt.net clock.sjc.he.net clock.fmt.he.net clock.nyc.he.net ntp.fiord.ru time1.ams-ix.net time2.ams-ix.net gbg1.ntp.se gbg2.ntp.se mmo1.ntp.se mmo2.ntp.se sth1.ntp.se sth2.ntp.se svl1.ntp.se svl2.ntp.se ntp.se ntp.qix.ca ntp1.qix.ca ntp2.qix.ca ntp.yycix.ca ntp.ix.ru ntp1.hetzner.de ntp2.hetzner.de ntp3.hetzner.de time-a.as43289.net time-b.as43289.net time-c.as43289.net ntp.ripe.net clock.isc.org ntp.time.nl ntp1.time.nl ntp2.time.nl ntp0.as34288.net ntp1.as34288.net ntp1.jst.mfeed.ad.jp ntp2.jst.mfeed.ad.jp ntp3.jst.mfeed.ad.jp ntp.ntsc.ac.cn ntp.nat.ms
# NTP Pool global, regions, and vendor zones
 pool.ntp.org 0.pool.ntp.org 1.pool.ntp.org 2.pool.ntp.org 3.pool.ntp.org europe.pool.ntp.org 0.europe.pool.ntp.org 1.europe.pool.ntp.org 2.europe.pool.ntp.org 3.europe.pool.ntp.org asia.pool.ntp.org 0.asia.pool.ntp.org 1.asia.pool.ntp.org 2.asia.pool.ntp.org 3.asia.pool.ntp.org ru.pool.ntp.org 0.ru.pool.ntp.org 1.ru.pool.ntp.org 2.ru.pool.ntp.org 3.ru.pool.ntp.org north-america.pool.ntp.org 0.north-america.pool.ntp.org 1.north-america.pool.ntp.org 2.north-america.pool.ntp.org 3.north-america.pool.ntp.org
 0.gentoo.pool.ntp.org 1.gentoo.pool.ntp.org 2.gentoo.pool.ntp.org 3.gentoo.pool.ntp.org 0.arch.pool.ntp.org 1.arch.pool.ntp.org 2.arch.pool.ntp.org 3.arch.pool.ntp.org 0.fedora.pool.ntp.org 1.fedora.pool.ntp.org 2.fedora.pool.ntp.org 3.fedora.pool.ntp.org 0.opensuse.pool.ntp.org 1.opensuse.pool.ntp.org 2.opensuse.pool.ntp.org 3.opensuse.pool.ntp.org 0.centos.pool.ntp.org 1.centos.pool.ntp.org 2.centos.pool.ntp.org 3.centos.pool.ntp.org 0.debian.pool.ntp.org 1.debian.pool.ntp.org 2.debian.pool.ntp.org 3.debian.pool.ntp.org 0.askozia.pool.ntp.org 1.askozia.pool.ntp.org 2.askozia.pool.ntp.org 3.askozia.pool.ntp.org 0.freebsd.pool.ntp.org 1.freebsd.pool.ntp.org 2.freebsd.pool.ntp.org 3.freebsd.pool.ntp.org 0.netbsd.pool.ntp.org 1.netbsd.pool.ntp.org 2.netbsd.pool.ntp.org 3.netbsd.pool.ntp.org 0.openbsd.pool.ntp.org 1.openbsd.pool.ntp.org 2.openbsd.pool.ntp.org 3.openbsd.pool.ntp.org 0.dragonfly.pool.ntp.org 1.dragonfly.pool.ntp.org 2.dragonfly.pool.ntp.org 3.dragonfly.pool.ntp.org 0.pfsense.pool.ntp.org 1.pfsense.pool.ntp.org 2.pfsense.pool.ntp.org 3.pfsense.pool.ntp.org 0.opnsense.pool.ntp.org 1.opnsense.pool.ntp.org 2.opnsense.pool.ntp.org 3.opnsense.pool.ntp.org 0.smartos.pool.ntp.org 1.smartos.pool.ntp.org 2.smartos.pool.ntp.org 3.smartos.pool.ntp.org 0.android.pool.ntp.org 1.android.pool.ntp.org 2.android.pool.ntp.org 3.android.pool.ntp.org 0.amazon.pool.ntp.org 1.amazon.pool.ntp.org 2.amazon.pool.ntp.org 3.amazon.pool.ntp.org 0.ubnt.pool.ntp.org 1.ubnt.pool.ntp.org 2.ubnt.pool.ntp.org 3.ubnt.pool.ntp.org
# Additional public servers
 tick.usno.navy.mil tock.usno.navy.mil ntp2.usno.navy.mil timekeeper.isi.edu rackety.udel.edu mizbeaver.udel.edu otc1.psu.edu gnomon.cc.columbia.edu navobs1.gatech.edu navobs1.wustl.edu now.okstate.edu ntp.colby.edu ntp-s1.cise.ufl.edu bonehed.lcs.mit.edu level1e.cs.unc.edu tick.ucla.edu tick.uh.edu ntpstm.netbone-digital.com nist1.symmetricom.com ntp.quintex.com ntp1.conectiv.com tock.usshc.com t2.timegps.net gps.layer42.net ntp-ca.stygium.net sesku.planeacion.net ntp0.nl.uu.net ntp1.nl.uu.net navobs1.oar.net ntp-galway.hea.net ntp1.ona.org ntp.your.org ntp.mrow.org time.fu-berlin.de ntps1-0.cs.tu-berlin.de ntps1-1.cs.tu-berlin.de ntps1-0.uni-erlangen.de ntps1-1.uni-erlangen.de ntp1.fau.de ntp2.fau.de ntp.dianacht.de zeit.fu-berlin.de ptbtime1.ptb.de ptbtime2.ptb.de rustime01.rus.uni-stuttgart.de rustime02.rus.uni-stuttgart.de chime1.surfnet.nl ntp.vsl.nl asynchronos.iiss.at ntp.nic.cz time.ufe.cz ntp.fizyka.umk.pl tempus1.gum.gov.pl tempus2.gum.gov.pl ntp1.usv.ro ntp3.usv.ro timehost.lysator.liu.se time1.stupi.se time.nrc.ca clock.uregina.ca cronos.cenam.mx ntp.lcf.mx hora.roa.es minuto.roa.es ntp1.inrim.it ntp2.inrim.it ntp1.oma.be ntp2.oma.be ntp.atomki.mta.hu ntp.i2t.ehu.eus ntp.neel.ch ntp.neu.edu.cn ntps1.pads.ufrj.br ntp.shoa.cl time.esa.int time1.esa.int
# User's original IP (kept for compatibility with the original dataset)
 220.130.158.52
"""


def parse_servers(blob: str) -> tuple[str, ...]:
    """Parse whitespace-separated hostnames; ``#`` starts a comment (inline or full line)."""
    hosts: list[str] = []
    for line in blob.splitlines():
        hosts.extend(line.split("#", 1)[0].split())
    return tuple(dict.fromkeys(hosts))


SERVERS: tuple[str, ...] = parse_servers(RAW_SERVERS)
NTP_EPOCH = 2_208_988_800  # seconds between 1900-01-01 and 1970-01-01
NTP_PORT = 123


class ErrorKind(str, enum.Enum):
    TIMEOUT = "timeout"
    DNS = "dns"
    KOD = "kiss_o_death"
    UNSYNCHRONIZED = "unsynchronized"
    ORIGIN_MISMATCH = "origin_mismatch"
    SHORT_REPLY = "short_reply"
    INVALID_REPLY = "invalid_reply"
    OTHER = "other"


@dataclass
class Result:
    """A single probe outcome (success or failure)."""
    host: str
    ms: Optional[float]
    offset_ms: Optional[float]
    stratum: Optional[int]
    detail: str
    error_kind: Optional[ErrorKind] = None
    sample: int = 1

    @property
    def ok(self) -> bool:
        return self.error_kind is None and self.ms is not None


def ntp_query(host: str, timeout: float, sample: int = 1) -> Result:
    """Send one NTP client request, trying every resolved address.

    Returns a :class:`Result`; ``error_kind`` is set on failure. The
    originate-timestamp check protects against spoofed/off-path replies.
    """
    try:
        infos = socket.getaddrinfo(host, NTP_PORT, type=socket.SOCK_DGRAM)
    except OSError as exc:
        return Result(host, None, None, None, f"DNS: {exc}", ErrorKind.DNS, sample)
    if not infos:
        return Result(host, None, None, None, "DNS returned no addresses", ErrorKind.DNS, sample)

    last_error: Optional[Result] = None
    for family, socktype, proto, _canon, sockaddr in infos:
        packet = bytearray(48)
        packet[0] = 0x23  # LI=0, VN=4, Mode=3 (client)
        try:
            with socket.socket(family, socktype, proto) as sock:
                sock.settimeout(timeout)
                # Capture t1 as close to send as possible: DNS + socket setup
                # must not make the NTP transmit timestamp stale.
                t1_unix = time.time()
                t1_ntp = t1_unix + NTP_EPOCH
                sec = int(t1_ntp)
                frac = min(max(int((t1_ntp - sec) * (1 << 32)), 0), (1 << 32) - 1)
                struct.pack_into("!II", packet, 40, sec, frac)
                start = time.perf_counter()
                sock.sendto(packet, sockaddr)
                data, peer = sock.recvfrom(512)
        except socket.timeout:
            last_error = Result(host, None, None, None, "timed out", ErrorKind.TIMEOUT, sample)
            continue
        except OSError as exc:
            last_error = Result(host, None, None, None,
                                f"{type(exc).__name__}: {exc}", ErrorKind.OTHER, sample)
            continue

        rtt_s = time.perf_counter() - start
        t4_unix = t1_unix + rtt_s  # same clock interval as monotonic RTT

        if len(data) < 48:
            last_error = Result(host, None, None, None,
                                f"short response ({len(data)} bytes)",
                                ErrorKind.SHORT_REPLY, sample)
            continue

        li, vn, mode = data[0] >> 6, (data[0] >> 3) & 7, data[0] & 7
        stratum = data[1]
        refid = data[12:16].decode("ascii", errors="replace")

        if li == 3 or stratum == 0:
            return Result(host, None, None, stratum,
                          f"kiss-o'-death/unsynchronized ({refid})", ErrorKind.KOD, sample)
        if stratum >= 16:
            last_error = Result(host, None, None, stratum,
                                f"unsynchronized stratum {stratum}",
                                ErrorKind.UNSYNCHRONIZED, sample)
            continue
        if mode != 4 or vn not in (3, 4) or li not in (0, 1, 2):
            last_error = Result(host, None, None, stratum,
                                f"invalid NTP response from {peer[0]}",
                                ErrorKind.INVALID_REPLY, sample)
            continue

        orig_sec, orig_frac = struct.unpack_from("!II", data, 24)
        if orig_sec != sec or abs(orig_frac - frac) > 1:
            last_error = Result(host, None, None, stratum,
                                "originate timestamp mismatch",
                                ErrorKind.ORIGIN_MISMATCH, sample)
            continue

        r_sec, r_frac = struct.unpack_from("!II", data, 32)
        x_sec, x_frac = struct.unpack_from("!II", data, 40)
        t2 = r_sec + r_frac / 2 ** 32 - NTP_EPOCH
        t3 = x_sec + x_frac / 2 ** 32 - NTP_EPOCH
        rtt_ms = rtt_s * 1000.0
        offset_ms = (((t2 - t1_unix) + (t3 - t4_unix)) * 0.5) * 1000.0
        return Result(host, rtt_ms, offset_ms, stratum,
                      f"NTP response; {peer[0]}", None, sample)

    return last_error or Result(host, None, None, None,
                                "no usable address", ErrorKind.OTHER, sample)


def score_results(samples: list[Result], repeats: int) -> tuple[float, float, float, float]:
    """Return ``(score, median_rtt_ms, rtt_jitter_ms, median_offset_ms)``.

    Score is a heuristic in "milliseconds-equivalent points":

        score = median_rtt_ms
              + 0.5 * rtt_jitter_ms
              + 0.5 * offset_jitter_ms
              + 10.0 * loss_pct

    Lower is better. KoD and unsynchronized replies count as "received" for
    reachability (so a rate-limited but healthy server isn't punished as if it
    were dead) but they are not timing samples and cannot appear in rankings.
    Servers with zero successful samples get ``score = inf``.
    """
    good = [r for r in samples if r.ok]
    if not good:
        return float("inf"), float("inf"), float("inf"), float("nan")

    rtts = [r.ms for r in good if r.ms is not None]
    offsets = [r.offset_ms for r in good if r.offset_ms is not None]
    median_rtt = statistics.median(rtts)
    rtt_jitter = statistics.pstdev(rtts) if len(rtts) > 1 else 0.0
    offset_jitter = statistics.pstdev(offsets) if len(offsets) > 1 else 0.0

    received_non_kod = sum(
        r.ok or r.error_kind in (ErrorKind.KOD, ErrorKind.UNSYNCHRONIZED)
        for r in samples
    )
    failed = max(0, repeats - received_non_kod)
    loss_pct = 100.0 * failed / repeats

    score = median_rtt + 0.5 * rtt_jitter + 0.5 * offset_jitter + 10.0 * loss_pct
    median_offset = statistics.median(offsets) if offsets else float("nan")
    return score, median_rtt, rtt_jitter, median_offset


def _build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="chronos-bench",
        description="Benchmark public NTP servers concurrently over UDP/123 and rank them.",
    )
    p.add_argument("--timeout", type=float, default=2.0,
                   help="per-address timeout in seconds (default: 2.0)")
    p.add_argument("--repeats", type=int, default=3,
                   help="probes per server (default: 3)")
    p.add_argument("--workers", type=int, default=20,
                   help="maximum concurrent requests (default: 20)")
    p.add_argument("--limit", type=int, default=0,
                   help="test only first N built-in hosts; 0 means all (default: 0)")
    p.add_argument("--servers", metavar="HOST[,HOST...]",
                   help="comma-separated host list (overrides built-in list)")
    p.add_argument("--servers-file", metavar="PATH",
                   help="read hosts from a file (whitespace/comma separated; # comments supported)")
    p.add_argument("--csv", metavar="PATH",
                   help="save per-probe results as CSV")
    p.add_argument("--json", metavar="PATH",
                   help="save per-probe results and ranked summary as JSON")
    p.add_argument("--quiet", action="store_true",
                   help="suppress per-probe progress output")
    return p


def _resolve_hosts(args: argparse.Namespace) -> list[str]:
    if args.servers is not None and args.servers_file is not None:
        raise SystemExit("error: --servers and --servers-file are mutually exclusive")
    if args.servers_file is not None:
        try:
            blob = open(args.servers_file, encoding="utf-8").read()
        except OSError as exc:
            raise SystemExit(f"error: cannot read --servers-file: {exc}")
        return list(parse_servers(blob.replace(",", " ")))
    if args.servers is not None:
        return list(dict.fromkeys(h.strip() for h in args.servers.split(",") if h.strip()))
    return list(SERVERS[:args.limit] if args.limit else SERVERS)


def main(argv: Optional[list[str]] = None) -> int:
    parser = _build_arg_parser()
    args = parser.parse_args(argv)

    if args.timeout <= 0 or args.repeats < 1 or args.workers < 1 or args.limit < 0:
        parser.error("timeout/workers must be positive, repeats at least 1, and limit non-negative")

    hosts = _resolve_hosts(args)
    if not hosts:
        parser.error("server list must contain at least one non-empty host")

    jobs = [(host, n) for host in hosts for n in range(1, args.repeats + 1)]
    results: list[Result] = []
    print(f"Testing {len(hosts)} unique hosts, {args.repeats} sample(s) each; UDP/123.")

    with cf.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(ntp_query, host, args.timeout, n): (host, n)
                   for host, n in jobs}
        for future in cf.as_completed(futures):
            host, sample_no = futures[future]
            try:
                result = future.result()
            except Exception as exc:  # noqa: BLE001 — defensive: never let a worker kill the run
                result = Result(host, None, None, None,
                                f"unexpected error: {exc}", ErrorKind.OTHER, sample_no)
            results.append(result)
            if not args.quiet:
                if result.ok:
                    line = (f"{host:<38} {result.ms:.2f} ms | "
                            f"offset {result.offset_ms:+.2f} ms | stratum {result.stratum}")
                else:
                    line = (f"{host:<38} "
                            f"{result.error_kind.value if result.error_kind else 'error'}: "
                            f"{result.detail}")
                print(line + (f" [sample {sample_no}]" if args.repeats > 1 else ""))

    by_host: dict[str, list[Result]] = {host: [] for host in hosts}
    for result in results:
        by_host[result.host].append(result)

    ranked = sorted(
        ((score_results(samples, args.repeats), host, samples)
         for host, samples in by_host.items()),
        key=lambda item: item[0][0],
    )
    responding = sum(any(r.ok for r in samples) for samples in by_host.values())

    print(f"\nSummary: {responding}/{len(hosts)} hosts responded at least once.")
    print("Best hosts (score = RTT + 0.5*RTT jitter + 0.5*offset jitter + 10*loss%):")
    for metrics, host, samples in ranked[:10]:
        score, med_rtt, jitter, med_offset = metrics
        if score == float("inf"):
            continue
        received = sum(
            r.ok or r.error_kind in (ErrorKind.KOD, ErrorKind.UNSYNCHRONIZED)
            for r in samples
        )
        loss = 100 * (args.repeats - received) / args.repeats
        off_disp = "n/a" if not math.isfinite(med_offset) else f"{med_offset:+.2f} ms"
        print(f"  {host:<38} score={score:.2f}  RTT={med_rtt:.2f} ms  "
              f"jitter={jitter:.2f} ms  offset={off_disp}  loss={loss:.0f}%")

    ordered_results = sorted(results, key=lambda r: (r.host, r.sample))

    if args.csv:
        with open(args.csv, "w", newline="", encoding="utf-8") as fh:
            writer = csv.writer(fh)
            writer.writerow(("server", "sample", "ok", "rtt_ms", "offset_ms",
                             "stratum", "error_kind", "detail"))
            for r in ordered_results:
                writer.writerow((
                    r.host, r.sample, r.ok, r.ms, r.offset_ms, r.stratum,
                    r.error_kind.value if r.error_kind else "", r.detail,
                ))
        print(f"\nCSV saved to {args.csv}")

    if args.json:
        payload = {
            "hosts_tested": len(hosts),
            "repeats": args.repeats,
            "responding_hosts": responding,
            "generated_at_unix": time.time(),
            "results": [
                {
                    "server": r.host, "sample": r.sample, "ok": r.ok,
                    "rtt_ms": r.ms, "offset_ms": r.offset_ms, "stratum": r.stratum,
                    "error_kind": r.error_kind.value if r.error_kind else None,
                    "detail": r.detail,
                }
                for r in ordered_results
            ],
            "ranked_summary": [
                {
                    "server": host,
                    "score_ms": None if not math.isfinite(metrics[0]) else round(metrics[0], 3),
                    "median_rtt_ms": None if not math.isfinite(metrics[1]) else round(metrics[1], 3),
                    "rtt_jitter_ms": None if not math.isfinite(metrics[2]) else round(metrics[2], 3),
                    "median_offset_ms": None if not math.isfinite(metrics[3]) else round(metrics[3], 3),
                    "successes": sum(r.ok for r in samples),
                    "attempts": args.repeats,
                }
                for metrics, host, samples in ranked
                if metrics[0] != float("inf")
            ],
        }
        with open(args.json, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, allow_nan=False)
        print(f"JSON saved to {args.json}")

    print("\nNote: this tests reachability and timing, not suitability as a trusted time source.")
    return 0 if responding else 1


if __name__ == "__main__":
    sys.exit(main())
