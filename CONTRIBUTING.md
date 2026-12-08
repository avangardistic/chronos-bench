# Contributing to chronos-bench

Thanks for helping make time-source measurements more useful and more honest. Small, reviewable changes are welcome: bug reports, documentation fixes, test cases, server-list corrections, GUI accessibility improvements, and milestone proposals.

## Before opening a pull request

1. Open an issue for a large change or a behavior change; small typo, test, or manifest fixes can go straight to a PR.
2. Keep the CLI stdlib-only. Do not add visitor credentials, analytics, tracking, or a new scheduled benchmark.
3. Run the checks below from the repository root. They do not contact NTP servers.
4. In the PR description, explain the user problem, behavior change, tests run, and any privacy, security, rate-limit, or compatibility implications. For GUI changes, include a desktop and narrow-mobile screenshot and confirm the page still works with JavaScript disabled.

## Run the tests

```bash
python -m unittest discover -s tests -v
node --test docs/tests/*.test.js
python tools/validate_servers.py
```

The Python tests mock all NTP probes. The JavaScript tests use Node's built-in test runner; viewing the GUI does not need Node or an npm install. The manifest validator uses only Python's standard library.

## Add a server/provider manifest

The directory `servers.d/` is the reviewed community catalog and intake format. It is being integrated into the CLI's default source list as roadmap milestone M6; until that integration is complete, a manifest alone does **not** make the CLI probe that hostname. To add a server to today's built-in scan, include the hostname in `RAW_SERVERS` in `chronos-bench.py` as well. This two-file step keeps the existing CLI behavior explicit while the catalog migration is developed.

1. Check that the server is a public NTP endpoint and that the operator permits the intended probe rate. Do not add private, internal, or guessed hosts. Check the provider's published NTP/NTS details and contact page; do not claim NTS support based only on a port number.
2. Copy `servers.d/example.yaml` to a lowercase provider slug, such as `servers.d/acme-time.yaml`. The comment header in that file is the v1 field guide. Replace every example value and reserved `.invalid` hostname with facts you can cite. Use `asn: null` if the ASN is unknown. `country` is the operator/provider's country, not a claim about the runner's measurement location.
3. Add one hostname per `servers` list entry. Optional `region` is descriptive metadata; it is not a geolocation guarantee. Do not put credentials, personal contact details, or visitor data in a manifest.
4. If the host should join the current built-in CLI list, add it to the appropriate comment group in `RAW_SERVERS` too. Keep the existing parser format: whitespace-separated names, `#` comments, and no duplicates. Do not change any CLI flag or the JSON result schema in the same contribution.
5. Validate and run all tests:

   ```bash
   python tools/validate_servers.py
   python -m unittest discover -s tests -v
   node --test docs/tests/*.test.js
   ```

   The validator checks the strict YAML subset (scalar mappings and a list of server mappings), required metadata, URL shape, duplicate hostnames, and filename slug. It intentionally rejects YAML anchors, aliases, inline comments, and multiline fields so contributors do not need to install a YAML package.
6. In the PR, link the operator's public documentation and explain why the host belongs in the public catalog. A measurement result from one network is not proof of global availability; do not label it "best". Maintainers may request more evidence or decline a host that rate-limits or disallows probes.

`servers.d/example.yaml` uses the reserved `.invalid` domain and is documentation only; never copy it unchanged as a real contribution.

## Propose a roadmap milestone

Open an issue or PR using the milestone template in [`ROADMAP.md`](ROADMAP.md). State the users and problem, deliverables, observable/testable acceptance criteria, effort estimate (S/M/L), ongoing cost or secret requirements, failure/degradation behavior, accessibility implications, and a non-goal. Prefer work that remains usable when GitHub Actions is unavailable and does not require a visitor to create an account.

## Commit messages and review

Use a short conventional prefix and imperative summary, for example:

- `feat: add JSON schema validation`
- `fix: keep null RTT values last when sorting`
- `docs: clarify runner-perspective measurements`
- `test: cover KoD loss accounting`
- `chore: update Pages workflow`

A scope is optional (`feat(gui): ...`). Keep commits focused, do not rewrite shared history, and do not commit generated benchmark outputs or secrets. The review SLA is **best effort, usually within a week**; security, data-integrity, and accessibility fixes are prioritized. Maintainers may ask for a change, approve, or close a contribution with an explanation.

## Security and disclosure

Do not publish tokens, passwords, private server lists, or real visitor identifiers. The optional Worker keeps its GitHub credential in Cloudflare secrets and uses only a short-lived digest for rate limiting; it must not add IPs to benchmark snapshots or analytics. Report a suspected credential or security issue privately to the repository owner rather than opening a public issue with the secret.
