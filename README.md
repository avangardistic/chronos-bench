# chronos-bench

> Benchmark and rank public NTP servers by latency, jitter, packet loss, and clock offset — then pick the best one for *your* network.

[![NTP Benchmark](https://github.com/avangardistic/chronos-bench/actions/workflows/ntp-benchmark.yml/badge.svg)](https://github.com/avangardistic/chronos-bench/actions/workflows/ntp-benchmark.yml)
[![Python 3.9+](https://img.shields.io/badge/python-3.9%2B-blue.svg)](https://www.python.org/downloads/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Most "best NTP server" lists are written from someone else's perspective. Network distance, ISP peering, and firewall rules make the *real* answer different for every machine. **chronos-bench** measures it empirically: it probes every server you care about N times, computes robust statistics, and prints a ranked leaderboard.

```
 #  server                           score   RTT        jitter    offset       loss
 1  time.cloudflare.com              4.78    4.21 ms    0.31 ms   -0.84 ms      0%
 2  time.google.com                  6.47    6.03 ms    0.44 ms   +0.11 ms      0%
 3  ntp.time.nl                      12.94   11.87 ms   0.92 ms   -1.02 ms      0%
 4  pool.ntp.org                     16.61   14.20 ms   1.10 ms   +2.31 ms      0%
 5  time.windows.com                 58.43   18.44 ms   1.02 ms   -3.40 ms     20%
```

## Features

- **3 probes per server by default** (configurable) — robust against a single dropped packet.
- **Real metrics**: median RTT, RTT jitter, clock offset, offset jitter, stratum, packet loss.
- **Composite ranking** so a fast-but-unstable server doesn't beat a slightly slower but rock-steady one.
- **Correct NTP client**: four-timestamp offset algorithm, originate-timestamp echo check (anti-spoofing), KoD / stratum-16 / mode / version validation.
- **IPv4 + IPv6** via `getaddrinfo`, with per-address fallback.
- **Hundreds of servers preloaded** — Google, Cloudflare, Apple, NIST, NTP Pool, regional pools, university and national-lab servers.
- **CSV + JSON export** for spreadsheets and CI.
- **Zero dependencies** — Python standard library only.
- **Public HTTP API** via GitHub Actions + a tiny Cloudflare Worker (see [API](#api)).

## Requirements

- Python **3.9+**
- Outbound **UDP/123**. If you're behind a restrictive firewall, servers will time out — that's the tool telling you the truth.

## Installation

```bash
git clone https://github.com/avangardistic/chronos-bench.git
cd chronos-bench
# No pip install needed — stdlib only.
```

## Quick start

```bash
# Default: 3 probes each, full built-in list (takes a few minutes)
python chronos-bench.py

# Faster first pass
python chronos-bench.py --limit 20 --timeout 1.0

# Your own shortlist, 10 probes each, save results
python chronos-bench.py \
    --servers time.cloudflare.com,time.google.com,pool.ntp.org \
    --repeats 10 \
    --json results.json \
    --csv results.csv
```

## CLI reference

| Flag | Default | Description |
|---|---|---|
| `--servers HOST[,HOST...]` | built-in list | Comma-separated override. |
| `--servers-file PATH` | — | Read hosts from a file (whitespace/comma separated; `#` comments). |
| `--repeats N` | `3` | Probes per server. Use ≥10 for high-confidence rankings. |
| `--timeout SECONDS` | `2.0` | Per-address UDP timeout. |
| `--limit N` | `0` (all) | Only test the first N built-in servers. |
| `--workers N` | `20` | Maximum concurrent requests. |
| `--csv PATH` | — | Write per-probe results as CSV. |
| `--json PATH` | — | Write per-probe results + ranked summary as JSON. |
| `--quiet` | off | Suppress per-probe progress output. |

## How the ranking works

For each server we collect `N` samples and compute:

| Metric | Definition |
|---|---|
| **loss%** | `100 × (attempts − received) / attempts` |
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

A single dropped packet costs **+10 × (100 / N)** points. For the default `N=3`, one loss = **+333** — enough to push a flaky server behind any server that replies every time. Weights live in `score_results()` and are trivial to tune.

**KoD and unsynchronized replies** (stratum 16) count as "received" for reachability — a rate-limited but healthy server isn't punished as if it were dead — but they are not timing samples and cannot appear in the rankings.

> **Why median, not mean?** One 300 ms outlier shouldn't disqualify an otherwise excellent server. Median is robust; jitter is reported separately so you can see the volatility.

## Interpreting results

- **Stratum 1** = directly attached to a reference clock (GPS/atomic). Great accuracy, but usually far away and rate-limited.
- **Stratum 2–3** = synced to stratum 1. Usually the sweet spot of accuracy vs. proximity.
- **Stratum 4+** = fine for wall-clock, not ideal for precision apps.
- **High offset but low jitter** = server has a consistent bias vs. your clock. That's your clock drifting, not theirs.
- **Low RTT, high offset jitter** = server is overloaded or rate-limiting you. Skip it.

## Recommended workflow

1. **Fast scan** — find survivors: `--timeout 1.0 --repeats 2 --limit 100`
2. **Deep rank** the top ~15 survivors: `--repeats 10 --json top15.json`
3. **Configure** your top 3 in `chrony.conf` / `ntp.conf` / `systemd-timesyncd` — redundancy beats a single "best" server.

Example `chrony.conf` for the top 3:

```conf
pool time.cloudflare.com iburst
pool time.google.com     iburst
pool ntp.time.nl         iburst
makestep 1.0 3
```

## API

Two ways to use chronos-bench programmatically, both free on GitHub's free tier.

### 1. Static snapshot on GitHub Pages

The included workflow runs every 6 hours and publishes the latest leaderboard to:

```
https://avangardistic.github.io/chronos-bench/api/latest.json
```

(Enable GitHub Pages → *Source: Deploy from a branch*, branch `gh-pages`, folder `/ (root)`.)

The schema is the same as `--json` output plus metadata (`generated_at`, `commit`, `workflow_run_id`).

### 2. Live dispatch API via Cloudflare Worker

Trigger the benchmark from anywhere over HTTP, rate-limited per IP, without handing out tokens.

```bash
# Health
curl https://chronos-bench-api.<your-subdomain>.workers.dev/health

# Queue a benchmark
curl -X POST https://chronos-bench-api.<your-subdomain>.workers.dev/dispatch \
  -H 'content-type: application/json' \
  -d '{"servers":"time.cloudflare.com,time.google.com,pool.ntp.org","probes":5,"timeout":1.5}'

# → {"queued":true,"poll":"/latest","note":"..."}   (HTTP 202)

# Poll for the result (cached at the edge, refreshed by the 6-hour cron)
curl https://chronos-bench-api.<your-subdomain>.workers.dev/latest | jq '.ranked_summary[:3]'
```

**Deploy the Worker** (one-time, ~5 minutes):

```bash
cd worker
npm install -g wrangler
wrangler login
wrangler kv:namespace create RATE     # paste the returned id into wrangler.toml
wrangler secret put GH_PAT            # fine-grained PAT, Actions=write only, scoped to this repo
wrangler deploy
```

Create the PAT at <https://github.com/settings/tokens?type=beta>:
- Repository access: **only** `avangardistic/chronos-bench`
- Permissions: **Actions: Read and write** (that's it)

> ⚠️ `/latest` is a **best-effort snapshot**. Dispatch → result is asynchronous by design. If you need strict correlation, use the `workflow_run_id` embedded in the JSON.

## Project layout

```
chronos-bench/
├── .github/workflows/ntp-benchmark.yml   # CI + Pages + repository_dispatch
├── chronos-bench.py                      # the whole tool, single file, no deps
├── worker/                               # optional HTTP API (Cloudflare Worker)
├── tests/test_chronos_bench.py           # unit tests, no network
├── README.md
└── LICENSE
```

## Running the tests

```bash
python -m unittest discover -s tests -v
```

## Roadmap

- [ ] Concurrent probing with `asyncio` (sub-second scan of the full list)
- [ ] PTP / `systemd-timesyncd` backend support
- [ ] Historical trend tracking (SQLite) so you can spot servers that *used to* be good
- [ ] GeoIP enrichment to explain *why* a server is fast for you

## Caveats

- Many entries in the built-in list are legacy academic/lab servers that no longer exist. They'll show 100 % loss — that's expected; `--limit` or editing `SERVERS` keeps scans short.
- Public stratum-1 servers frequently **rate-limit** and will look bad under bursty probes. Use pool endpoints (`pool.ntp.org`, `*.pool.ntp.org`) for production, not stratum-1 servers directly.
- Measurements are point-in-time. Run the benchmark at different hours if your ISP has peak-hour congestion.
- This tool tests **reachability and timing**, not whether a host is a *trusted* time source. For production, use authenticated NTP (NTS) where available.

## License

MIT — see [LICENSE](LICENSE).

## Acknowledgements

Inspired by the NTP Pool project and the open list of public time servers maintained at [support.ntp.org](http://support.ntp.org/bin/view/Servers/WebHome).
