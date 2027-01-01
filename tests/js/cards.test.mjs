import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { hassWith, HOUR, sensor, settle, show, text } from "./setup.mjs";

// noon and a half, mid-month, in whatever time zone the tests run
const NOW = new Date(2026, 10, 15, 12, 30).getTime();
const MIDNIGHT = new Date(2026, 10, 15).getTime();
mock.timers.enable({ apis: ["Date"], now: NOW });

const states = () => ({
  "sensor.a_power": sensor(1.5, "kW"), "sensor.b_power": sensor(20, "W"),
  "sensor.a_today": sensor(1300, "Wh"), "sensor.b_today": sensor(0.5, "kWh"),
  "sensor.price": sensor(0.3, "EUR/kWh"), "input_number.fee": sensor(10),
});
const config = () => ({
  price: "sensor.price", subscription: "input_number.fee",
  devices: [
    { name: "B", power: "sensor.b_power", energy_today: "sensor.b_today", energy: "sensor.b_energy" },
    { name: "A", power: "sensor.a_power", energy_today: "sensor.a_today", energy: "sensor.a_energy" },
  ],
});
/* A used 5 kWh yesterday at 0.10 and 1 kWh this morning at 0.20; then 0.2 kWh in the running hour, at 0.30.
 * The live counter says 1.3 kWh, so 0.1 kWh is not in the statistics yet. B used 0.5 kWh this morning at 0.20. */
const rows = (msg, id) => {
  const start = Date.parse(msg.start_time), end = msg.end_time ? Date.parse(msg.end_time) : NOW, a = id === "sensor.a_energy";
  const within = (list) => list.filter((r) => r.start >= start && r.start < end);
  if (msg.period === "month") return [{ start: new Date(2026, 9, 1).getTime(), change: 6 }];
  if (id === "sensor.price") {
    if (msg.period === "5minute") return within([{ start: MIDNIGHT + 9 * HOUR, mean: 0.2 }, { start: MIDNIGHT + 12 * HOUR, mean: 0.3 }]);
    return within([{ start: MIDNIGHT - 5 * HOUR, mean: 0.1 }, { start: MIDNIGHT + 9 * HOUR, mean: 0.2 }]);
  }
  if (msg.period === "5minute") return within([{ start: MIDNIGHT + 9 * HOUR, change: a ? 1 : 0.5 }, ...(a ? [{ start: MIDNIGHT + 12 * HOUR, change: 0.2 }] : [])]);
  return within([...(a ? [{ start: MIDNIGHT - 5 * HOUR, change: 5 }] : []), { start: MIDNIGHT + 9 * HOUR, change: a ? 1 : 0.5 }]);
};

test("table: units, today, month, cost and subscription", async () => {
  const card = await show("plug-energy-table", config(), hassWith(states(), rows));
  assert.equal(text(card, "total"), "1.52 kW");
  assert.equal(text(card, "count"), "2 of 2 active");
  // A 1 x 0.20 + 0.2 x 0.30 + 0.1 x 0.30 = 0.29, B 0.5 x 0.20 = 0.10
  assert.equal(text(card, "today"), "€0.39");
  assert.equal(text(card, "today2"), "1.80 kWh");
  // plus 5 x 0.10 yesterday; the running hour is counted once
  assert.equal(text(card, "sum"), "€0.89");
  assert.equal(text(card, "sum2"), "6.80 kWh");
  assert.equal(text(card, "fee"), "+ €10.00 subscription = €10.89");
  assert.equal(text(card, "foot"), "now €0.30/kWh");
});

test("table: the biggest consumer of the month comes first, a click opens its sensor", async () => {
  const card = await show("plug-energy-table", config(), hassWith(states(), rows));
  const first = card.shadowRoot.querySelector(".row");
  assert.equal(first.querySelector(".name").textContent, "A");
  let opened;
  card.addEventListener("hass-more-info", (ev) => { opened = ev.detail.entityId; });
  first.click();
  assert.equal(opened, "sensor.a_power");
});

test("table: the arrows stop at the first month with data", async () => {
  const card = await show("plug-energy-table", config(), hassWith(states(), rows));
  card.shadowRoot.getElementById("prev").click();
  await settle();
  assert.equal(text(card, "month"), "October 2026");
  assert.equal(text(card, "sum2"), "no data");
  assert.equal(card.shadowRoot.getElementById("prev").disabled, true);
  card.shadowRoot.getElementById("next").click();
  assert.equal(text(card, "sum"), "€0.89");
  assert.equal(card.shadowRoot.getElementById("next").disabled, true);
});

test("table: a fixed price works, no price shows energy only", async () => {
  const fixed = await show("plug-energy-table", { ...config(), price: 0.5, subscription: 4 }, hassWith(states(), rows));
  assert.equal(text(fixed, "sum"), "€3.40");
  assert.equal(text(fixed, "foot"), "now €0.50/kWh");
  const none = await show("plug-energy-table", { ...config(), price: undefined }, hassWith(states(), rows));
  assert.equal(text(none, "sum"), "6.80 kWh");
  assert.equal(text(none, "today"), "1.80 kWh");
});

test("table: statistics that fail are reported, live power still shows", async () => {
  const hass = hassWith(states());
  hass.callWS = async () => { throw new Error("no recorder"); };
  const card = await show("plug-energy-table", config(), hass);
  assert.equal(text(card, "sum2"), "statistics unavailable");
  assert.equal(text(card, "total"), "1.52 kW");
});

test("table: a month that failed to load is read again, with the arrows or at the next refresh", async (t) => {
  const hass = hassWith(states(), rows), answer = hass.callWS;
  const card = await show("plug-energy-table", config(), hass);
  const click = async (id) => { card.shadowRoot.getElementById(id).click(); await settle(); };
  const cut = () => { hass.callWS = async () => { throw new Error("connection lost"); }; };
  cut();
  await click("prev");
  assert.equal(text(card, "sum2"), "statistics unavailable");
  hass.callWS = answer;
  await click("next");
  await click("prev");
  assert.equal(text(card, "sum2"), "no data");

  const other = await show("plug-energy-table", config(), hass);
  cut();
  other.shadowRoot.getElementById("prev").click();
  await settle();
  hass.callWS = answer;
  t.after(() => mock.timers.setTime(NOW));
  mock.timers.setTime(NOW + 6 * 60e3);
  other.hass = hass;
  await settle();
  assert.equal(text(other, "month"), "October 2026");
  assert.equal(text(other, "sum2"), "no data");
});

test("table: a month that ends while the page is open is read again in full", async (t) => {
  t.after(() => mock.timers.setTime(NOW));
  // 1 kWh a day at noon, only up to now
  const daily = (msg) => {
    if (msg.period === "5minute") return [];
    const start = Date.parse(msg.start_time), end = Math.min(msg.end_time ? Date.parse(msg.end_time) : Infinity, Date.now());
    return Array.from({ length: 110 }, (_, i) => ({ start: new Date(2026, 9, 1 + i, 12).getTime(), change: 1 })).filter((x) => x.start >= start && x.start < end);
  };
  const plain = { devices: [{ name: "A", power: "sensor.a_power", energy: "sensor.a_energy" }] };
  for (const backFirst of [false, true]) {
    mock.timers.setTime(new Date(2026, 10, 20, 13).getTime());
    const hass = hassWith(states(), daily), card = await show("plug-energy-table", plain, hass);
    assert.equal(text(card, "sum"), "20.0 kWh");
    mock.timers.setTime(new Date(2026, 11, 3, 13).getTime());
    const prev = () => card.shadowRoot.getElementById("prev").click();
    if (backFirst) prev();
    card.hass = hass;
    await settle(); await settle(); await settle();
    if (!backFirst) prev();
    await settle(); await settle(); await settle();
    assert.equal(text(card, "month"), "November 2026");
    assert.equal(text(card, "sum"), "30.0 kWh");
  }
});

test("table: a price in cents", async () => {
  const s = { ...states(), "sensor.price": sensor(30, "ct/kWh") };
  const cents = (msg, id) => (id === "sensor.price" ? rows(msg, id).map((r) => ({ ...r, mean: r.mean * 100 })) : rows(msg, id));
  const card = await show("plug-energy-table", config(), hassWith(s, cents));
  assert.equal(text(card, "sum"), "€0.89");
  assert.equal(text(card, "foot"), "now €0.30/kWh");
});

test("table: a daily counter that started late doesn't hide what the statistics know", async () => {
  const card = await show("plug-energy-table", config(), hassWith({ ...states(), "sensor.a_today": sensor(100, "Wh") }, rows));
  assert.equal(text(card, "today2"), "1.70 kWh");
  assert.equal(text(card, "sum2"), "6.70 kWh");
});

test("table: a price sensor that is unavailable keeps the cost, with the last recorded price", async () => {
  const card = await show("plug-energy-table", config(), hassWith({ ...states(), "sensor.price": sensor("unavailable", "EUR/kWh") }, rows));
  assert.equal(text(card, "sum"), "€0.89");
  assert.equal(text(card, "foot"), "price unavailable, last one used €0.30/kWh");
});

test("table: numbers in quotes work, a wrong currency code is refused with a message", async () => {
  const card = await show("plug-energy-table", { ...config(), price: "0.5", subscription: "4" }, hassWith(states(), rows));
  assert.equal(text(card, "sum"), "€3.40");
  assert.equal(text(card, "fee"), "+ €4.00 subscription = €7.40");
  assert.throws(() => card.setConfig({ ...config(), currency: "€" }), /code like EUR/);
});

test("table: without any statistics there is no month to go back to", async () => {
  const card = await show("plug-energy-table", config(), hassWith(states(), () => []));
  assert.equal(card.shadowRoot.getElementById("prev").disabled, true);
});

test("table: a first read that fails is tried again after 30 s", async (t) => {
  t.after(() => mock.timers.setTime(NOW));
  const hass = hassWith(states(), rows), answer = hass.callWS;
  hass.callWS = async () => { throw new Error("connection lost"); };
  const card = await show("plug-energy-table", config(), hass);
  hass.callWS = answer;
  mock.timers.setTime(NOW + 31e3);
  card.hass = hass;
  await settle(); await settle();
  assert.equal(text(card, "sum"), "€0.89");
});

test("graph: the preview works without any power sensor", () => {
  const Graph = customElements.get("plug-power-graph");
  assert.doesNotThrow(() => new Graph().setConfig(Graph.getStubConfig(hassWith({}))));
});

test("table: names from the config are escaped, incomplete devices are refused", async () => {
  const c = config();
  c.devices[0].name = "<img src=x>";
  const card = await show("plug-energy-table", c, hassWith(states(), rows));
  assert.equal(card.shadowRoot.querySelector("img"), null);
  assert.throws(() => card.setConfig({ devices: [{ name: "x" }] }), /power/);
  assert.throws(() => card.setConfig({}), /devices/);
});

test("the cards follow the language and the number format of the profile", async () => {
  const hass = hassWith(states(), rows);
  hass.locale = { language: "fr", number_format: "language", time_format: "language" };
  const card = await show("plug-energy-table", config(), hass);
  assert.equal(text(card, "total"), "1,52 kW");
  assert.match(text(card, "sum"), /^0,89\s€$/);
  assert.equal(text(card, "monthLabel"), "Ce mois-ci");
});

const history = (msg, id) => {
  const start = Date.parse(msg.start_time) / 1000;
  return id === "sensor.a_power" ? [{ s: "1", lu: start }] : [{ s: "100", lu: start }, { s: "unavailable", lu: start + 12 * 3600 }];
};

test("graph: sums the sensors in watts and keeps the last range picked", async () => {
  localStorage.clear();
  const c = { entities: ["sensor.a_power", "sensor.b_power"] };
  const card = await show("plug-power-graph", c, hassWith(states(), history));
  assert.equal(text(card, "value"), "1.52 kW");
  assert.equal(text(card, "summary"), "24 h average 1.05 kW · 15 min peak 1.10 kW");
  assert.match(text(card, "diff"), /^\+470 W\+45% vs average$/);
  assert.equal(text(card, "title"), "Power · 24 h");
  card.shadowRoot.querySelector('[data-h="720"]').click();
  await settle();
  assert.equal(card._hass.calls.at(-1).type, "recorder/statistics_during_period");
  assert.equal(text(card, "message"), "not enough history yet");
  const again = await show("plug-power-graph", c, hassWith(states(), history));
  assert.equal(again.shadowRoot.querySelector("#ranges .on").dataset.h, "720");
});

test("graph: a gap in the data is a gap in the line", async () => {
  localStorage.clear();
  const gap = (msg) => { const s = Date.parse(msg.start_time) / 1000; return [{ s: "10", lu: s }, { s: "unknown", lu: s + 3600 }, { s: "10", lu: s + 7200 }]; };
  const card = await show("plug-power-graph", { entities: "sensor.b_power" }, hassWith(states(), gap));
  assert.equal(card.shadowRoot.querySelector(".line").getAttribute("d").match(/M/g).length, 2);
});

test("graph: the line is rounded and stays inside the drawing", async () => {
  localStorage.clear();
  const jump = (msg) => { const s = Date.parse(msg.start_time) / 1000; return [{ s: "0", lu: s }, { s: "2000", lu: s + 7200 }, { s: "0", lu: s + 10800 }]; };
  const card = await show("plug-power-graph", { entities: "sensor.b_power" }, hassWith(states(), jump));
  const line = card.shadowRoot.querySelector(".line").getAttribute("d"), y = [...line.matchAll(/,(-?[\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(line.includes("C"));
  assert.ok(Math.min(...y) >= 0 && Math.max(...y) <= 150, line);
  assert.equal(card.shadowRoot.getElementById("end").hidden, false);
});

test("a card follows the theme unless it is told to be black, and only the page touches the bar above", async () => {
  const bar = document.createElement("hui-root"), entities = ["sensor.a_power"], place = (config) => {
    const card = document.createElement("plug-power-graph");
    card.setConfig({ entities, ...config });
    bar.append(card);
    card.hass = hassWith(states(), history);
    return card;
  };
  document.body.append(bar);
  const colour = () => bar.style.getPropertyValue("--app-header-background-color"), black = (card) => card.shadowRoot.innerHTML.includes("--primary-color:#4db6ac");
  assert.equal(black(place({})), false);
  assert.equal(black(place({ look: "black" })), true);
  assert.equal(colour(), "");
  const page = place({ look: "black", top_bar: true });
  assert.equal(colour(), "#000000");
  page.remove();
  assert.equal(colour(), "");
});

test("graph: a slow answer for the previous range is ignored", async () => {
  localStorage.clear();
  const hass = hassWith(states(), history), real = hass.callWS;
  let release;
  hass.callWS = async (msg) => { if (msg.type.startsWith("history")) await new Promise((go) => { release = go; }); return real(msg); };
  const card = await show("plug-power-graph", { entities: ["sensor.b_power"] }, hass);
  card.shadowRoot.querySelector('[data-h="168"]').click();
  await settle();
  release();
  await settle();
  assert.equal(text(card, "message"), "not enough history yet");
  assert.equal(text(card, "summary"), "");
});

test("flow: totals, month and the device limit", async () => {
  const c = { devices: config().devices };
  const card = await show("plug-power-flow", c, hassWith(states(), rows));
  assert.equal(text(card, "total"), "1.52 kW");
  assert.equal(text(card, "today"), "1.80 kWh today");
  assert.equal(text(card, "month"), "6.80 kWh this month");   // the table says the same
  assert.equal(card.shadowRoot.querySelectorAll(".dot").length, 6);
  assert.throws(() => card.setConfig({ devices: Array(9).fill(c.devices[0]) }), /8 devices at most/);
});

test("flow: today from the statistics when there is no daily counter, like the table", async () => {
  const devices = config().devices.map(({ energy_today, ...d }) => d);
  const flow = await show("plug-power-flow", { devices }, hassWith(states(), rows));
  const table = await show("plug-energy-table", { devices }, hassWith(states(), rows));
  assert.equal(text(table, "today"), "1.70 kWh");
  assert.equal(text(flow, "today"), "1.70 kWh today");
  assert.equal(text(table, "sum"), "6.70 kWh");
  assert.equal(text(flow, "month"), "6.70 kWh this month");
});

test("a plug with only a daily counter has no month, today is not shown as the month", async () => {
  const devices = [{ name: "B", power: "sensor.b_power", energy_today: "sensor.b_today" }];
  const table = await show("plug-energy-table", { devices }, hassWith(states(), rows));
  assert.equal(text(table, "today"), "0.50 kWh");
  assert.equal(text(table, "sum2"), "no data");
  const flow = await show("plug-power-flow", { devices }, hassWith(states(), rows));
  assert.equal(text(flow, "today"), "0.50 kWh today");
  assert.equal(text(flow, "month"), "");
});

test("the cards ask for the day and the month of Home Assistant's time zone", async (t) => {
  t.after(() => mock.timers.setTime(NOW));
  mock.timers.setTime(Date.parse("2026-11-30T20:00Z"));
  for (const [time_zone, name, day, month] of [
    ["Asia/Tokyo", "December 2026", "2026-11-30T15:00", "2026-11-30T15:00"],
    ["America/New_York", "November 2026", "2026-11-30T05:00", "2026-11-01T04:00"],
  ]) {
    for (const type of ["plug-energy-table", "plug-power-flow"]) {
      const hass = hassWith(states());
      hass.config.time_zone = time_zone;
      const card = await show(type, { devices: config().devices }, hass);
      const asked = (period) => hass.calls.find((c) => c.period === period).start_time.slice(0, 16);
      assert.equal(asked("5minute"), day);
      assert.equal(asked("hour"), month);
      if (type === "plug-energy-table") assert.equal(text(card, "month"), name);
    }
  }
});

test("table: without 5-minute statistics the morning is not counted twice", async () => {
  const card = await show("plug-energy-table", config(), hassWith(states(), (msg, id) => (msg.period === "5minute" ? [] : rows(msg, id))));
  assert.equal(text(card, "sum2"), "6.80 kWh");
  assert.equal(text(card, "today2"), "1.80 kWh");
});

test("table: an answer for the previous config is dropped when the card is edited", async () => {
  const hass = hassWith(states(), rows), real = hass.callWS, one = { ...config(), devices: config().devices.slice(1) };
  hass.callWS = async (msg) => { await settle(); return real(msg); };
  const card = document.createElement("plug-energy-table");
  card.setConfig(one);
  card.hass = hass;
  card.setConfig(config());
  await settle(); await settle(); await settle(); await settle();
  assert.deepEqual(card._months, {});
  card.hass = hass;
  await settle(); await settle(); await settle(); await settle();
  assert.equal(text(card, "sum"), "€0.89");
});

test("flow: a drag the browser cancels to scroll the page leaves the plug where it was", async () => {
  const flow = await show("plug-power-flow", { devices: config().devices }, hassWith(states(), rows));
  flow.shadowRoot.getElementById("zone").getBoundingClientRect = () => ({ width: 400, height: 400 });
  const plug = flow.shadowRoot.getElementById("d0");
  plug.setPointerCapture = () => {};
  const send = (type, x, y) => plug.dispatchEvent(new window.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
  const before = JSON.stringify(flow._places), stored = localStorage.getItem(flow._store);
  send("pointerdown", 100, 100); send("pointermove", 100, 140); send("pointercancel", 100, 140);
  assert.equal(JSON.stringify(flow._places), before);
  assert.equal(localStorage.getItem(flow._store), stored);
  send("pointerdown", 100, 100); send("pointermove", 140, 100); send("pointerup", 140, 100);
  assert.notEqual(JSON.stringify(flow._places), before);
  assert.notEqual(localStorage.getItem(flow._store), stored);
  localStorage.removeItem(flow._store);
  assert.match(flow.shadowRoot.innerHTML, /touch-action:pan-y/);
});

test("table: Space opens a row like Enter", async () => {
  const table = await show("plug-energy-table", config(), hassWith(states(), rows));
  const row = table.shadowRoot.querySelector(".row");
  let opened = 0;
  table.addEventListener("hass-more-info", () => opened++);
  for (const key of ["Enter", " ", "a"]) row.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
  assert.equal(opened, 2);
});

test("the visual editor offers every documented option", () => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8"), offered = new Set();
  for (const type of ["plug-energy-table", "plug-power-graph", "plug-power-flow"]) {
    const card = customElements.get(type), { schema, computeLabel, assertConfig } = card.getConfigForm();
    for (const field of schema) {
      assert.ok(computeLabel(field));
      [field.name, ...Object.keys(field.selector.object?.fields ?? {})].forEach((name) => offered.add(name));
    }
    assert.doesNotThrow(() => assertConfig(card.getStubConfig(hassWith(states()))));
    for (const c of [{ price: 0.21 }, { subscription: 10 }, { entities: "sensor.a_power" }, { devices: [{ name: "A", power: ["sensor.a", "sensor.b"] }] }])
      assert.throws(() => assertConfig(c), /YAML/);
  }
  const tables = readme.split("| Option |").slice(1).map((part) => part.split("\n\n")[0]).join("\n");
  const documented = [...tables.matchAll(/^\|([^|]+)\|/gm)].flatMap((row) => [...row[1].matchAll(/`(\w+)`/g)].map((m) => m[1]));
  assert.deepEqual([...offered].sort(), [...new Set([...documented, "entities", "hours"])].sort());
});
