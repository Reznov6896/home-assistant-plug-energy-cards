// A fake Home Assistant with invented plugs, for the demo page and its screenshots. No real data.
const HOUR = 3600e3;

const PLUGS = {
  desk: { base: 65, extra: 85, on: (h) => h >= 9 && h < 23 },
  tv: { base: 4, extra: 118, on: (h) => h >= 19 && h < 23 },
  fridge: { base: 2, extra: 78, on: (h) => (h * 60) % 50 < 18 },
  washer: { base: 1, extra: 640, on: (h, d) => d % 3 === 0 && h >= 14 && h < 15.5 },
  kettle: { base: 0, extra: 1900, on: (h) => [7.5, 16].some((t) => h >= t && h < t + 0.07) },
  server: { base: 31, extra: 9, on: (h) => h >= 3 && h < 5 },
};
const wattsAt = (plug, t) => {
  const d = new Date(t), h = d.getHours() + d.getMinutes() / 60, p = PLUGS[plug];
  return p.base + (p.on(h, d.getDate()) ? p.extra * (0.92 + 0.08 * Math.sin(t / 7e5)) : 0);
};
const priceAt = (t) => { const h = new Date(t).getHours(); return h >= 23 || h < 7 ? 0.17 : 0.22; };
const plugOf = (id) => /^sensor\.(\w+)_plug_/.exec(id)?.[1];

function meanWatts(plug, a, b) {
  const n = 12;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += wattsAt(plug, a + ((i + 0.5) * (b - a)) / n);
  return sum / n;
}
const nextMonth = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(); };

export function fakeHass({ now = Date.now(), language = "en", currency = "EUR" } = {}) {
  const first = new Date(new Date(now).getFullYear(), new Date(now).getMonth() - 2, 1).getTime();
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const kwh = (plug, a, b) => (meanWatts(plug, a, b) * (b - a)) / HOUR / 1000;
  const states = {
    "sensor.electricity_price": { state: String(priceAt(now)), attributes: { unit_of_measurement: `${currency}/kWh` } },
    "input_number.monthly_subscription": { state: "12.5", attributes: {} },
  };
  for (const plug of Object.keys(PLUGS)) {
    let today = 0;
    for (let t = midnight; t < now; t += 5 * 60e3) today += kwh(plug, t, Math.min(now, t + 5 * 60e3));
    const attributes = (unit, device_class) => ({ unit_of_measurement: unit, device_class });
    states[`sensor.${plug}_plug_power`] = { state: wattsAt(plug, now).toFixed(1), attributes: attributes("W", "power") };
    states[`sensor.${plug}_plug_energy_today`] = { state: today.toFixed(3), attributes: attributes("kWh", "energy") };
    states[`sensor.${plug}_plug_energy`] = { state: "100", attributes: attributes("kWh", "energy") };
  }
  const callWS = async (msg) => {
    const from = Math.max(first, Date.parse(msg.start_time)), to = Math.min(now, msg.end_time ? Date.parse(msg.end_time) : now), out = {};
    if (msg.type === "history/history_during_period") {
      for (const id of msg.entity_ids) {
        out[id] = [];
        for (let t = from; t < to; t += 60e3) out[id].push({ s: wattsAt(plugOf(id), t).toFixed(1), lu: t / 1000 });
      }
      return out;
    }
    const step = { "5minute": 5 * 60e3, hour: HOUR }[msg.period];
    for (const id of msg.statistic_ids) {
      out[id] = [];
      for (let t = from; t < to;) {
        const end = step ? t + step : nextMonth(t);
        if (!step) {
          let change = 0;
          for (let h = t; h < Math.min(end, now); h += HOUR) change += kwh(plugOf(id), h, Math.min(h + HOUR, now));
          out[id].push({ start: t, end, change });
          t = end;
          continue;
        }
        if (end > now) break;
        const row = { start: t, end };
        if (msg.types[0] === "mean") row.mean = id.includes("price") ? priceAt(t) : meanWatts(plugOf(id), t, end);
        else row.change = kwh(plugOf(id), t, end);
        out[id].push(row);
        t = end;
      }
    }
    return out;
  };
  return { states, callWS, language, config: { currency }, locale: { language, number_format: "language", time_format: "language" } };
}

const sensors = (plug) => ({ power: `sensor.${plug}_plug_power`, energy_today: `sensor.${plug}_plug_energy_today`, energy: `sensor.${plug}_plug_energy` });
export const devices = [
  { name: "Desk", icon: "mdi:desktop-tower-monitor", details: "PC, monitor, router", ...sensors("desk") },
  { name: "TV corner", icon: "mdi:television", details: "TV, soundbar, console", ...sensors("tv") },
  { name: "Fridge", icon: "mdi:fridge", ...sensors("fridge") },
  { name: "Washing machine", icon: "mdi:washing-machine", ...sensors("washer") },
  { name: "Kettle", icon: "mdi:kettle", ...sensors("kettle") },
  { name: "Server", icon: "mdi:nas", details: "NAS, switch", ...sensors("server") },
];
export const cards = {
  "plug-energy-table": { title: "Smart plugs", price: "sensor.electricity_price", subscription: "input_number.monthly_subscription", devices },
  "plug-power-graph": { title: "Power", entities: devices.map((d) => d.power), hours: 24 },
  "plug-power-flow": { title: "Power", devices },
};
