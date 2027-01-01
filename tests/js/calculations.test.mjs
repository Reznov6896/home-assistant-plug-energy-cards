import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cards, HOUR } from "./setup.mjs";

const { addRows, stepMeans, axisStep, dayStart, monthStart } = cards;
const file = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");

test("each hour is charged at its own price", () => {
  const rows = [{ start: 0, change: 2 }, { start: HOUR, change: 1 }];
  const r = addRows(rows, new Map([[0, 0.1], [HOUR, 0.3]]), 9);
  assert.equal(r.kwh, 3);
  assert.ok(Math.abs(r.cost - 0.5) < 1e-9);
  assert.equal(r.estimated, false);
  assert.equal(r.end, HOUR);
});

test("an hour without a recorded price uses the current one and says so", () => {
  const r = addRows([{ start: 0, change: 2 }], new Map(), 0.25);
  assert.equal(r.cost, 0.5);
  assert.equal(r.estimated, true);
});

test("no price at all: the energy is kept, the cost is unknown", () => {
  const r = addRows([{ start: 0, change: 2 }, { start: HOUR, change: 1 }], new Map([[HOUR, 0.2]]), null);
  assert.equal(r.kwh, 3);
  assert.equal(r.cost, null);
});

test("rows before `from` and rows without a value are skipped", () => {
  const r = addRows([{ start: 0, change: 2 }, { start: HOUR, change: 1 }, { start: 2 * HOUR, change: null }], new Map(), 1, { from: HOUR });
  assert.equal(r.kwh, 1);
  assert.equal(addRows([], new Map(), 1).kwh, null);
});

test("a 3-minute 2 kW load in a 15-minute step counts for 3 minutes", () => {
  const min = 60e3;
  const means = stepMeans([[-min, 0], [5 * min, 2000], [8 * min, 0]], 0, 15 * min, 2);
  assert.deepEqual(means, [400, 0]);
});

test("time spent unavailable is left out of the mean", () => {
  const min = 60e3;
  assert.deepEqual(stepMeans([[0, 100], [5 * min, NaN]], 0, 10 * min, 2), [100, null]);
});

test("the power axis uses round steps", () => {
  assert.deepEqual([4, 90, 350, 1000, 2100].map(axisStep), [1, 25, 100, 250, 1000]);
});

test("days and months start at midnight in Home Assistant's time zone", () => {
  const starts = (time_zone, now) => {
    const hass = { config: { time_zone } }, t = Date.parse(now);
    return [dayStart(hass, t), monthStart(hass, 0, t), monthStart(hass, 1, t)].map((d) => d.toISOString().slice(0, 16));
  };
  // the same moment, 1 December in Tokyo and 30 November in New York, where the clocks changed on 1 November at 2 am
  assert.deepEqual(starts("Asia/Tokyo", "2026-11-30T20:00Z"), ["2026-11-30T15:00", "2026-11-30T15:00", "2026-12-31T15:00"]);
  assert.deepEqual(starts("America/New_York", "2026-11-30T20:00Z"), ["2026-11-30T05:00", "2026-11-01T04:00", "2026-12-01T05:00"]);
  // the day the clocks change, before and after
  assert.equal(starts("Europe/Paris", "2026-03-29T00:30Z")[0], "2026-03-28T23:00");
  assert.equal(starts("Europe/Paris", "2026-03-29T12:00Z")[0], "2026-03-28T23:00");
  assert.equal(starts("Europe/Paris", "2026-10-25T22:30Z")[0], "2026-10-24T22:00");
  assert.equal(starts("Asia/Kolkata", "2026-11-15T12:00Z")[0], "2026-11-14T18:30");
});

test("without a time zone, or with one the browser doesn't know, the browser's is used", () => {
  const now = new Date(2026, 10, 15, 12, 30), midnight = new Date(2026, 10, 15);
  for (const time_zone of [undefined, "Mars/Olympus"]) assert.equal(+dayStart({ config: { time_zone } }, now), +midnight);
});

test("one version everywhere", () => {
  const version = /const VERSION = "(.+)"/.exec(file("custom_components/plug_energy_cards/www/plug-energy-cards.js"))[1];
  assert.equal(JSON.parse(file("custom_components/plug_energy_cards/manifest.json")).version, version);
  assert.equal(JSON.parse(file("package.json")).version, version);
  assert.equal(JSON.parse(file("package-lock.json")).version, version);
  assert.equal(/^## (\S+)/m.exec(file("CHANGELOG.md"))[1], version);
});
