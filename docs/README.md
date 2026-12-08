# chronos-bench Web GUI

The site in this directory is plain HTML, CSS, and browser JavaScript. There is no bundler, framework, tracking code, or visitor credential. GitHub Pages serves this directory at <https://avangardistic.github.io/chronos-bench/>; the benchmark Action refreshes `api/latest.json` (and a SHA-pinned copy) on its six-hour schedule, with additional runs possible through manual or rate-limited dispatch.

## Editing the page

- `index.html` is the page shell and contains the readable `<noscript>` table fallback.
- `styles.css` contains all presentation and responsive/mobile rules.
- `app.js` contains parsing, sorting, filtering, rendering, charts, exports, and the optional Worker dispatch flow.
- `config.js` is a small public object. Keep `workerUrl: ""` for a read-only site. To enable Path B, set it to the HTTPS origin of a Worker you operate, for example `https://chronos-bench-api.example.workers.dev`. Do not put a GitHub token, Cloudflare token, or password in this file. A configured Worker holds its GitHub credential in a Cloudflare secret.
- `api/latest.json` is a valid empty placeholder until the first Action run publishes a real result. Do not replace it with invented measurements.

There are no runtime dependencies. From the repository root, check the JavaScript tests with `node --test docs/tests/*.test.js`; from this directory the same command is `node --test tests/*.test.js`. Run the Python suite with `python -m unittest discover -s tests -v` from the repository root. To check that static no-JavaScript markup renders from a snapshot, run `python tools/render_pages.py SNAPSHOT.json docs/index.html` on a temporary copy of `index.html` (the publishing workflow runs this automatically before it deploys).

### Data contract

`app.js` validates the stable fields emitted by `chronos-bench.py --json`: `hosts_tested`, `repeats`, `responding_hosts`, `results`, and `ranked_summary`. Per-probe fields and summary names remain the CLI's names. The Action adds `generated_at`, `commit`, `workflow_run_id`, `repository`, and `snapshot_sha`; additive fields are tolerated. If a required field disappears or changes type, the page reports a schema/load error and keeps the last available snapshot rather than silently guessing. The aggregates use the CLI's score and reachability rules: KoD and unsynchronized samples count as received, but do not count as successful timing samples.

The leaderboard is derived entirely from the fetched snapshot. Sorting and filters are local; filters (and the selected sort) are stored in the URL. CSV is exported as raw probes with the same column header and CRLF line endings as `chronos-bench.py --csv`, grouped in the visible row order. JSON export keeps the CLI document shape and contains only visible hosts.

## Static deployment

The benchmark workflow publishes `./docs` to the `gh-pages` branch after scheduled, manual, or `ntp-bench` dispatch runs. Keep GitHub Pages configured to **Deploy from a branch → `gh-pages` → `/(root)**. The API URLs remain:

- `https://avangardistic.github.io/chronos-bench/api/latest.json`
- `https://avangardistic.github.io/chronos-bench/api/<full-commit-sha>.json`

The workflow copies the current result into both locations, updates the static `<noscript>` table, and deploys the complete GUI. `tools/render_pages.py` only writes the checked-out build copy during the workflow; its generated table should not be committed as live measurements.

## Optional Worker (Path B)

The public site works without a Worker. By default there is no dispatch form in the DOM. To operate the optional API yourself:

1. Follow [`../README.md`'s Worker deployment instructions](../README.md#2-live-dispatch-api-via-cloudflare-worker), and set the Worker variables for the repository you control. The Worker needs a rate-limit KV namespace and a fine-grained GitHub token with Actions write access; store the token with `wrangler secret put GH_PAT` so it never enters the static site.
2. Set `workerUrl` in `config.js` to the Worker HTTPS origin and deploy the static site. Never commit a personal deployment URL unless you intend to offer that Worker to all visitors.
3. The form submits the Action's `servers`, `probes`, `timeout`, and `limit` inputs. It sends no authentication value. The Worker validates and rate-limits requests, returns `202` when queued, and exposes `/latest` for polling.
4. The page polls every five seconds for a changed `generated_at`. A `429` displays the response's `retry_after_s`; other errors or a long-running/unavailable Action leave the last snapshot in place.

A dispatch still measures from the GitHub-hosted runner. For a true caller-network measurement, run the CLI locally or use a separately operated endpoint on that network; browser JavaScript cannot send UDP/123. Worker availability, GitHub Actions quota, and Pages publication are best-effort; the static latest snapshot is always the read-only fallback.
