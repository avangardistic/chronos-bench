import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  CSV_HEADER,
  buildCsv,
  buildRows,
  parseFilterState,
  parseSnapshot,
  serializeFilterState,
  sortRows,
} from "../app.js";

const fixtureUrl = new URL("../../tests/fixtures/sample_results.json", import.meta.url);
const fixture = JSON.parse(await readFile(fixtureUrl, "utf8"));

test("GUI parser accepts the committed CLI JSON fixture", () => {
  const parsed = parseSnapshot(fixture);
  assert.equal(parsed.hosts_tested, 3);
  assert.equal(parsed.results.length, 9);
  assert.equal(buildRows(parsed).length, 3);
});

test("median RTT sorting is numeric and leaves null values last", () => {
  const rows = [
    { server: "slow.example", rank: 2, medianRttMs: 20 },
    { server: "unknown.example", rank: null, medianRttMs: null },
    { server: "fast.example", rank: 1, medianRttMs: 3 },
  ];
  assert.deepEqual(
    sortRows(rows, "medianRttMs", "asc").map((row) => row.server),
    ["fast.example", "slow.example", "unknown.example"],
  );
});

test("filter and sort state round-trips through the URL query string", () => {
  const state = {
    hostname: "time.google.com",
    strata: ["1", "4+"],
    lossOnly: true,
    maxRttMs: 25.5,
    sort: "medianRttMs",
    direction: "desc",
  };
  const query = serializeFilterState(state);
  assert.deepEqual(parseFilterState(`?${query}`), state);
});

test("CSV header matches the CLI and hostnames with commas are escaped", () => {
  const cliHeader = "server,sample,ok,rtt_ms,offset_ms,stratum,error_kind,detail";
  assert.equal(CSV_HEADER.join(","), cliHeader);
  const csv = buildCsv([{
    server: "clock,west.example",
    rawSamples: [{
      server: "clock,west.example",
      sample: 1,
      ok: true,
      rtt_ms: 1.25,
      offset_ms: -0.5,
      stratum: 2,
      error_kind: null,
      detail: "NTP response, valid",
    }],
  }]);
  const expectedBytes = Buffer.from(`${cliHeader}\r\n`, "utf8");
  assert.deepEqual(Buffer.from(csv.slice(0, cliHeader.length + 2), "utf8"), expectedBytes);
  assert.match(csv, /"clock,west\.example",1,True,1\.25,-0\.5,2,,"NTP response, valid"\r\n/);
});

test("fixture aggregates preserve CLI loss semantics for KoD and unsynchronized probes", () => {
  const rows = buildRows(fixture);
  const kod = rows.find((row) => row.server === "kod.example.net");
  const alpha = rows.find((row) => row.server === "time.alpha.example.net");
  assert.equal(kod.lossPct, 100 / 3);
  assert.equal(kod.stratum, 16);
  assert.equal(alpha.medianRttMs, 11);
  assert.equal(alpha.offsetJitterMs, 0.5);
});
