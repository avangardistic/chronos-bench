#!/usr/bin/env python3
"""Refresh the static no-JavaScript table before publishing the Pages snapshot."""
from __future__ import annotations

import html
import json
import math
import re
import statistics
import sys
from pathlib import Path
from typing import Any, Optional


COLUMNS = (
    ("Rank", "rank"),
    ("Server", "server"),
    ("Stratum", "stratum"),
    ("Median RTT (ms)", "median_rtt_ms"),
    ("RTT jitter (ms)", "rtt_jitter_ms"),
    ("Median offset (ms)", "median_offset_ms"),
    ("Offset jitter (ms)", "offset_jitter_ms"),
    ("Loss (%)", "loss_pct"),
    ("Score", "score_ms"),
    ("Samples", "samples"),
)


def _format_number(value: Any, digits: int = 2) -> str:
    if not isinstance(value, (int, float)) or not math.isfinite(value):
        return "—"
    return f"{value:.{digits}f}"


def _format_percent(value: Any) -> str:
    if not isinstance(value, (int, float)) or not math.isfinite(value):
        return "—"
    rounded = float(round(value, 1))
    return f"{int(rounded)}%" if rounded.is_integer() else f"{rounded:.1f}%"


def _table_rows(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    results_by_host: dict[str, list[dict[str, Any]]] = {}
    for result in snapshot.get("results", []):
        results_by_host.setdefault(result["server"], []).append(result)

    rendered: list[dict[str, Any]] = []
    for rank, summary in enumerate(snapshot.get("ranked_summary", []), start=1):
        samples = results_by_host.get(summary["server"], [])
        successful = [result for result in samples if result.get("ok")]
        offsets = [result["offset_ms"] for result in successful if isinstance(result.get("offset_ms"), (int, float))]
        offset_jitter = statistics.pstdev(offsets) if offsets else None
        attempts = int(summary.get("attempts", snapshot.get("repeats", 0)))
        received = sum(
            bool(result.get("ok")) or result.get("error_kind") in {"kiss_o_death", "unsynchronized"}
            for result in samples
        )
        failed = max(0, attempts - received)
        loss_pct = (100.0 * failed / attempts) if attempts else None
        latest_success = max(successful, key=lambda result: result.get("sample", 0), default=None)
        latest_stratum = max(samples, key=lambda result: result.get("sample", 0), default=None)
        stratum = (latest_success or latest_stratum or {}).get("stratum")
        if stratum is None:
            stratum_text = "—"
        elif stratum == 0:
            stratum_text = "0 (KoD)"
        elif stratum >= 16:
            stratum_text = f"{stratum} (unsynchronized)"
        else:
            stratum_text = stratum
        rendered.append({
            "rank": rank,
            "server": summary["server"],
            "stratum": stratum_text,
            "median_rtt_ms": summary.get("median_rtt_ms"),
            "rtt_jitter_ms": summary.get("rtt_jitter_ms"),
            "median_offset_ms": summary.get("median_offset_ms"),
            "offset_jitter_ms": offset_jitter,
            "loss_pct": loss_pct,
            "score_ms": summary.get("score_ms"),
            "samples": f"{summary.get('successes', 0)} / {attempts}",
        })
    return rendered


def _display(value: Any, key: str) -> str:
    if key in {"server", "stratum", "samples"}:
        return str(value) if value is not None else "—"
    if key == "rank":
        return str(value)
    if key == "loss_pct":
        return _format_percent(value)
    return _format_number(value)


def _render_table(snapshot: dict[str, Any]) -> str:
    header = "".join(f"<th scope=\"col\">{html.escape(label)}</th>" for label, _key in COLUMNS)
    rows = _table_rows(snapshot)
    if not rows:
        body = '<tr><td colspan="10" class="empty-cell">No ranked hosts are present in this snapshot. The raw JSON contains any failed probes.</td></tr>'
    else:
        body_rows = []
        for row in rows:
            cells = []
            for label, key in COLUMNS:
                cells.append(
                    f'<td data-label="{html.escape(label, quote=True)}">'
                    f'{html.escape(_display(row[key], key))}</td>'
                )
            body_rows.append("<tr>" + "".join(cells) + "</tr>")
        body = "".join(body_rows)
    return (
        '<table class="leaderboard-table noscript-table">'
        '<caption>Latest ranked NTP servers. Detailed per-probe data is available in the linked JSON snapshot.</caption>'
        f"<thead><tr>{header}</tr></thead><tbody>{body}</tbody></table>"
    )


def _snapshot_meta(snapshot: dict[str, Any]) -> str:
    generated = snapshot.get("generated_at")
    if not isinstance(generated, str) or not generated:
        return 'No published benchmark snapshot is available yet. The raw snapshot is available at <a href="api/latest.json">api/latest.json</a>.'
    commit = snapshot.get("commit") or "unknown"
    return (
        f"Snapshot from {html.escape(generated)} (UTC), runner commit {html.escape(str(commit))}. "
        '<a href="api/latest.json">Open the raw snapshot JSON</a>.'
    )


def render(snapshot_path: Path, html_path: Path) -> None:
    snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
    if not isinstance(snapshot, dict):
        raise ValueError("snapshot JSON must be an object")
    page = html_path.read_text(encoding="utf-8")
    page, count = re.subn(
        r'(<p id="noscript-snapshot-meta">).*?(</p>)',
        lambda match: match.group(1) + _snapshot_meta(snapshot) + match.group(2),
        page,
        count=1,
        flags=re.DOTALL,
    )
    if count != 1:
        raise ValueError("could not find the no-JavaScript snapshot metadata marker")
    page, count = re.subn(
        r"<!-- NOSCRIPT_TABLE_START -->.*?<!-- NOSCRIPT_TABLE_END -->",
        "<!-- NOSCRIPT_TABLE_START -->\n" + _render_table(snapshot) + "\n<!-- NOSCRIPT_TABLE_END -->",
        page,
        count=1,
        flags=re.DOTALL,
    )
    if count != 1:
        raise ValueError("could not find the no-JavaScript table markers")
    html_path.write_text(page, encoding="utf-8")


def main(argv: Optional[list[str]] = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if len(args) != 2:
        print("usage: render_pages.py SNAPSHOT_JSON INDEX_HTML", file=sys.stderr)
        return 2
    render(Path(args[0]), Path(args[1]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
