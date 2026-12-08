export const CSV_HEADER = Object.freeze([
  "server",
  "sample",
  "ok",
  "rtt_ms",
  "offset_ms",
  "stratum",
  "error_kind",
  "detail",
]);

export const STRATUM_FILTERS = Object.freeze(["1", "2", "3", "4+"]);
export const SORT_KEYS = Object.freeze([
  "rank",
  "server",
  "signals",
  "stratum",
  "medianRttMs",
  "rttJitterMs",
  "medianOffsetMs",
  "offsetJitterMs",
  "lossPct",
  "scoreMs",
  "samples",
]);

export const DEFAULT_FILTERS = Object.freeze({
  hostname: "",
  strata: STRATUM_FILTERS,
  lossOnly: false,
  maxRttMs: null,
  sort: "scoreMs",
  direction: "asc",
});

const RECEIVED_WITHOUT_TIMING = new Set(["kiss_o_death", "unsynchronized"]);
const SVG_NS = "http://www.w3.org/2000/svg";
const POLL_INTERVAL_MS = 5000;
const POLL_LIMIT_MS = 15 * 60 * 1000;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNullableNumber(value) {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

/**
 * Validate the stable CLI snapshot fields while allowing additive fields.
 * This deliberately accepts the CLI JSON plus the metadata added by Actions.
 */
export function parseSnapshot(input) {
  const snapshot = typeof input === "string" ? JSON.parse(input) : input;
  if (!isRecord(snapshot)) throw new TypeError("Snapshot must be a JSON object.");
  if (!Number.isInteger(snapshot.hosts_tested) || snapshot.hosts_tested < 0) {
    throw new TypeError("Snapshot is missing a valid hosts_tested value.");
  }
  if (!Number.isInteger(snapshot.repeats) || snapshot.repeats < 1) {
    throw new TypeError("Snapshot is missing a valid repeats value.");
  }
  if (!Number.isInteger(snapshot.responding_hosts) || snapshot.responding_hosts < 0) {
    throw new TypeError("Snapshot is missing a valid responding_hosts value.");
  }
  if (!Array.isArray(snapshot.results) || !Array.isArray(snapshot.ranked_summary)) {
    throw new TypeError("Snapshot must include results and ranked_summary arrays.");
  }

  for (const [index, result] of snapshot.results.entries()) {
    if (!isRecord(result) || typeof result.server !== "string" || result.server.length === 0) {
      throw new TypeError(`Probe result ${index + 1} is missing a server hostname.`);
    }
    if (!Number.isInteger(result.sample) || result.sample < 1) {
      throw new TypeError(`Probe result ${index + 1} has an invalid sample number.`);
    }
    if (typeof result.ok !== "boolean" || !isNullableNumber(result.rtt_ms) ||
        !isNullableNumber(result.offset_ms) ||
        !(result.stratum === null || (Number.isInteger(result.stratum) && result.stratum >= 0)) ||
        !(result.error_kind === null || typeof result.error_kind === "string") ||
        typeof result.detail !== "string") {
      throw new TypeError(`Probe result ${index + 1} does not match the CLI result schema.`);
    }
    const isSuccessfulProbe = result.error_kind === null && result.rtt_ms !== null;
    if (result.ok !== isSuccessfulProbe || (result.ok && result.offset_ms === null)) {
      throw new TypeError(`Probe result ${index + 1} has inconsistent success fields.`);
    }
  }

  const rankedServers = new Set();
  for (const [index, summary] of snapshot.ranked_summary.entries()) {
    if (!isRecord(summary) || typeof summary.server !== "string" || summary.server.length === 0 ||
        !isNullableNumber(summary.score_ms) || !isNullableNumber(summary.median_rtt_ms) ||
        !isNullableNumber(summary.rtt_jitter_ms) || !isNullableNumber(summary.median_offset_ms) ||
        !Number.isInteger(summary.successes) || summary.successes < 1 ||
        !Number.isInteger(summary.attempts) || summary.attempts < summary.successes) {
      throw new TypeError(`Ranked summary item ${index + 1} does not match the CLI schema.`);
    }
    if (rankedServers.has(summary.server)) {
      throw new TypeError(`Ranked summary contains duplicate server ${summary.server}.`);
    }
    rankedServers.add(summary.server);
  }

  if (snapshot.generated_at !== undefined && snapshot.generated_at !== null &&
      typeof snapshot.generated_at !== "string") {
    throw new TypeError("Snapshot generated_at must be a string or null.");
  }
  if (snapshot.commit !== undefined && snapshot.commit !== null && typeof snapshot.commit !== "string") {
    throw new TypeError("Snapshot commit must be a string or null.");
  }
  return snapshot;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function populationStddev(values) {
  if (!values.length) return null;
  if (values.length === 1) return 0;
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  const squaredDistance = values.reduce((total, value) => total + ((value - mean) ** 2), 0);
  return Math.sqrt(squaredDistance / values.length);
}

function finiteValue(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function summaryValue(summary, key, fallback) {
  const value = summary?.[key];
  return finiteValue(value) ?? fallback;
}

function stratumBucket(value) {
  if (!Number.isInteger(value) || value < 1) return null;
  return value >= 4 ? "4+" : String(value);
}

function getSignalLabels(row) {
  const kinds = new Set(row.rawSamples.map((result) => result.error_kind).filter(Boolean));
  const signals = [];
  if (row.lossPct !== null && row.lossPct > 0) {
    signals.push({ key: "loss", icon: "⚠", text: `Loss ${formatPercent(row.lossPct)}` });
  }
  if (kinds.has("kiss_o_death")) signals.push({ key: "kod", icon: "⛔", text: "KoD" });
  if (kinds.has("unsynchronized")) signals.push({ key: "unsync", icon: "ⓘ", text: "Unsync" });
  if (!row.successes && !signals.length) {
    signals.push({ key: "no-samples", icon: "—", text: "No timing sample" });
  } else if (row.successes && !signals.length) {
    signals.push({ key: "ok", icon: "✓", text: "Replies" });
  }
  return signals;
}

function formatPercent(value) {
  if (!Number.isFinite(value)) return "—";
  const rounded = Number(value.toFixed(1));
  return `${rounded}%`;
}

/** Convert the raw CLI result list plus ranked_summary into display rows. */
export function buildRows(snapshotInput) {
  const snapshot = parseSnapshot(snapshotInput);
  const grouped = new Map();
  for (const result of snapshot.results) {
    if (!grouped.has(result.server)) grouped.set(result.server, []);
    grouped.get(result.server).push(result);
  }

  const summaries = new Map();
  snapshot.ranked_summary.forEach((summary, index) => {
    summaries.set(summary.server, { ...summary, rank: index + 1 });
  });

  const rows = [];
  for (const [server, rawSamples] of grouped) {
    const samples = [...rawSamples].sort((a, b) => a.sample - b.sample);
    const good = samples.filter((result) => result.ok);
    const rtts = good.map((result) => result.rtt_ms).filter((value) => finiteValue(value) !== null);
    const offsets = good.map((result) => result.offset_ms).filter((value) => finiteValue(value) !== null);
    const summary = summaries.get(server) ?? null;
    const attempts = summary?.attempts ?? snapshot.repeats;
    const received = samples.filter((result) =>
      result.ok || RECEIVED_WITHOUT_TIMING.has(result.error_kind),
    ).length;
    const failed = Math.max(0, attempts - received);
    const lossPct = attempts > 0 ? (100 * failed) / attempts : null;
    const medianRttMs = summaryValue(summary, "median_rtt_ms", median(rtts));
    const rttJitterMs = summaryValue(summary, "rtt_jitter_ms", populationStddev(rtts));
    const medianOffsetMs = summaryValue(summary, "median_offset_ms", median(offsets));
    const offsetJitterMs = populationStddev(offsets);
    const scoreFallback = medianRttMs === null ? null :
      medianRttMs + (0.5 * (rttJitterMs ?? 0)) + (0.5 * (offsetJitterMs ?? 0)) + (10 * (lossPct ?? 0));
    const scoreMs = summaryValue(summary, "score_ms", scoreFallback);
    const latestGood = [...good].sort((a, b) => b.sample - a.sample)
      .find((result) => result.stratum !== null);
    const latestAny = [...samples].sort((a, b) => b.sample - a.sample)
      .find((result) => result.stratum !== null);
    const stratum = latestGood?.stratum ?? latestAny?.stratum ?? null;
    const row = {
      rank: summary?.rank ?? null,
      server,
      stratum,
      medianRttMs,
      rttJitterMs,
      medianOffsetMs,
      offsetJitterMs,
      lossPct,
      scoreMs,
      successes: good.length,
      attempts,
      samples: attempts,
      rawSamples: samples,
      summary,
    };
    row.signals = getSignalLabels(row).map((item) => item.text).join(" ");
    rows.push(row);
  }
  return rows;
}

function compareTieBreakers(left, right) {
  if (left.rank !== null && right.rank !== null && left.rank !== right.rank) {
    return left.rank - right.rank;
  }
  return String(left.server ?? "").localeCompare(String(right.server ?? ""), "en", { numeric: true });
}

/** Sorts numbers numerically; nulls always stay at the bottom in either direction. */
export function sortRows(rows, key, direction = "asc") {
  const sign = direction === "desc" ? -1 : 1;
  return [...rows].sort((left, right) => {
    const a = left[key];
    const b = right[key];
    const aMissing = a === null || a === undefined || (typeof a === "number" && !Number.isFinite(a));
    const bMissing = b === null || b === undefined || (typeof b === "number" && !Number.isFinite(b));
    if (aMissing && bMissing) return compareTieBreakers(left, right);
    if (aMissing) return 1;
    if (bMissing) return -1;

    let comparison;
    if (typeof a === "number" && typeof b === "number") {
      comparison = a < b ? -1 : (a > b ? 1 : 0);
    } else {
      comparison = String(a).localeCompare(String(b), "en", { numeric: true, sensitivity: "base" });
    }
    return (comparison * sign) || compareTieBreakers(left, right);
  });
}

/** Serialize filters (and the selected client-side sort) into a shareable query. */
export function serializeFilterState(filters) {
  const params = new URLSearchParams();
  const hostname = String(filters.hostname ?? "").trim();
  const strata = STRATUM_FILTERS.filter((value) => (filters.strata ?? STRATUM_FILTERS).includes(value));
  if (hostname) params.set("q", hostname);
  if (strata.length !== STRATUM_FILTERS.length) params.set("s", strata.join(","));
  if (filters.lossOnly) params.set("loss", "0");
  if (finiteValue(filters.maxRttMs) !== null && filters.maxRttMs >= 0) {
    params.set("rtt", String(filters.maxRttMs));
  }
  if (filters.sort && filters.sort !== DEFAULT_FILTERS.sort && SORT_KEYS.includes(filters.sort)) {
    params.set("sort", filters.sort);
  }
  if (filters.direction === "desc") params.set("dir", "desc");
  return params.toString();
}

/** Parse filter state from URLSearchParams or a query string. */
export function parseFilterState(search = "") {
  const params = search instanceof URLSearchParams
    ? new URLSearchParams(search.toString())
    : new URLSearchParams(String(search).replace(/^\?/, ""));
  const strata = params.has("s")
    ? [...new Set((params.get("s") ?? "").split(",").filter((value) => STRATUM_FILTERS.includes(value)))]
    : [...STRATUM_FILTERS];
  const rawRtt = params.get("rtt");
  const parsedRtt = rawRtt === null ? null : Number(rawRtt);
  const sort = SORT_KEYS.includes(params.get("sort")) ? params.get("sort") : DEFAULT_FILTERS.sort;
  return {
    hostname: params.get("q") ?? "",
    strata,
    lossOnly: params.get("loss") === "0",
    maxRttMs: parsedRtt !== null && Number.isFinite(parsedRtt) && parsedRtt >= 0 ? parsedRtt : null,
    sort,
    direction: params.get("dir") === "desc" ? "desc" : "asc",
  };
}

export function filterRows(rows, filters) {
  const hostname = String(filters.hostname ?? "").trim().toLocaleLowerCase();
  const strata = new Set(filters.strata ?? STRATUM_FILTERS);
  return rows.filter((row) => {
    if (hostname && !row.server.toLocaleLowerCase().includes(hostname)) return false;
    const bucket = stratumBucket(row.stratum);
    if (row.successes > 0 && bucket !== null && !strata.has(bucket)) return false;
    if (filters.lossOnly && row.lossPct !== 0) return false;
    if (finiteValue(filters.maxRttMs) !== null && row.medianRttMs !== null &&
        row.medianRttMs > filters.maxRttMs) return false;
    return true;
  });
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  let text = value === true ? "True" : (value === false ? "False" : String(value));
  if (/[",\r\n]/.test(text)) text = `"${text.replaceAll('"', '""')}"`;
  return text;
}

function csvFloat(value) {
  if (value === null || value === undefined) return "";
  if (typeof value !== "number" || !Number.isFinite(value)) return String(value);
  if (Object.is(value, -0)) return "-0.0";
  const text = String(value);
  return Number.isInteger(value) && !/[eE]/.test(text) ? `${text}.0` : text;
}

/** Export raw probe records, in the current aggregate-row order, with CLI columns. */
export function buildCsv(rows) {
  const output = [CSV_HEADER.join(",")];
  for (const row of rows) {
    const samples = [...(row.rawSamples ?? [])].sort((a, b) => a.sample - b.sample);
    for (const result of samples) {
      const values = [
        result.server ?? row.server,
        result.sample,
        result.ok,
        result.rtt_ms,
        result.offset_ms,
        result.stratum,
        result.error_kind ?? "",
        result.detail ?? "",
      ];
      output.push(values.map((value, index) =>
        csvCell(index === 3 || index === 4 ? csvFloat(value) : value),
      ).join(","));
    }
  }
  return `${output.join("\r\n")}\r\n`;
}

/** Return a CLI-shaped JSON document containing just the currently visible rows. */
export function buildFilteredSnapshot(snapshotInput, visibleRows) {
  const snapshot = parseSnapshot(snapshotInput);
  const rows = [...visibleRows];
  const results = rows.flatMap((row) => [...row.rawSamples]
    .sort((a, b) => a.sample - b.sample)
    .map((result) => ({
      server: result.server,
      sample: result.sample,
      ok: result.ok,
      rtt_ms: result.rtt_ms,
      offset_ms: result.offset_ms,
      stratum: result.stratum,
      error_kind: result.error_kind,
      detail: result.detail,
    })));
  const rankedSummary = rows.filter((row) => row.summary).map((row) => ({
    server: row.summary.server,
    score_ms: row.summary.score_ms,
    median_rtt_ms: row.summary.median_rtt_ms,
    rtt_jitter_ms: row.summary.rtt_jitter_ms,
    median_offset_ms: row.summary.median_offset_ms,
    successes: row.summary.successes,
    attempts: row.summary.attempts,
  }));
  return {
    ...snapshot,
    hosts_tested: rows.length,
    responding_hosts: rows.filter((row) => row.successes > 0).length,
    results,
    ranked_summary: rankedSummary,
  };
}

function formatMetric(value, digits = 2) {
  return finiteValue(value) === null ? "—" : Number(value).toFixed(digits);
}

function sortLabel(key) {
  const labels = {
    rank: "rank",
    server: "server",
    signals: "signals",
    stratum: "stratum",
    medianRttMs: "median RTT",
    rttJitterMs: "RTT jitter",
    medianOffsetMs: "median offset",
    offsetJitterMs: "offset jitter",
    lossPct: "loss",
    scoreMs: "score",
    samples: "sample count",
  };
  return labels[key] ?? key;
}

function makeSvgElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function appendSvgText(svg, text, attributes = {}) {
  const element = makeSvgElement("text", attributes);
  element.textContent = text;
  svg.append(element);
  return element;
}

function setSvgHeading(svg, titleText, descriptionText, height, viewBoxWidth = 760) {
  svg.replaceChildren();
  svg.setAttribute("viewBox", `0 0 ${viewBoxWidth} ${height}`);
  svg.setAttribute("height", String(height));
  const title = makeSvgElement("title", { id: `${svg.id}-title` });
  title.textContent = titleText;
  const description = makeSvgElement("desc", { id: `${svg.id}-description` });
  description.textContent = descriptionText;
  svg.append(title, description);
  svg.setAttribute("aria-labelledby", `${title.id} ${description.id}`);
}

function truncateLabel(value, maxLength = 30) {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

function renderBarChart(svg, rows) {
  const topRows = sortRows(rows.filter((row) => row.medianRttMs !== null && row.scoreMs !== null), "scoreMs", "asc")
    .slice(0, 20);
  const rowHeight = 25;
  const height = Math.max(150, 34 + (topRows.length * rowHeight));
  setSvgHeading(
    svg,
    "Median RTT for the top 20 visible servers by score",
    "Horizontal bars compare median round-trip time. Hosts are ordered by the CLI composite score.",
    height,
  );
  if (!topRows.length) {
    appendSvgText(svg, "No ranked hosts in this view.", { x: 20, y: 42, class: "chart-muted" });
    return;
  }
  const labelWidth = 235;
  const barWidth = 430;
  const maxRtt = Math.max(...topRows.map((row) => row.medianRttMs), 1);
  topRows.forEach((row, index) => {
    const y = 29 + (index * rowHeight);
    const label = appendSvgText(svg, truncateLabel(row.server), {
      x: 8,
      y: y + 13,
      class: "chart-muted",
    });
    const title = makeSvgElement("title");
    title.textContent = row.server;
    label.append(title);
    const width = Math.max(2, (row.medianRttMs / maxRtt) * barWidth);
    svg.append(makeSvgElement("rect", {
      class: "bar",
      x: labelWidth,
      y,
      width,
      height: 15,
      rx: 3,
    }));
    appendSvgText(svg, `${formatMetric(row.medianRttMs)} ms`, {
      x: labelWidth + width + 7,
      y: y + 12,
      class: "chart-muted",
    });
  });
}

function renderScatterChart(svg, rows) {
  const points = rows.filter((row) => row.medianRttMs !== null && row.offsetJitterMs !== null);
  const width = 760;
  const height = 360;
  setSvgHeading(
    svg,
    "Median RTT compared with offset jitter",
    "Each point represents one visible host. RTT increases from left to right and offset jitter increases from bottom to top; the upper-left region is fast but noisy.",
    height,
    width,
  );
  if (!points.length) {
    appendSvgText(svg, "No hosts with timing samples in this view.", { x: 26, y: 45, class: "chart-muted" });
    return;
  }

  const plot = { left: 70, top: 28, width: 640, height: 260 };
  const maxRtt = Math.max(...points.map((row) => row.medianRttMs), 1) * 1.08;
  const maxJitter = Math.max(...points.map((row) => row.offsetJitterMs), 0.1) * 1.12;
  for (let tick = 0; tick <= 4; tick += 1) {
    const fraction = tick / 4;
    const x = plot.left + (fraction * plot.width);
    const y = plot.top + (fraction * plot.height);
    svg.append(makeSvgElement("line", { class: "grid-line", x1: x, x2: x, y1: plot.top, y2: plot.top + plot.height }));
    svg.append(makeSvgElement("line", { class: "grid-line", x1: plot.left, x2: plot.left + plot.width, y1: y, y2: y }));
    appendSvgText(svg, formatMetric(fraction * maxRtt, 1), {
      x,
      y: plot.top + plot.height + 18,
      class: "chart-muted",
      "text-anchor": "middle",
    });
    appendSvgText(svg, formatMetric(maxJitter * (1 - fraction), 2), {
      x: plot.left - 10,
      y: y + 4,
      class: "chart-muted",
      "text-anchor": "end",
    });
  }
  svg.append(makeSvgElement("line", {
    class: "axis",
    x1: plot.left,
    x2: plot.left + plot.width,
    y1: plot.top + plot.height,
    y2: plot.top + plot.height,
  }));
  svg.append(makeSvgElement("line", {
    class: "axis",
    x1: plot.left,
    x2: plot.left,
    y1: plot.top,
    y2: plot.top + plot.height,
  }));
  appendSvgText(svg, "Median RTT (ms)", {
    x: plot.left + (plot.width / 2),
    y: 346,
    class: "chart-muted",
    "text-anchor": "middle",
  });
  const yLabel = appendSvgText(svg, "Offset jitter (ms)", {
    x: 15,
    y: plot.top + (plot.height / 2),
    class: "chart-muted",
    "text-anchor": "middle",
    transform: `rotate(-90 15 ${plot.top + (plot.height / 2)})`,
  });
  yLabel.setAttribute("aria-hidden", "true");
  appendSvgText(svg, "Fast, noisy", {
    x: plot.left + 10,
    y: plot.top + 15,
    class: "quadrant-note",
  });

  for (const row of points) {
    const x = plot.left + ((row.medianRttMs / maxRtt) * plot.width);
    const y = plot.top + plot.height - ((row.offsetJitterMs / maxJitter) * plot.height);
    const point = makeSvgElement("circle", { class: "point", cx: x, cy: y, r: 4 });
    const title = makeSvgElement("title");
    title.textContent = `${row.server}: median RTT ${formatMetric(row.medianRttMs)} ms; offset jitter ${formatMetric(row.offsetJitterMs)} ms`;
    point.append(title);
    svg.append(point);
  }
}

function createCell(label, value, className = "") {
  const cell = document.createElement("td");
  cell.dataset.label = label;
  if (className) cell.className = className;
  cell.textContent = value;
  return cell;
}

function setSnapshotMetadata(snapshot) {
  const meta = document.getElementById("snapshot-meta");
  const stale = document.getElementById("stale-warning");
  const pinned = document.getElementById("pinned-snapshot-link");
  if (!meta || !stale || !pinned) return;

  if (typeof snapshot.generated_at === "string" && snapshot.generated_at) {
    const commit = snapshot.commit || "unknown";
    meta.textContent = `Snapshot from ${snapshot.generated_at} (UTC), runner commit ${commit}`;
    const date = Date.parse(snapshot.generated_at);
    stale.hidden = !Number.isFinite(date) || (Date.now() - date) <= 24 * 60 * 60 * 1000;
  } else {
    meta.textContent = "No published snapshot metadata is available yet.";
    stale.hidden = true;
  }
  const sha = snapshot.snapshot_sha;
  if (typeof sha === "string" && /^[0-9a-f]{7,64}$/i.test(sha)) {
    pinned.href = `api/${encodeURIComponent(sha)}.json`;
    pinned.hidden = false;
  } else {
    pinned.hidden = true;
  }
}

function updateUrl(filters) {
  const query = serializeFilterState(filters);
  const location = window.location;
  const next = `${location.pathname}${query ? `?${query}` : ""}${location.hash}`;
  window.history.replaceState(null, "", next);
}

function setLiveStatus(text) {
  const status = document.getElementById("live-status");
  if (status) status.textContent = text;
}

function setExportAvailability(enabled) {
  for (const button of document.querySelectorAll("#export-csv, #export-json")) {
    button.disabled = !enabled;
  }
}

function renderSignals(cell, row) {
  const list = document.createElement("div");
  list.className = "signal-list";
  for (const signal of getSignalLabels(row)) {
    const badge = document.createElement("span");
    badge.className = `signal signal-${signal.key}`;
    const icon = document.createElement("span");
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = signal.icon;
    const text = document.createElement("span");
    text.textContent = signal.text;
    badge.append(icon, text);
    list.append(badge);
  }
  cell.append(list);
}

function renderLeaderboard(rows, filters) {
  const body = document.getElementById("leaderboard-body");
  const table = document.getElementById("leaderboard-table");
  if (!body || !table) return [];

  const visibleRows = sortRows(filterRows(rows, filters), filters.sort, filters.direction);
  body.replaceChildren();
  if (!visibleRows.length) {
    const tr = document.createElement("tr");
    const cell = document.createElement("td");
    cell.className = "empty-cell";
    cell.colSpan = 11;
    cell.textContent = "No hosts match these filters.";
    tr.append(cell);
    body.append(tr);
  } else {
    for (const row of visibleRows) {
      const tr = document.createElement("tr");
      tr.dataset.server = row.server;
      const rankCell = createCell("Rank", row.rank === null ? "—" : String(row.rank), "numeric");
      const serverCell = document.createElement("td");
      serverCell.dataset.label = "Server";
      const serverButton = document.createElement("button");
      serverButton.type = "button";
      serverButton.className = "server-details";
      serverButton.textContent = row.server;
      serverButton.setAttribute("aria-haspopup", "dialog");
      serverButton.setAttribute("aria-controls", "detail-dialog");
      serverButton.setAttribute("aria-label", `Show every raw probe for ${row.server}`);
      serverCell.append(serverButton);

      const signalsCell = document.createElement("td");
      signalsCell.dataset.label = "Signals";
      renderSignals(signalsCell, row);
      const stratumText = row.stratum === null ? "—" : String(row.stratum);
      const stratumCell = createCell("Stratum", stratumText, "numeric");
      const rttCell = createCell("Median RTT", `${formatMetric(row.medianRttMs)}${row.medianRttMs === null ? "" : " ms"}`, "numeric");
      const rttJitterCell = createCell("RTT jitter", `${formatMetric(row.rttJitterMs)}${row.rttJitterMs === null ? "" : " ms"}`, "numeric");
      const offsetCell = createCell("Median offset", `${formatMetric(row.medianOffsetMs)}${row.medianOffsetMs === null ? "" : " ms"}`, "numeric");
      const offsetJitterCell = createCell("Offset jitter", `${formatMetric(row.offsetJitterMs)}${row.offsetJitterMs === null ? "" : " ms"}`, "numeric");
      const lossCell = createCell("Loss", row.lossPct === null ? "—" : formatPercent(row.lossPct), "numeric");
      const scoreCell = createCell("Score", formatMetric(row.scoreMs), "numeric");
      const samplesCell = createCell("Samples", `${row.successes} / ${row.attempts}`, "numeric");
      samplesCell.setAttribute("aria-label", `${row.successes} successful timing samples out of ${row.attempts} probes`);
      tr.append(rankCell, serverCell, signalsCell, stratumCell, rttCell, rttJitterCell,
        offsetCell, offsetJitterCell, lossCell, scoreCell, samplesCell);
      body.append(tr);
    }
  }

  for (const heading of table.querySelectorAll("thead th")) {
    const button = heading.querySelector("button[data-sort]");
    if (!button) continue;
    if (button.dataset.sort === filters.sort) {
      heading.setAttribute("aria-sort", filters.direction === "desc" ? "descending" : "ascending");
      button.setAttribute("aria-label", `${sortLabel(filters.sort)}, ${filters.direction === "desc" ? "highest" : "lowest"} first`);
    } else {
      heading.setAttribute("aria-sort", "none");
      button.removeAttribute("aria-label");
    }
  }

  const status = `Showing ${visibleRows.length} of ${rows.length} hosts. Sorted by ${sortLabel(filters.sort)} ${filters.direction === "asc" ? "ascending" : "descending"}.`;
  setLiveStatus(status);
  return visibleRows;
}

function openDetails(server, opener) {
  const row = appState.rows.find((item) => item.server === server);
  const dialog = document.getElementById("detail-dialog");
  const title = document.getElementById("detail-title");
  const body = document.getElementById("detail-body");
  if (!row || !dialog || !title || !body) return;
  title.textContent = `Probe details: ${server}`;
  body.replaceChildren();
  const samples = [...row.rawSamples].sort((a, b) => a.sample - b.sample);
  for (const sample of samples) {
    const tr = document.createElement("tr");
    tr.append(
      createCell("Sample", String(sample.sample), "numeric"),
      createCell("RTT", sample.rtt_ms === null ? "—" : `${formatMetric(sample.rtt_ms)} ms`, "numeric"),
      createCell("Offset", sample.offset_ms === null ? "—" : `${formatMetric(sample.offset_ms)} ms`, "numeric"),
      createCell("Stratum", sample.stratum === null ? "—" : String(sample.stratum), "numeric"),
    );
    const kindCell = createCell("Error kind", sample.error_kind ?? "—");
    if (sample.error_kind) {
      const safeKind = sample.error_kind.replace(/[^a-zA-Z0-9_-]/g, "-");
      kindCell.classList.add(`detail-kind-${safeKind}`);
    }
    tr.append(kindCell, createCell("Detail", sample.detail));
    body.append(tr);
  }
  appState.lastOpener = opener ?? document.activeElement;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else {
    dialog.setAttribute("open", "");
    dialog.focus();
  }
}

function closeDetails() {
  const dialog = document.getElementById("detail-dialog");
  if (!dialog) return;
  if (typeof dialog.close === "function" && dialog.open) dialog.close();
  else dialog.removeAttribute("open");
  appState.lastOpener?.focus?.();
}

function renderCharts(visibleRows) {
  const rttChart = document.getElementById("rtt-chart");
  const scatterChart = document.getElementById("scatter-chart");
  if (!rttChart || !scatterChart) return;
  renderBarChart(rttChart, visibleRows);
  renderScatterChart(scatterChart, visibleRows);
}

function getRttSliderMaximum(rows, currentLimit) {
  const observed = rows.map((row) => row.medianRttMs).filter((value) => finiteValue(value) !== null);
  const maxObserved = observed.length ? Math.ceil(Math.max(...observed)) + 1 : 100;
  return Math.max(100, maxObserved, currentLimit === null ? 0 : Math.ceil(currentLimit) + 1);
}

function syncControls(filters, rows) {
  const hostname = document.getElementById("hostname-filter");
  const zeroLoss = document.getElementById("zero-loss-filter");
  const rtt = document.getElementById("rtt-filter");
  const rttOutput = document.getElementById("rtt-output");
  if (!hostname || !zeroLoss || !rtt || !rttOutput) return;
  hostname.value = filters.hostname;
  zeroLoss.checked = filters.lossOnly;
  for (const checkbox of document.querySelectorAll('input[name="stratum"]')) {
    checkbox.checked = filters.strata.includes(checkbox.value);
  }
  const max = getRttSliderMaximum(rows, filters.maxRttMs);
  rtt.max = String(max);
  rtt.value = filters.maxRttMs === null ? String(max) : String(Math.min(filters.maxRttMs, max));
  rttOutput.textContent = filters.maxRttMs === null ? "no limit" : `${rtt.value} ms`;
}

function makeDetailDialog() {
  const mount = document.getElementById("drawer-mount");
  if (!mount || document.getElementById("detail-dialog")) return;
  mount.innerHTML = `
    <dialog id="detail-dialog" class="detail-dialog" aria-labelledby="detail-title">
      <div class="dialog-heading">
        <h2 id="detail-title">Probe details</h2>
        <button type="button" id="close-detail" class="button button-secondary dialog-close">Close</button>
      </div>
      <p class="dialog-intro">Every raw probe for this host, in sample order. Failures remain visible rather than being hidden in an aggregate.</p>
      <div class="table-wrap">
        <table class="leaderboard-table detail-table">
          <caption class="visually-hidden">Raw NTP probe results for this server</caption>
          <thead><tr><th scope="col">Sample</th><th scope="col">RTT</th><th scope="col">Offset</th><th scope="col">Stratum</th><th scope="col">Error kind</th><th scope="col">Detail</th></tr></thead>
          <tbody id="detail-body"></tbody>
        </table>
      </div>
    </dialog>`;
  document.getElementById("close-detail")?.addEventListener("click", closeDetails);
  const dialog = document.getElementById("detail-dialog");
  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) closeDetails();
  });
  dialog?.addEventListener("close", () => appState.lastOpener?.focus?.());
}

function makeDispatchPanel(workerBase) {
  const anchor = document.querySelector(".controls-panel");
  if (!anchor) return;
  const panel = document.createElement("section");
  panel.className = "dispatch-panel";
  panel.setAttribute("aria-labelledby", "dispatch-heading");
  panel.innerHTML = `
    <p class="eyebrow">Optional · rate-limited</p>
    <h2 id="dispatch-heading">Request a fresh runner snapshot</h2>
    <p class="dispatch-intro">This queues the GitHub Action through the configured Worker; it still measures from GitHub’s network, not from your browser. No GitHub token is sent to or requested from you. Leave servers empty to use the first N built-in hosts.</p>
    <form id="dispatch-form">
      <div class="dispatch-grid">
        <div class="dispatch-field">
          <label for="dispatch-servers">Servers (comma-separated, optional)</label>
          <input id="dispatch-servers" name="servers" type="text" maxlength="12699" placeholder="time.google.com,time.cloudflare.com" autocomplete="off">
        </div>
        <div class="dispatch-field">
          <label for="dispatch-probes">Probes per server (1–20)</label>
          <input id="dispatch-probes" name="probes" type="number" min="1" max="20" step="1" value="3" required>
        </div>
        <div class="dispatch-field">
          <label for="dispatch-timeout">Timeout in seconds (0.1–5)</label>
          <input id="dispatch-timeout" name="timeout" type="number" min="0.1" max="5" step="0.1" value="1.5" required>
        </div>
        <div class="dispatch-field">
          <label for="dispatch-limit">Built-in host limit (1–50)</label>
          <input id="dispatch-limit" name="limit" type="number" min="1" max="50" step="1" value="50" required>
        </div>
      </div>
      <p class="field-help">Matches the Action’s <code>servers</code>, <code>probes</code> (CLI <code>--repeats</code>), <code>timeout</code>, and <code>limit</code> inputs.</p>
      <div class="dispatch-actions">
        <button id="dispatch-submit" class="button button-primary" type="submit">Queue benchmark</button>
        <p id="dispatch-status" class="dispatch-status" role="status" aria-live="polite"></p>
      </div>
    </form>`;
  anchor.before(panel);

  const form = document.getElementById("dispatch-form");
  const submit = document.getElementById("dispatch-submit");
  const status = document.getElementById("dispatch-status");
  const setStatus = (text, kind = "") => {
    status.textContent = text;
    status.classList.toggle("is-error", kind === "error");
    status.classList.toggle("is-success", kind === "success");
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const payload = {
      servers: document.getElementById("dispatch-servers").value.trim(),
      probes: Number(document.getElementById("dispatch-probes").value),
      timeout: Number(document.getElementById("dispatch-timeout").value),
      limit: Number(document.getElementById("dispatch-limit").value),
    };
    submit.disabled = true;
    setStatus("Sending request…");
    try {
      const response = await fetch(`${workerBase}/dispatch`, {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
      });
      let data = {};
      try { data = await response.json(); } catch { /* handled below */ }
      if (response.status === 429) {
        const retry = Number.isFinite(Number(data.retry_after_s)) ? Number(data.retry_after_s) : "unknown";
        setStatus(`Rate limited. retry_after_s=${retry}; retry after ${retry} seconds. The last snapshot is unchanged.`, "error");
        return;
      }
      if (!response.ok) {
        const detail = data.detail ? ` — ${data.detail}` : "";
        throw new Error(`${data.error || `HTTP ${response.status}`}${detail}`);
      }
      if (response.status !== 202 || data.queued !== true) {
        throw new Error("Worker did not confirm that the benchmark was queued.");
      }
      setStatus("Queued — polling every 5 s for a new snapshot. The last snapshot remains available until then.");
      const updated = await pollForSnapshot(workerBase, appState.snapshot?.generated_at ?? "", setStatus);
      if (updated) setStatus("New snapshot loaded. The table and charts have been refreshed.", "success");
      else setStatus("No newer snapshot arrived before the wait limit. Keeping the last snapshot; the Action may still be queued or unavailable.", "error");
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setStatus(`Dispatch failed: ${detail}. Falling back to the last available snapshot.`, "error");
    } finally {
      submit.disabled = false;
    }
  });
}

function normalizeWorkerUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return "";
    return url.origin;
  } catch {
    return "";
  }
}

function wait(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function pollForSnapshot(workerBase, previousGeneratedAt, setStatus) {
  const deadline = Date.now() + POLL_LIMIT_MS;
  while (Date.now() < deadline) {
    await wait(POLL_INTERVAL_MS);
    let response;
    try {
      response = await fetch(`${workerBase}/latest`, {
        method: "GET",
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new Error(`Worker /latest returned HTTP ${response.status}`);
      const candidate = parseSnapshot(await response.json());
      if (candidate.generated_at && candidate.generated_at !== previousGeneratedAt) {
        appState.snapshot = candidate;
        appState.rows = buildRows(candidate);
        setSnapshotMetadata(candidate);
        setExportAvailability(true);
        syncControls(appState.filters, appState.rows);
        const visible = renderLeaderboard(appState.rows, appState.filters);
        renderCharts(visible);
        setStatus(`New snapshot from ${candidate.generated_at} (UTC) loaded.`, "success");
        return true;
      }
      const elapsed = Math.max(5, Math.round((Date.now() - (deadline - POLL_LIMIT_MS)) / 1000));
      setStatus(`Queued — polling every 5 s (${elapsed}s elapsed). The last snapshot remains available.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Unable to read the Worker snapshot: ${detail}`);
    }
  }
  return false;
}

const appState = {
  snapshot: null,
  rows: [],
  filters: parseFilterState(typeof window === "undefined" ? "" : window.location.search),
  lastOpener: null,
};

function renderCurrentView(updateQuery = true) {
  syncControls(appState.filters, appState.rows);
  const visibleRows = renderLeaderboard(appState.rows, appState.filters);
  renderCharts(visibleRows);
  if (updateQuery) updateUrl(appState.filters);
}

function wireControls() {
  const hostname = document.getElementById("hostname-filter");
  const zeroLoss = document.getElementById("zero-loss-filter");
  const rtt = document.getElementById("rtt-filter");
  const rttOutput = document.getElementById("rtt-output");
  const table = document.getElementById("leaderboard-table");
  hostname?.addEventListener("input", () => {
    appState.filters.hostname = hostname.value;
    renderCurrentView();
  });
  zeroLoss?.addEventListener("change", () => {
    appState.filters.lossOnly = zeroLoss.checked;
    renderCurrentView();
  });
  for (const checkbox of document.querySelectorAll('input[name="stratum"]')) {
    checkbox.addEventListener("change", () => {
      appState.filters.strata = [...document.querySelectorAll('input[name="stratum"]:checked')]
        .map((input) => input.value);
      renderCurrentView();
    });
  }
  rtt?.addEventListener("input", () => {
    const max = Number(rtt.max);
    const value = Number(rtt.value);
    appState.filters.maxRttMs = value >= max ? null : value;
    rttOutput.textContent = appState.filters.maxRttMs === null ? "no limit" : `${value} ms`;
    renderCurrentView();
  });
  document.getElementById("reset-filters")?.addEventListener("click", () => {
    appState.filters = {
      ...DEFAULT_FILTERS,
      strata: [...STRATUM_FILTERS],
    };
    renderCurrentView();
  });
  table?.querySelector("thead")?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-sort]");
    if (!button) return;
    const key = button.dataset.sort;
    if (!SORT_KEYS.includes(key)) return;
    if (appState.filters.sort === key) {
      appState.filters.direction = appState.filters.direction === "asc" ? "desc" : "asc";
    } else {
      appState.filters.sort = key;
      appState.filters.direction = "asc";
    }
    renderCurrentView();
  });
  table?.querySelector("tbody")?.addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-server]");
    if (!row) return;
    openDetails(row.dataset.server, row.querySelector(".server-details"));
  });
  document.getElementById("export-csv")?.addEventListener("click", () => {
    const visible = sortRows(filterRows(appState.rows, appState.filters), appState.filters.sort, appState.filters.direction);
    downloadText("chronos-bench-filtered.csv", buildCsv(visible), "text/csv;charset=utf-8");
  });
  document.getElementById("export-json")?.addEventListener("click", () => {
    const visible = sortRows(filterRows(appState.rows, appState.filters), appState.filters.sort, appState.filters.direction);
    const payload = buildFilteredSnapshot(appState.snapshot, visible);
    downloadText("chronos-bench-filtered.json", `${JSON.stringify(payload, null, 2)}\n`, "application/json;charset=utf-8");
  });
  window.addEventListener("popstate", () => {
    appState.filters = parseFilterState(window.location.search);
    renderCurrentView(false);
  });
}

function downloadText(filename, text, type) {
  const blob = new Blob([text], { type });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

async function loadLatestSnapshot() {
  setLiveStatus("Loading the latest snapshot…");
  try {
    const response = await fetch("api/latest.json", {
      method: "GET",
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const snapshot = parseSnapshot(await response.json());
    appState.snapshot = snapshot;
    appState.rows = buildRows(snapshot);
    setSnapshotMetadata(snapshot);
    setExportAvailability(true);
    renderCurrentView(false);
    if (!appState.rows.length) {
      setLiveStatus("Snapshot loaded, but it contains no probe results yet. The next scheduled run will populate the leaderboard.");
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    setLiveStatus(`Could not load a valid snapshot (${detail}). The last published JSON remains available from the snapshot link; please try again later.`);
  }
}

export function initApp() {
  if (typeof document === "undefined") return;
  makeDetailDialog();
  wireControls();
  syncControls(appState.filters, appState.rows);
  const workerBase = normalizeWorkerUrl(globalThis.CHRONOS_CONFIG?.workerUrl);
  if (workerBase) makeDispatchPanel(workerBase);
  loadLatestSnapshot();
}

if (typeof document !== "undefined") initApp();
