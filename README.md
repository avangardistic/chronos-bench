# chronos-bench

> Benchmark and rank NTP servers by latency, jitter, packet loss, and clock offset — then pick the best one for *your* network.

[![Python 3.9+](https://img.shields.io/badge/python-3.9%2B-blue.svg)](https://www.python.org/downloads/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-linux%20%7C%20macos%20%7C%20windows-lightgrey.svg)](#requirements)

Most "best NTP server" lists are written from someone else's perspective. Network distance, ISP peering, and firewall rules make the *real* answer different for every machine. **chronos-bench** measures it empirically: it probes every server you care about N times, computes robust statistics, and prints a ranked leaderboard.

```
 #  server                           IP                loss%   rtt_ms  rtt_jit   off_ms  off_jit  str    score
 1  time.cloudflare.com              162.159.200.1          0     4.21     0.31    -0.84     0.12    3     4.78
 2  time.google.com                  216.239.35.0           0     6.03     0.44     0.11     0.20    1     6.47
 3  ntp.time.nl                      5.79.108.34            0    11.87     0.92    -1.02     0.41    1    12.94
 4  pool.ntp.org                     162.159.200.123        0    14.20     1.10     2.31     0.88    2    16.61
 5  time.windows.com                 20.101.57.9           20    18.44     1.02    -3.40     1.10    2    58.43
…
```

## Features

- **5 probes per server** (configurable) — robust against a single dropped packet.
- **Real metrics**: median RTT, RTT jitter, clock offset, offset jitter, stratum, packet loss.
- **Composite ranking** so a fast-but-unstable server doesn't beat a slightly slower but rock-steady one.
- **IPv4 + IPv6** via `getaddrinfo`.
- **Hundreds of servers preloaded** — Google, Cloudflare, Apple, NIST, NTP Pool, regional pools, university and national-lab servers.
- **CSV export** for spreadsheet analysis or CI artifacts.
- **Zero dependencies** — Python standard library only.

## Requirements

- Python **3.9+**
- Outbound **UDP/123** (the NTP port). If you're behind a restrictive firewall, servers will time out — that's the tool telling you the truth.

## Installation

```bash
git clone https://github.com/<you>/chronos-bench.git
cd chronos-bench
# No pip install needed — stdlib only.
```

Or just download `ntp_benchmark.py` and run it.

## Quick start

```bash
# Benchmark the full built-in list (this takes a while — ~280 hosts × 5 probes)
python3 ntp_benchmark.py

# Faster first pass: 1-second timeout, top 20 servers only
python3 ntp_benchmark.py --limit 20 --timeout 1.0

# Your own shortlist, 10 probes each, save results
python3 ntp_benchmark.py \
    --servers time.cloudflare.com,time.google.com,pool.ntp.org \
    --probes 10 \
    --csv results.csv
```

## CLI reference

| Flag | Default | Description |
|---|---|---|
| `--servers HOST[,HOST...]` | built-in list | Comma-separated override. |
| `--probes N` | `5` | Probes per server. Use ≥10 for high-confidence rankings. |
| `--timeout SECONDS` | `2.0` | Per-probe UDP timeout. Lower for fast scans, raise on slow links. |
| `--limit N` | `0` (all) | Only test the first N servers from the list. |
| `--csv PATH` | — | Write full per-server statistics to CSV. |

## How the ranking works

For each server we collect `N` samples and compute:

| Metric | Definition |
|---|---|
| **loss%** | `100 × errors / attempts` |
| **rtt_ms** | Median round-trip time |
| **rtt_jitter** | Population std-dev of RTT |
| **off_ms** | Median `server_time − local_time` |
| **off_jitter** | Population std-dev of offset |
| **stratum** | Reported NTP stratum from the last good reply |

The **score** (lower is better):

```
score = median_rtt_ms
      + 0.5 × rtt_jitter_ms
      + 0.5 × offset_jitter_ms
      + 10  × loss_pct
```

A single dropped packet costs **+20** — enough to push a flaky server behind any server that replies every time. Weights live in `ServerReport.score` and are trivial to tune for your own priorities.

> **Why median, not mean?** One 300 ms outlier shouldn't disqualify an otherwise excellent server. Median is robust; jitter is reported separately so you can see the volatility.

## Interpreting results

- **Stratum 1** = directly attached to a reference clock (GPS/atomic). Great accuracy, but usually far away and rate-limited.
- **Stratum 2–3** = synced to stratum 1. Usually the sweet spot of accuracy vs. proximity.
- **Stratum 4+** = fine for wall-clock, not ideal for precision apps.
- **High offset but low jitter** = server has a consistent bias vs. your clock. That's your clock drifting, not theirs.
- **Low RTT, high offset jitter** = server is overloaded or rate-limiting you. Skip it.

## Recommended workflow

1. **Fast scan** — find survivors: `--timeout 1.0 --probes 2 --limit 100`
2. **Deep rank** the top ~15 survivors: `--probes 10 --csv top15.csv`
3. **Configure** your top 3 in `chrony.conf` / `ntp.conf` / `systemd-timesyncd` — redundancy beats a single "best" server.

Example `chrony.conf` for the top 3 above:

```conf
pool time.cloudflare.com iburst
pool time.google.com     iburst
pool ntp.time.nl         iburst
makestep 1.0 3
```

## Project layout

```
chronos-bench/
├── ntp_benchmark.py      # the whole tool, single file
├── README.md
└── LICENSE
```

## Roadmap

- [ ] Concurrent probing (`asyncio`) for 10× faster scans
- [ ] JSON output alongside CSV
- [ ] PTP / `systemd-timesyncd` backend support
- [ ] Historical trend tracking (SQLite) so you can spot servers that *used to* be good
- [ ] GeoIP enrichment to explain *why* a server is fast for you

## Caveats

- Many entries in the built-in list are legacy academic/lab servers that no longer exist. They'll show 100 % loss — that's expected; the `--limit` flag or editing `SERVERS` keeps scans short.
- Public stratum-1 servers frequently **rate-limit** and will look bad under 5-probe bursts. Use pool endpoints (`pool.ntp.org`, `*.pool.ntp.org`) for production, not stratum-1 servers directly.
- Measurements are point-in-time. Run the benchmark at different hours if your ISP has peak-hour congestion.

## License

MIT — see [LICENSE](LICENSE).

## Acknowledgements

Inspired by the NTP Pool project and the open list of public time servers maintained at [support.ntp.org](http://support.ntp.org/bin/view/Servers/WebHome).
