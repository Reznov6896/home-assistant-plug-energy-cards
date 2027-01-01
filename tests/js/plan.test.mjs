import assert from "node:assert/strict";
import { test } from "node:test";
import { cards as file, hassWith, sensor, settle, show, text, HOUR } from "./setup.mjs";

const entity = (key, entity_id = key) => ({ platform: "plug_energy_cards", translation_key: key, entity_id, name: key });
const NUMBERS = ["price_base", "price_peak", "price_off_peak", ...["blue", "white", "red"].flatMap((c) => [`price_tempo_${c}_off_peak`, `price_tempo_${c}_peak`]), "subscription"];

// a home with the integration, in the state its entities have
function home({ plan = "tempo", price_source = "official", colour = "red", rows } = {}) {
  const select = (state, options) => ({ state, attributes: { options } });
  const states = {
    "sensor.renamed_price": sensor(0.7295, "EUR/kWh", { period: "peak", colour }),
    "select.price_source": select(price_source, ["official", "manual"]),
    "select.plan": select(plan, ["base", "off_peak", "tempo"]),
    "select.contract_power": select("6", ["3", "6"]),
    "select.tempo_today": select(colour, ["blue", "white", "red"]),
    "select.tempo_tomorrow": select("unknown", ["blue", "white", "red"]),
    "text.off_peak_hours": { state: "22:00-06:00", attributes: {} },
    "text.off_peak_hours_summer": { state: "", attributes: {} },
    "sensor.status": { state: "official", attributes: {} },
  };
  for (const n of NUMBERS) states[`number.${n}`] = sensor(0.5, n === "subscription" ? "EUR" : "EUR/kWh", { editable: price_source === "manual" });
  const entities = Object.fromEntries(Object.keys(states).map((id) => [id, entity(id === "sensor.renamed_price" ? "price" : id.split(".")[1], id)]));
  const hass = { ...hassWith(states, rows), entities, devices: {} };
  hass.sent = [];
  hass.callService = async (...call) => { hass.sent.push(call); };
  return hass;
}
const lines = (card) => [...card.shadowRoot.querySelectorAll(".line label")].map((e) => e.htmlFor);
const openPlan = async (hass) => {
  localStorage.clear();
  const card = await show("plug-electricity-plan", {}, hass);
  assert.equal(card.shadowRoot.getElementById("lines").hidden, true);
  card.shadowRoot.getElementById("head").click();
  return card;
};

test("the closed menu shows the price, the period and the colour of the day", async () => {
  const card = await openPlan(home());
  assert.equal(text(card, "now"), "€0.7295/kWh · peak · red day");
});

test("the menu only shows what goes with the plan", async () => {
  assert.deepEqual(lines(await openPlan(home())), ["price_source", "plan", "contract_power",
    ...["blue", "white", "red"].flatMap((c) => [`price_tempo_${c}_off_peak`, `price_tempo_${c}_peak`]), "subscription", "tempo_today", "tempo_tomorrow", "status"]);
  assert.deepEqual(lines(await openPlan(home({ plan: "off_peak", price_source: "manual" }))),
    ["price_source", "plan", "price_peak", "price_off_peak", "subscription", "off_peak_hours", "off_peak_hours_summer", "status"]);
});

test("official prices can be read, typed ones changed", async () => {
  const official = await openPlan(home({ plan: "base" })), typed = await openPlan(home({ plan: "base", price_source: "manual" }));
  assert.equal(official.shadowRoot.getElementById("price_base"), null);
  assert.equal(official.shadowRoot.querySelector("[data-value='number.price_base']").textContent, "€0.50/kWh");
  assert.equal(typed.shadowRoot.getElementById("price_base").value, "0.5");
});

test("a change goes to its entity", async () => {
  const hass = home({ plan: "off_peak", price_source: "manual" }), card = await openPlan(hass);
  const change = (id, value) => {
    const field = card.shadowRoot.getElementById(id);
    field.value = value;
    field.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  change("plan", "base"); change("price_peak", "0.21"); change("off_peak_hours", "01:00-07:00"); change("price_off_peak", "");
  assert.deepEqual(hass.sent, [
    ["select", "select_option", { entity_id: "select.plan", option: "base" }],
    ["number", "set_value", { entity_id: "number.price_peak", value: 0.21 }],
    ["text", "set_value", { entity_id: "text.off_peak_hours", value: "01:00-07:00" }],
  ]);
  assert.equal(card.shadowRoot.getElementById("price_off_peak").value, "0.5");
});

test("a refused value goes back to the old one", async () => {
  const hass = home({ plan: "off_peak", price_source: "manual" }), card = await openPlan(hass), field = card.shadowRoot.getElementById("off_peak_hours");
  hass.callService = () => Promise.reject(new Error("refused"));
  field.value = "2am";
  field.dispatchEvent(new window.Event("change", { bubbles: true }));
  await settle();
  assert.equal(field.value, "22:00-06:00");
});

test("the table counts with the plan when it has no price of its own", async () => {
  const start = (msg) => Math.max(Date.parse(msg.start_time), Math.floor(Date.now() / HOUR - 3) * HOUR);
  const rows = (msg, id) => (msg.period === "hour" ? [{ start: start(msg), change: 2, mean: id.includes("price") ? 0.25 : null }] : []);
  const devices = [{ name: "Desk", power: "sensor.power", energy: "sensor.energy" }];
  const hass = home({ rows });
  Object.assign(hass.states, { "sensor.power": sensor(10, "W"), "sensor.energy": sensor(100, "kWh") });
  assert.equal(text(await show("plug-energy-table", { devices }, hass), "sum"), "€0.50");
  assert.equal(text(await show("plug-energy-table", { devices, price: 1 }, hass), "sum"), "€2.00");
  assert.equal(text(await show("plug-energy-table", { devices, price: false }, hass), "sum"), "2.00 kWh");
});

test("official prices are in euros, whatever the currency of Home Assistant", async () => {
  const start = (msg) => Math.max(Date.parse(msg.start_time), Math.floor(Date.now() / HOUR - 3) * HOUR);
  const rows = (msg, id) => (msg.period === "hour" ? [{ start: start(msg), change: 2, mean: id.includes("price") ? 0.25 : null }] : []);
  const devices = [{ name: "Desk", power: "sensor.power", energy: "sensor.energy" }];
  const swiss = (price_source, unit) => {
    const hass = home({ plan: "base", price_source, rows });
    hass.config = { currency: "CHF" };
    Object.assign(hass.states, { "sensor.power": sensor(10, "W"), "sensor.energy": sensor(100, "kWh"), "sensor.my_price": sensor(0.25, "CHF/kWh") });
    hass.states["sensor.renamed_price"].attributes.unit_of_measurement = unit;
    return hass;
  };
  const sum = async (hass, config = {}) => text(await show("plug-energy-table", { devices, ...config }, hass), "sum").replace(/\s/g, " ");
  const official = swiss("official", "EUR/kWh"), typed = swiss("manual", "CHF/kWh"), menu = await openPlan(official);
  assert.equal(text(menu, "now"), "€0.7295/kWh · peak · red day");
  assert.equal(menu.shadowRoot.querySelector("[data-value='number.price_base']").textContent, "€0.50/kWh");
  assert.equal(menu.shadowRoot.querySelector("[data-value='number.subscription']").textContent, "€0.50");
  assert.equal(await sum(official), "€0.50");
  assert.equal(await sum(official, { price: "sensor.renamed_price" }), "€0.50");
  // a price of the user stays in the currency of Home Assistant, and the option wins
  assert.equal(await sum(official, { price: "sensor.my_price" }), "CHF 0.50");
  assert.equal(await sum(official, { price: 1 }), "CHF 2.00");
  assert.equal(await sum(official, { currency: "USD" }), "$0.50");
  assert.equal(await sum(typed), "CHF 0.50");
  assert.match(text(await openPlan(typed), "now"), /^CHF\s0\.7295\/kWh/);
});

test("a plug is switched by Home Assistant, after a question", async () => {
  const hass = hassWith({ "switch.desk": { state: "on", attributes: {} }, "sensor.power": sensor(42, "W") });
  const card = await show("plug-switches", { switches: [{ name: "Desk", switch: "switch.desk", power: "sensor.power" }] }, hass);
  assert.deepEqual([text(card, "state0"), text(card, "w0")], ["On", "42 W"]);
  assert.match(card.shadowRoot.getElementById("s0").getAttribute("style"), /--blue-color/);
  let sent;
  card.addEventListener("hass-action", (ev) => { sent = ev.detail; });
  card.shadowRoot.getElementById("s0").click();
  assert.equal(sent.config.entity, "switch.desk");
  assert.equal(sent.config.tap_action.action, "toggle");
  assert.match(sent.config.tap_action.confirmation.text, /^Turn off Desk\?/);
});

function plugs(hass) {
  const add = (device, id, state) => { hass.states[id] = state; hass.entities[id] = { platform: "zha", entity_id: id, device_id: device }; };
  for (const name of ["tv", "desk"]) {
    hass.devices[name] = { name };
    add(name, `switch.${name}`, { state: "on", attributes: {} });
    add(name, `sensor.${name}_power`, sensor(10, "W", { device_class: "power" }));
    add(name, `sensor.${name}_day`, sensor(1, "kWh", { device_class: "energy", state_class: "total_increasing" }));
    add(name, `sensor.${name}_energy_sum`, sensor(1, "kWh", { device_class: "energy", state_class: "total_increasing" }));
  }
  hass.devices.meter = { name: "meter" };
  add("meter", "sensor.meter_power", sensor(900, "W", { device_class: "power" }));
  return hass;
}
const page = (hass, picked = [], look = {}) => {
  hass.callWS = async () => ({ devices: picked, ...look });
  return customElements.get("ll-strategy-dashboard-plug-energy").generate({}, hass);
};

test("the page finds the plugs by itself", async () => {
  const { views: [view] } = await page(plugs(home())), cards = view.sections.map((s) => s.cards.map((c) => c.type));
  assert.deepEqual(cards, [["custom:plug-energy-table"], ["custom:plug-switches", "custom:plug-electricity-plan"], ["custom:plug-power-graph"]]);
  assert.deepEqual(view.sections[0].cards[0].devices, [
    { name: "desk", icon: "mdi:desktop-tower-monitor", power: "sensor.desk_power", energy: "sensor.desk_energy_sum" }, { name: "tv", icon: "mdi:television", power: "sensor.tv_power", energy: "sensor.tv_energy_sum" }]);
});

test("the page follows the plugs picked in the settings, a meter without a switch too", async () => {
  const { views: [view] } = await page(plugs(home()), ["tv", "meter"]);
  assert.deepEqual(view.sections[0].cards[0].devices.map((d) => d.name), ["tv", "meter"]);
  assert.deepEqual(view.sections[1].cards[0].switches.map((s) => s.name), ["tv"]);
});

test("the page is black unless the settings say otherwise, a tab leaves the bar above alone", async () => {
  const looks = (view) => view.sections.flatMap((s) => s.cards.map((c) => c.look)), black = (await page(plugs(home()))).views[0];
  assert.deepEqual([...new Set(looks(black)), black.background, black.sections[0].cards[0].top_bar], ["black", "#000000", true]);
  const themed = (await page(plugs(home()), [], { black: false })).views[0];
  assert.deepEqual([...new Set(looks(themed)), themed.background, themed.sections[0].cards[0].top_bar], [undefined, undefined, undefined]);
  const hass = plugs(home());
  hass.callWS = async () => ({ devices: [] });
  const tab = await customElements.get("ll-strategy-view-plug-energy").generate({}, hass);
  assert.deepEqual([tab.background, tab.sections[0].cards[0].top_bar], ["#000000", undefined]);
});

test("icons and appliances: the settings first, then the icon of the switch, then the name", async () => {
  const hass = plugs(home());
  hass.entities["switch.desk"].icon = "mdi:lamp";
  const devices = async (details) => (await page(hass, [], { details })).views[0].sections[0].cards[0].devices.map(({ icon, details: text }) => [icon, text]);
  assert.deepEqual(await devices({}), [["mdi:lamp", undefined], ["mdi:television", undefined]]);
  assert.deepEqual(await devices({ desk: { icon: "mdi:desk", details: "PC, monitor" }, tv: { details: "TV" } }), [["mdi:desk", "PC, monitor"], ["mdi:television", "TV"]]);
  assert.deepEqual(await devices({ tv: { icon: "", details: "TV" } }), await devices({ tv: { details: "TV" } }));   // an icon left empty is no icon
  for (const [name, icon] of [["Water heater", "mdi:water-boiler"], ["Lave-vaisselle", "mdi:dishwasher"], ["Sèche-linge", "mdi:tumble-dryer"], ["Prise TV salon", "mdi:television"],
    ["Plug four", undefined], ["Packet", undefined], ["Activity", undefined], ["Kitchen", undefined]]) assert.equal(file.iconFor(name), icon, name);
});

test("no plug and no plan: one sentence, no broken card", async () => {
  const { views: [view] } = await page(hassWith({}));
  assert.deepEqual(view.sections.map((s) => s.cards.map((c) => c.type)), [["markdown"], []]);
});

// Tempo colour picked at 22:30: the recorder had no price from 6:00 on, the integration wrote the hours afterwards
test("today counts the hours whose price was written afterwards", async (t) => {
  const now = Date.UTC(2026, 11, 29, 22, 30);
  t.mock.timers.enable({ apis: ["Date"], now });
  const at = now - 2.5 * HOUR;   // 20:00, a peak hour
  const rows = (msg, id) => {
    if (id === "sensor.price") return msg.period === "hour" ? [{ start: at, mean: 0.7 }] : [];
    return msg.period === "hour" ? [{ start: at, change: 2 }] : [{ start: at + 5 * 60e3, change: 2 }];
  };
  const hass = { ...hassWith({ "sensor.power": sensor(10, "W"), "sensor.energy": sensor(5, "kWh"), "sensor.price": sensor(0.1, "EUR/kWh") }, rows) };
  hass.config.time_zone = "UTC";
  const card = await show("plug-energy-table", { price: "sensor.price", devices: [{ name: "A", power: "sensor.power", energy: "sensor.energy" }] }, hass);
  assert.match(card.shadowRoot.getElementById("today").textContent + card.shadowRoot.textContent, /€1\.40/);
  assert.doesNotMatch(card.shadowRoot.textContent, /€0\.20/);
});

// a Tempo colour picked wrong at first: the 5-minute rows keep the old price
test("today follows a price that was put right afterwards", async (t) => {
  const now = Date.UTC(2026, 11, 29, 22, 30);
  t.mock.timers.enable({ apis: ["Date"], now });
  const at = now - 2.5 * HOUR;
  const rows = (msg, id) => {
    if (id === "sensor.price") return [{ start: at, mean: msg.period === "hour" ? 0.7 : 0.1 }];
    return [{ start: at, change: 2 }];
  };
  const hass = { ...hassWith({ "sensor.power": sensor(10, "W"), "sensor.energy": sensor(5, "kWh"), "sensor.price": sensor(0.1, "EUR/kWh") }, rows) };
  hass.config.time_zone = "UTC";
  const card = await show("plug-energy-table", { price: "sensor.price", devices: [{ name: "A", power: "sensor.power", energy: "sensor.energy" }] }, hass);
  assert.match(card.shadowRoot.textContent, /€1\.40/);
  assert.doesNotMatch(card.shadowRoot.textContent, /€0\.20/);
});

test("the closed menu says why there is no price", async () => {
  const hass = home({ plan: "off_peak" });
  hass.states["sensor.renamed_price"] = { state: "unavailable", attributes: {} };
  hass.states["sensor.status"] = { state: "no_hours", attributes: {} };
  hass.formatEntityState = (s, state) => (state === "no_hours" ? "Hours missing, fill them in" : state);
  assert.equal(text(await openPlan(hass), "now"), "Hours missing, fill them in");
});
