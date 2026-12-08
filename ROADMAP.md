# chronos-bench roadmap

This is a living plan, not a promise of fixed calendar dates. Milestones are ordered by trust and usefulness; proposals that improve measurement integrity, transparency, and accessibility are welcome.

## Vision

**chronos-bench helps SREs choose and verify time sources for a fleet, homelabbers diagnose clock drift, and researchers compare public time infrastructure from clearly identified network vantage points.** It reports reproducible evidence—not a universal “best NTP server”—so each operator can make a local, risk-aware choice.

## Current state

- **CLI:** `chronos-bench.py` is a Python 3.9+ standard-library client that sends UDP/123 probes, validates NTP replies (including originate timestamp, KoD, and unsynchronized responses), computes four-timestamp offsets, and writes per-probe CSV or JSON plus a ranked summary. The existing flags and JSON field names are the compatibility contract.
- **Action:** `.github/workflows/ntp-benchmark.yml` runs on a six-hour schedule, manual dispatch, or the `ntp-bench` repository-dispatch event. It probes up to 50 built-in hosts by default, validates Worker inputs, and serializes runs so requests do not fan out into parallel NTP scans.
- **Snapshot API and GUI:** GitHub Pages serves the static, no-build GUI and `api/latest.json`; the Action also publishes a SHA-pinned snapshot. The snapshot records a runner timestamp and commit. Measurements are from GitHub's runner, not a visitor's network. The GUI offers client-side filtering/sorting, raw probe detail, charts, and CLI-shaped exports; the static page includes a no-JavaScript table fallback.
- **Optional dispatch:** `worker/` is a Cloudflare Worker front door that can rate-limit and queue a repository-dispatch run. The GUI ships with its Worker URL empty, so dispatch is opt-in and the site remains read-only without a Worker. A Worker credential is an operator secret, never a visitor token.
- **Limitations:** Results are one runner's perspective and currently cover only the first 50 built-ins in Action runs. There is no NTS client support, no IPv6-only test mode, no per-AS analysis, no first-class caller-perspective endpoint, and no historical trend store. The built-in list is a static string; `servers.d/` currently has a validated template but is not yet the CLI's source of truth. Snapshot fields are not yet versioned with a JSON Schema.

## Milestones

### M1 — Trustworthy, versioned snapshots

**Goal:** Make snapshot consumers able to validate compatibility and understand exactly how a run was produced.

**Deliverables**
- Add an explicit `schema_version` to Action snapshots without removing or renaming any current CLI field.
- Publish `api/latest.meta.json` with run provenance, source commit, requested inputs, and a checksum of `latest.json`.
- Add a JSON Schema for the snapshot and metadata, a human-readable `CHANGELOG.md`, and documented versioning/deprecation rules.
- Keep the existing pinned snapshot URL convention.

**Acceptance criteria**
- `python -m unittest discover -s tests -v` asserts the legacy CLI top-level, per-result, and ranked-summary keys remain present and unchanged.
- CI validates the committed fixture and an Action-shaped snapshot against the schema; a deliberate missing required field fails CI.
- A published `latest.meta.json` checksum matches `api/latest.json`, and a pinned snapshot validates against the same schema version.

**Effort:** M. **Maintainer:** Review required for schema policy and Pages publication; no visitor secret required.

### M2 — Caller-perspective measurements

**Goal:** Let an operator measure from a network they control without implying a browser can send NTP packets.

**Deliverables**
- Add an optional, self-hostable `server/` FastAPI service with a Dockerfile and local deployment/operations documentation; keep it separate from the stdlib-only CLI.
- Add a GUI flow for an operator-supplied endpoint. The endpoint must run on, or be reachable from, the network whose vantage point is being measured.
- Document the API contract, CORS allow-list, input limits, timeouts, and safe deployment. Cloud deployment providers are optional and may have charges; local/self-hosted operation remains supported.

**Acceptance criteria**
- Unit and API tests use a local fake NTP responder and prove results are measured by the endpoint, not by browser JavaScript.
- A clean browser with no endpoint configured makes no extra-origin requests; entering an invalid endpoint yields an accessible error and leaves the static runner snapshot available.
- Container build and documented local run pass in CI without a production secret; CORS rejects an unlisted origin and request limits are tested.

**Effort:** L. **Maintainer:** Review required for security, deployment guidance, and any hosted deployment; contributors can build the local service and tests.

### M3 — Experimental NTS (RFC 8915)

**Goal:** Add an opt-in authenticated time-source check while preserving the existing plain NTP path.

**Deliverables**
- Implement Network Time Security negotiation and NTP-over-TLS in the Python client behind `--nts`.
- Mark the option **experimental** in CLI help and output until interoperability and certificate handling are mature.
- Add documentation for trust roots, certificate-name validation, failure modes, and the distinction between NTS authentication and clock accuracy.

**Acceptance criteria**
- Mocked/local TLS integration tests cover successful NTS-KE, certificate validation, bad names, expired/untrusted certificates, timeout, and unsupported servers; no test relies on a public NTS server.
- Without `--nts`, current UDP behavior, flags, and JSON fields remain unchanged; with it, an NTS failure is represented by a documented error kind and never silently falls back to unauthenticated timing.
- CI runs the tests without network access and the CLI help labels the feature experimental.

**Effort:** L. **Maintainer:** Review required for protocol/security behavior; NTS implementation and test contributions are welcome.

### M4 — Historical trends

**Goal:** Show whether public endpoints are stable over time, not just in one run.

**Deliverables**
- Persist each published run in a compact, bounded JSONL or SQLite-derived export on `gh-pages`; retain at least 30 days and keep individual pinned snapshots addressable.
- Add a `/trends/` GUI view for per-host RTT and offset history, with explicit missing-run gaps and runner provenance.
- Keep retention and repository growth limits documented; do not store visitor browsing data.

**Acceptance criteria**
- A deterministic test feeds synthetic runs with gaps and verifies the 30-day window, chronological order, and no invented values.
- An Action test proves at most one history record is added per completed run, reruns are idempotent by workflow run ID, and pruning retains the configured window.
- The trends page works with keyboard navigation and reduced motion, and reports the data age and GitHub-runner vantage point.

**Effort:** M. **Maintainer:** Review required for Pages storage/retention; implementation and chart tests are contributor-friendly.

### M5 — Regional pools

**Goal:** Make regional pool selection understandable and testable without pretending a region is a latency guarantee.

**Deliverables**
- Add first-class Africa, Oceania, and South America pool zones plus supported per-country zones to CLI input and server metadata.
- Add a “test my region” GUI control that chooses a pool name but still clearly states the measurement vantage point.
- Document pool DNS rotation, provider policies, and the difference between a pool zone and the visitor's physical location.

**Acceptance criteria**
- Unit tests cover each documented region/country mapping and reject unsupported or malformed zones without network calls.
- The CLI accepts regional selection without changing existing flags or JSON fields; a fixture confirms the GUI renders the selected inputs and results.
- GUI copy never describes a runner-selected pool as a measurement from the visitor's location, and a configured list with no region selection remains unchanged.

**Effort:** M. **Maintainer:** Review required for any change to built-in defaults; adding zone fixtures and docs is contributor-friendly.

### M6 — Community server catalog

**Goal:** Turn a static hardcoded list into a reviewed, attributable dataset that providers and users can maintain.

**Deliverables**
- Complete the `servers.d/<provider>.yaml` catalog begun with the schema example and dependency-free validator.
- Extend validation on every pull request for required metadata, duplicate hosts, hostname syntax, country/ASN formats, NTS claims, and contact URLs.
- Integrate catalog hosts into the CLI and GUI while preserving the built-in list/flags during a documented migration period; do not add a YAML runtime dependency to `chronos-bench.py`.
- Add provenance and contribution instructions for removing, correcting, or deprecating a server entry.

**Acceptance criteria**
- A valid provider manifest passes CI; missing operator, invalid country/ASN, duplicate hostname, and malformed YAML fixtures each fail with a filename and actionable line/error message.
- A test proves manifest-derived hosts are deterministic, deduplicated, and compatible with existing `--servers`, `--servers-file`, and `--limit` behavior.
- A first-time contributor can add a provider by following [`CONTRIBUTING.md`](CONTRIBUTING.md), run the validator/tests offline, and submit a reviewable PR; no manifest is probed in CI.

**Effort:** L. **Maintainer:** Review required for inclusion, NTS claims, and list migration; manifest additions are contributor-friendly.

## Non-goals

- **We will not become a monitoring service.** Runs are bounded snapshots, not uptime guarantees, alerting, or an SLA.
- **We will not store per-visitor IP addresses or build visitor profiles.** The optional Worker may transiently read the request source for abuse control and stores only a short-lived digest as a rate-limit key; it must never put visitor identity into benchmark results or analytics.
- **We will not publish a “best server” recommendation.** The point is that the answer is local to an operator's network, clock, and threat model.
- We will not probe private hosts, bypass provider rate limits, sell a server ranking, or require a paid service or visitor account to read the static snapshot.

## How to contribute

Start with [`CONTRIBUTING.md`](CONTRIBUTING.md): it explains tests, the `servers.d/` contribution path, manifest validation, how to propose a milestone, commit messages, and the best-effort review SLA (usually within a week). Roadmap issues and PRs should include testable acceptance criteria, operational cost/secrets, failure behavior, accessibility impact, and a non-goal.

## Governance

The current repository maintainer group merges changes after review and passing tests; initially, that means the repository owner, who may invite additional maintainers based on sustained, constructive review and operational/security care. Maintainers should disclose conflicts, explain rejections, and keep releases and workflow changes reviewable. Snapshot schemas are versioned: additive fields are allowed within a major version, while a breaking rename/removal requires a major version bump and a 90-day deprecation window with the old field documented and emitted during that period; consumers get a migration note before the old version is removed.
