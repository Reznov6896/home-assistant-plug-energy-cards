/* plug-energy-cards: dashboard cards for smart plugs that report power and energy, loaded by the integration.
 *   custom:plug-energy-table  one row per plug: power now, today, this month, cost
 *   custom:plug-power-graph   power over 6 h, 24 h, 7 d or 30 d, summed over the sensors you list
 *   custom:plug-power-flow    the total in the middle, the plugs around it
 *   custom:plug-switches      one button per plug
 *   custom:plug-electricity-plan   the plan: prices, hours, Tempo colours
 * And a dashboard made of them, strategy custom:plug-energy. MIT licence. */

const VERSION = "2.0.0";
const HOUR = 3600e3;
const REFRESH = 5 * 60e3, RETRY = 30e3;   // statistics are read every 5 minutes, 30 s after a failure

const TEXT = {
  en: {
    energy: "Energy", power: "Power", now: "Now", today: "Today", month: "This month", thisMonth: "this month", share: "share of the month",
    prev: "Previous month", next: "Next month", loading: "loading…", noStats: "statistics unavailable", noHistory: "history unavailable",
    noData: "no data", notEnough: "not enough history yet", active: (a, n) => `${a} of ${n} active`,
    withFee: (fee, sum) => `+ ${fee} subscription = ${sum}`, priceNow: (p) => `now ${p}`, dots: "faster dots = more power", dayOf: (c) => `${c} day`,
    pricePaid: (p) => `average price paid ${p}`, noPrice: "price unavailable", lastPrice: (p) => `price unavailable, last one used ${p}`,
    estimated: "no recorded price for part of this month, current price used",
    average: (range, v) => `${range} average ${v}`, peak: (v) => ({ 5: `5 min peak ${v}`, 15: `15 min peak ${v}`, 60: `hourly peak ${v}` }), versus: (p) => `${p} vs average`,
    reset: "Reset layout", h: "h", d: "d",
    on: "On", off: "Off", unavailable: "Unavailable", turnOn: (n) => `Turn on ${n}?`, turnOff: (n) => `Turn off ${n}? Everything plugged into it loses power.`,
    page: "Consumption", plugs: "Smart plugs", noPlugs: "No smart plug found. The page lists the devices that have a switch and a power sensor. Pick others in the settings of the Plug energy cards integration.",
    plan: "My plan", noPlan: "Set a price in the settings of the Plug energy cards integration.",
  },
  fr: {
    energy: "Énergie", power: "Puissance", now: "En ce moment", today: "Aujourd'hui", month: "Ce mois-ci", thisMonth: "ce mois-ci", share: "part du mois",
    prev: "Mois précédent", next: "Mois suivant", loading: "chargement…", noStats: "statistiques indisponibles", noHistory: "historique indisponible",
    noData: "aucune mesure", notEnough: "pas encore assez d'historique", active: (a, n) => `${a} active${a > 1 ? "s" : ""} sur ${n}`,
    withFee: (fee, sum) => `+ ${fee} d'abonnement = ${sum}`, priceNow: (p) => `en ce moment ${p}`, dots: "vitesse des points = puissance", dayOf: (c) => `jour ${c}`,
    pricePaid: (p) => `prix moyen payé ${p}`, noPrice: "prix indisponible", lastPrice: (p) => `prix indisponible, dernier connu ${p}`,
    estimated: "prix non enregistré pour une partie du mois, prix actuel utilisé",
    average: (range, v) => `moyenne ${range} : ${v}`, peak: (v) => ({ 5: `pic sur 5 min ${v}`, 15: `pic sur 15 min ${v}`, 60: `pic horaire ${v}` }), versus: (p) => `${p} vs moyenne`,
    reset: "Remettre en place", h: "h", d: "j",
    on: "Activée", off: "Coupée", unavailable: "Indisponible", turnOn: (n) => `Allumer ${n} ?`, turnOff: (n) => `Couper ${n} ? Tout ce qui est branché dessus perd le courant.`,
    page: "Consommation", plugs: "Prises connectées", noPlugs: "Aucune prise trouvée. La page montre les appareils qui ont un interrupteur et un capteur de puissance. D'autres se choisissent dans les réglages de l'intégration Plug energy cards.",
    plan: "Mon abonnement", noPlan: "Le prix se règle dans l'intégration Plug energy cards.",
  },
};

const list = (x) => (Array.isArray(x) ? x : x ? [x] : []);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const ms = (t) => (typeof t === "number" ? t : Date.parse(t));

/* ---------- days and months, in the time zone of Home Assistant ----------
 * Its daily counters and monthly statistics change over there, whatever the time zone of the browser. */

const zoneOf = (hass) => {
  const zone = hass.config?.time_zone;
  try { formatter(Intl.DateTimeFormat, "en-US", { timeZone: zone }); return zone; } catch { return undefined; }   // a zone this browser doesn't know
};
// the date and time a clock shows in that zone, as if it were UTC
function wallClock(t, timeZone) {
  const parts = formatter(Intl.DateTimeFormat, "en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(t);
  const [y, mo, d, h, mi, s] = ["year", "month", "day", "hour", "minute", "second"].map((type) => Number(parts.find((p) => p.type === type).value));
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}
function midnightIn(timeZone, year, month, day) {
  const wall = Date.UTC(year, month, day);
  let t = wall;
  for (let i = 0; i < 2; i++) t = wall - (wallClock(t, timeZone) - t);   // twice: the clocks may change in between
  return new Date(t);
}
export function monthStart(hass, offset, now = Date.now()) {
  const zone = zoneOf(hass), d = wallClock(now, zone);
  return midnightIn(zone, d.getUTCFullYear(), d.getUTCMonth() + offset, 1);
}
export function dayStart(hass, now = Date.now()) {
  const zone = zoneOf(hass), d = wallClock(now, zone);
  return midnightIn(zone, d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/* ---------- units, states ---------- */

const POWER_TO_W = { mW: 1e-3, W: 1, kW: 1e3, MW: 1e6 };
const ENERGY_TO_KWH = { Wh: 1e-3, kWh: 1, MWh: 1e3, GWh: 1e6 };
const unitOf = (hass, id) => hass.states[id]?.attributes.unit_of_measurement;
const powerFactor = (hass, id) => POWER_TO_W[unitOf(hass, id)] ?? 1;
const energyFactor = (hass, id) => ENERGY_TO_KWH[unitOf(hass, id)] ?? 1;
// a price is "currency per energy unit": bring EUR/MWh, EUR/Wh or ct/kWh back to EUR/kWh
const CENTS = ["ct", "cts", "c", "cent", "cents", "¢", "p", "öre", "øre"];
const priceFactor = (hass, id) => {
  const [money, energy] = String(unitOf(hass, id) ?? "").split("/").map((part) => part.trim());
  return (CENTS.includes(money.toLowerCase()) ? 0.01 : 1) / (ENERGY_TO_KWH[energy] ?? 1);
};

function stateNumber(hass, id) {
  const v = parseFloat(hass.states[id]?.state);
  return Number.isFinite(v) ? v : null;
}
// sum of the sensors that have a value, null when none has
function sumStates(hass, ids, factor) {
  let total = null;
  for (const id of ids) {
    const v = stateNumber(hass, id);
    if (v !== null) total = (total ?? 0) + v * factor(hass, id);
  }
  return total;
}
// a price or a fee is an entity ID or a plain number, sometimes written in quotes
const fixedNumber = (v) => (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v);
const priceNow = (hass, p) => {
  if (typeof p === "number") return p;
  const v = p ? stateNumber(hass, p) : null;
  return v === null ? null : v * priceFactor(hass, p);
};

/* ---------- the electricity plan of the integration ---------- */

const plans = new WeakMap();   // hass.entities is a new object only when an entity is added, removed or renamed
// its entities by key (price, subscription, plan, off_peak_hours…), whatever the user renamed them to
function planEntities(hass) {
  const all = hass.entities;
  if (!all) return {};
  if (!plans.has(all)) {
    plans.set(all, Object.fromEntries(Object.values(all).filter((e) => e.platform === "plug_energy_cards")
      .map((e) => [e.translation_key, e.entity_id])));
  }
  return plans.get(all);
}
// the official prices are in euros, whatever the currency of Home Assistant: the unit of the plan's price says so
function planCurrency(hass) {
  const code = String(unitOf(hass, planEntities(hass).price) ?? "").split("/")[0];
  return /^[A-Z]{3}$/.test(code) ? code : undefined;
}

// what the price stands for right now: peak, off-peak…, and with Tempo the colour of the day
function periodOf(hass, price, text) {
  const state = hass.states[price], { period, colour } = state?.attributes ?? {};
  if (price !== planEntities(hass).price) return [];
  const say = (key, value) => (hass.formatEntityAttributeValue ? hass.formatEntityAttributeValue(state, key, value) : value);
  return [period && say("period", period), colour && text.dayOf(say("colour", colour).toLowerCase())].filter(Boolean);
}

/* ---------- number and date formats, from the user's Home Assistant profile ---------- */

const formatters = new Map();   // building an Intl formatter is slow, and the cards update on every state change
function formatter(Type, locale, options) {
  const key = Type.name + locale + JSON.stringify(options);
  if (!formatters.has(key)) formatters.set(key, new Type(locale, options));
  return formatters.get(key);
}

const NUMBER_LOCALES = { comma_decimal: "en-US", decimal_comma: "de", space_comma: "fr", quote_decimal: "de-CH", none: "en-US" };

function formats(hass, currencyOption) {
  const loc = hass.locale ?? {};
  const lang = loc.language ?? hass.language ?? "en";
  const text = TEXT[lang.split("-")[0]] ?? TEXT.en;
  const numLang = loc.number_format === "system" ? undefined : NUMBER_LOCALES[loc.number_format] ?? lang;
  const num = (v, min, max = min) => formatter(Intl.NumberFormat, numLang,
    { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: loc.number_format !== "none" }).format(v);
  const currency = currencyOption ?? hass.config?.currency ?? "EUR";
  const money = (v, min, max = min) => formatter(Intl.NumberFormat, numLang,
    { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: min, maximumFractionDigits: max }).format(v);
  const timeLang = loc.time_format === "system" ? undefined : lang;
  const hour12 = loc.time_format === "12" ? true : loc.time_format === "24" ? false : undefined;
  const zone = zoneOf(hass);
  const shown = loc.time_zone === "server" ? zone : undefined;   // times on the graph follow the profile
  const date = (d, o, l = lang, timeZone = shown) => formatter(Intl.DateTimeFormat, l, { ...o, timeZone }).format(d);
  return {
    text, num, currency,
    watts: (w) => (Math.abs(w) >= 1000 ? `${num(w / 1000, 2)} kW` : `${num(w, Math.abs(w) < 10 ? 1 : 0)} W`),
    kwh: (k) => `${num(k, k >= 100 ? 0 : k >= 10 ? 1 : 2)} kWh`,
    percent: (p, digits = 0) => formatter(Intl.NumberFormat, numLang, { style: "percent", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(p / 100),
    cost: (v) => money(v, 2),
    price: (v) => `${money(v, 2, 4)}/kWh`,
    monthName: (d) => date(d, { month: "long", year: "numeric" }, lang, zone),
    day: (d) => date(d, { day: "2-digit", month: "2-digit" }),
    time: (d) => date(d, { hour: "2-digit", minute: "2-digit", hour12 }, timeLang),
    hour: (d) => date(d, { hour: "2-digit", hour12 }, timeLang),
  };
}

/* ---------- calculations ---------- */

/* Adds up statistics rows ({start, change}) and what they cost.
 * prices: Map of row start (ms) -> price per kWh. current: used when a row has no recorded price (null = unknown).
 * kwh stays null without any row, cost is null as soon as one row has no price at all. */
export function addRows(rows, prices, current, { from = -Infinity, into } = {}) {
  const r = into ?? { kwh: null, cost: 0, estimated: false, end: -Infinity };
  for (const row of rows ?? []) {
    const start = ms(row.start);
    if (!Number.isFinite(row.change) || start < from) continue;
    const known = prices.get(start);
    const price = known ?? current;
    if (known === undefined) r.estimated = true;
    r.kwh = (r.kwh ?? 0) + row.change;
    r.cost = r.cost === null || price === null ? null : r.cost + row.change * price;
    r.end = Math.max(r.end, start);
  }
  return r;
}

/* Time-weighted mean of a history series ([[ms, value], …], NaN = unavailable) in n steps from t0.
 * A 2 kW kettle that ran 3 minutes counts for 3 minutes, whatever the step. null = nothing known in that step. */
export function stepMeans(series, t0, step, n) {
  const sum = new Array(n).fill(0), known = new Array(n).fill(0), end = t0 + n * step;
  series.forEach(([t, v], i) => {
    if (!Number.isFinite(v)) return;
    let a = Math.max(t, t0);
    const b = Math.min(series[i + 1]?.[0] ?? end, end);
    while (a < b) {
      const k = Math.floor((a - t0) / step), stop = Math.min(b, t0 + (k + 1) * step);
      sum[k] += v * (stop - a);
      known[k] += stop - a;
      a = stop;
    }
  });
  return sum.map((s, k) => (known[k] ? s / known[k] : null));
}

// round step for about 4 lines on the power axis: 1, 2, 2.5 or 5 x 10^n
export function axisStep(max) {
  const p = 10 ** Math.floor(Math.log10(max / 4));
  return [1, 2, 2.5, 5].map((m) => m * p).find((s) => s >= max / 4) ?? 10 * p;
}

// seconds for one dot to travel: 6 s at 1 W, about 1.2 s at 1 kW, 0 = stopped
const travelTime = (w) => ((w ?? 0) < 1 ? 0 : Math.max(0.9, Math.min(6, 6 - Math.log10(w) * 1.6)));

const statistics = (hass, start, end, ids, period, type) =>
  ids.length
    ? hass.callWS({
        type: "recorder/statistics_during_period", start_time: start.toISOString(), ...(end ? { end_time: end.toISOString() } : {}),
        statistic_ids: ids, period, types: [type], units: { energy: "kWh", power: "W" },
      })
    : Promise.resolve({});

/* One {kwh, cost, estimated} per device for a month (offset 0 = this one), from its statistics.
 * For this month, also the same from midnight to the last 5-minute statistic (today). ids: the energy sensors of each device. */
async function readMonth(hass, ids, offset, { price, price_history: priceId = typeof price === "string" ? price : undefined }) {
  const all = ids.flat();
  const prices = async (start, end, period) => {
    if (!priceId) return new Map();
    const rows = (await statistics(hass, start, end, [priceId], period, "mean").catch(() => ({})))[priceId] ?? [];
    const factor = priceFactor(hass, priceId);
    return new Map(rows.filter((r) => Number.isFinite(r.mean)).map((r) => [ms(r.start), r.mean * factor]));
  };
  const midnight = dayStart(hass), start = monthStart(hass, offset), end = monthStart(hass, offset + 1);
  // 5-minute rows first: an hour that gets compiled in between is then in the hourly rows, never counted twice
  const [five, fivePrices] = offset === 0
    ? await Promise.all([statistics(hass, midnight, null, all, "5minute", "change"), prices(midnight, null, "5minute")]) : [];
  const [hours, hourPrices] = await Promise.all([statistics(hass, start, end, all, "hour", "change"), prices(start, end, "hour")]);
  // a price sensor that is unavailable right now: the last recorded price
  const lastPrice = [...(hourPrices ?? []), ...(fivePrices ?? [])].reduce((a, b) => (b[0] >= a[0] ? b : a), [-Infinity, null])[1];
  const current = priceNow(hass, price) ?? lastPrice;
  const add = (sensors, rows, map, opt = {}) => sensors.reduce((into, id) => addRows(rows[id], map, current, { ...opt, into }), opt.into);
  const month = ids.map((sensors) => add(sensors, hours, hourPrices) ?? addRows([], hourPrices, current));
  if (offset !== 0) return { month };
  // hourly prices first: they can be written or put right afterwards, the 5-minute ones can't
  const pricesOfToday = { get: (t) => hourPrices.get(t - (t % HOUR)) ?? fivePrices.get(t) };
  // the running hour is not in the hourly rows yet
  const from = Math.max(start.getTime(), ...month.map((m) => m.end + HOUR));
  month.forEach((m, i) => add(ids[i], five, pricesOfToday, { from, into: m }));
  const today = ids.map((sensors) => {
    const r = add(sensors, five, pricesOfToday);
    // no 5-minute rows: the hourly ones since midnight, so the live counter isn't added on top of them
    return r?.kwh == null ? add(sensors, hours, hourPrices, { from: midnight.getTime() }) ?? addRows([], fivePrices, current) : r;
  });
  return { month, today, start: start.getTime(), date: midnight.getTime(), lastPrice };
}

/* Today per device. The live "energy_today" counter, when there is one, is ahead of the last 5-minute statistic:
 * the difference (rest) is charged at the current price and also added to the month. */
function todayRows(hass, devices, read, price) {
  const fresh = read !== null && read.date === dayStart(hass).getTime();
  return devices.map((d, i) => {
    const s = fresh ? read.today[i] : { kwh: null, cost: 0 };
    const live = sumStates(hass, list(d.energy_today), energyFactor);
    const rest = fresh && live !== null ? Math.max(0, live - (s.kwh ?? 0)) : 0;
    const kwh = live === null ? s.kwh : fresh ? Math.max(live, s.kwh ?? 0) : live;   // a counter created today starts late
    const cost = kwh === null || s.cost === null || (rest && price === null) ? null : s.cost + rest * (price ?? 0);
    return { kwh, cost: fresh ? cost : null, rest };
  });
}
// a month from readMonth, plus what the live counters add to the current one (today = null for a past month)
function monthRows(devices, month, today, price) {
  return devices.map((d, i) => {
    const m = Array.isArray(month) ? month[i] : null, rest = m && today && list(d.energy).length ? today[i].rest : 0;
    if (!m || (m.kwh === null && !rest)) return { kwh: null, cost: null };
    return { kwh: (m.kwh ?? 0) + rest, cost: m.cost === null || (rest && price === null) ? null : m.cost + rest * (price ?? 0), estimated: m.estimated };
  });
}

/* ---------- shared card parts ---------- */

// "look: black", the colours of the page whatever the theme of Home Assistant. Without it a card follows that theme.
const BLACK = `
  :host { color-scheme:dark; --primary-color:#4db6ac; --text-primary-color:#16181a; --primary-text-color:#e8eaed; --secondary-text-color:#9aa0a6;
    --primary-background-color:#000; --secondary-background-color:#1e2124; --card-background-color:#24272b; --ha-card-background:#24272b;
    --ha-card-border-radius:18px; --ha-card-border-width:0px; --ha-card-box-shadow:0 2px 10px 0 rgba(0,0,0,.35); --divider-color:rgba(255,255,255,.22);
    --state-icon-color:#cfd3d7; --disabled-text-color:#5f6368; --warning-color:#ffa726; --success-color:#66bb6a; --ha-heading-card-title-font-weight:700;
    --ha-color-form-background:#363636; --plug-field-line:#b1b1b1; --plug-field-label:rgba(255,255,255,.6);
    --blue-color:#42a5f5; --green-color:#66bb6a; --amber-color:#ffd54f; --orange-color:#ffa726; --pink-color:#f06292; --purple-color:#ba68c8; }
`;
const TOP_BAR = { "--app-header-background-color": "#000000", "--app-header-text-color": "#e8eaed" };

const STYLE = `
  :host { display:block; height:100%; }
  ha-card { padding:16px 18px; overflow:hidden; height:100%; box-sizing:border-box; display:flex; flex-direction:column; }
  .title { font-size:14px; font-weight:500; color:var(--primary-text-color); display:flex; align-items:center; gap:8px; }
  .title ha-icon { --mdc-icon-size:18px; color:var(--secondary-text-color); }
  .small { font-size:12px; color:var(--secondary-text-color); font-variant-numeric:tabular-nums; }
  .big { font-weight:300; font-variant-numeric:tabular-nums; color:var(--primary-text-color); line-height:1.2; }
  button { font:inherit; color:inherit; background:none; border:0; padding:0; margin:0; cursor:pointer; }
  [hidden] { display:none !important; }
`;

class PlugCard extends HTMLElement {
  set hass(hass) {
    this._hass = hass;
    this._usePlan?.();
    this._f = formats(hass, this._config.currency ?? (this._usesPlan?.() ? planCurrency(hass) : undefined));
    if (!this._built) { this._build(); this._built = true; }
    if (Date.now() - (this._loadedAt ?? 0) > REFRESH) { this._loadedAt = Date.now(); this._load(); }
    this._update();
  }
  _render(html) {
    this._root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    this._root.innerHTML = `${this._config.look === "black" ? `<style>${BLACK}</style>` : ""}${html}`;
  }
  // the page also darkens the bar above it, for as long as it is on screen
  connectedCallback() {
    if (this._config?.look !== "black" || !this._config.top_bar) return;
    let e = this;
    while (e && e.localName !== "hui-root") e = e.parentElement ?? e.getRootNode().host;
    this._bar = e;
    for (const [name, value] of Object.entries(TOP_BAR)) e?.style.setProperty(name, value);
  }
  disconnectedCallback() {
    for (const name of Object.keys(TOP_BAR)) this._bar?.style.removeProperty(name);
    this._bar = null;
  }
  _el(id) { return this._root.getElementById(id); }
  _moreInfo(entityId) {
    if (entityId) this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId } }));
  }
  _checkDevices(c, name) {
    if (!Array.isArray(c?.devices) || !c.devices.length) throw new Error(`${name}: "devices" is required`);
    for (const d of c.devices) if (!d?.name || !list(d.power).length) throw new Error(`${name}: every device needs a "name" and a "power" sensor`);
  }
}

const powerSensors = (hass) => Object.keys(hass.states)
  .filter((id) => id.startsWith("sensor.") && hass.states[id].attributes.device_class === "power");
const switchesOf = (hass) => findPlugs(hass).filter((p) => p.switch);
const stubDevices = (hass) => {
  const found = powerSensors(hass).slice(0, 4);
  return (found.length ? found : ["sensor.plug_power"]).map((id) => ({ name: hass.states[id]?.attributes.friendly_name ?? id, power: id }));
};

/* ---------- visual editor: Home Assistant builds the form from this ---------- */

const sensor = (device_class, multiple = false) => ({ entity: { multiple, filter: { domain: "sensor", ...(device_class ? { device_class } : {}) } } });
const OPTIONS = {
  title: ["Title", { text: {} }],
  icon: ["Icon", { icon: {} }],
  price: ["Price per kWh", { entity: { filter: { domain: ["sensor", "input_number"] } } }],
  price_history: ["Sensor with the recorded price, if it is another one", sensor()],
  subscription: ["Monthly fee", { entity: { filter: { domain: ["sensor", "input_number", "number"] } } }],
  confirm: ["Ask before switching", { boolean: {} }],
  look: ["Colours", { select: { mode: "dropdown", options: [{ value: "theme", label: "Those of your theme" }, { value: "black", label: "Black and turquoise" }] } }],
  currency: ["Currency code, if not the one of Home Assistant", { text: {} }],
  entities: ["Power sensors", sensor("power", true)],
  hours: ["Range on first load", { select: { mode: "dropdown", options: [[6, "6 h"], [24, "24 h"], [168, "7 days"], [720, "30 days"]].map(([v, label]) => ({ value: String(v), label })) } }],
  devices: ["Plugs", { object: { multiple: true, label_field: "name", description_field: "details", fields: {
    name: { label: "Name", required: true, selector: { text: {} } },
    power: { label: "Power", required: true, selector: sensor("power") },
    energy: { label: "Energy counter that only goes up (month and cost)", selector: sensor("energy") },
    energy_today: { label: "Daily energy counter", selector: sensor("energy") },
    icon: { label: "Icon", selector: { icon: {} } },
    details: { label: "Line of text under the name", selector: { text: {} } },
  } } }],
  switches: ["Plugs", { object: { multiple: true, label_field: "name", description_field: "switch", fields: {
    name: { label: "Name", required: true, selector: { text: {} } },
    switch: { label: "Switch", required: true, selector: { entity: { filter: { domain: ["switch", "light", "input_boolean"] } } } },
    power: { label: "Power", selector: sensor("power") },
    icon: { label: "Icon", selector: { icon: {} } },
    color: { label: "Colour of the ring", selector: { ui_color: {} } },
  } } }],
};
const form = (names, required) => ({
  schema: names.map((name) => ({ name, required: name === required, selector: OPTIONS[name][1] })),
  computeLabel: ({ name }) => OPTIONS[name][0],
  // what the form can't show stays in YAML, Home Assistant displays this message there
  assertConfig: (c) => {
    for (const k of ["price", "subscription"]) if (typeof fixedNumber(c[k]) === "number") throw new Error(`"${k}" is a fixed number, edit it in YAML`);
    if (typeof c.entities === "string") throw new Error('"entities" is not a list, edit it in YAML');
    for (const d of c.devices ?? []) if (Object.values(d).some(Array.isArray)) throw new Error(`"${d.name}" adds up several sensors, edit it in YAML`);
  },
});

/* ---------- plug-energy-table ---------- */

class PlugEnergyTable extends PlugCard {
  setConfig(c) {
    this._checkDevices(c, "plug-energy-table");
    try { formatter(Intl.NumberFormat, "en", { style: "currency", currency: c.currency ?? "EUR" }); } catch {
      throw new Error(`plug-energy-table: "currency" is a code like EUR, not "${c.currency}"`);
    }
    this._config = c = { ...c, price: fixedNumber(c.price), subscription: fixedNumber(c.subscription) };
    this._built = false; this._loadedAt = 0;
    this._offset = 0;          // 0 = this month, -1 = the one before
    this._months = {};         // start of the month -> one {kwh, cost, estimated} per device, or "error"
    this._read = null;         // last answer of readMonth for the current month
    this._first = null;        // first month with data, the back arrow stops there
    this._ids = c.devices.map((d) => list(d.energy));
    this._ownPrice = c.price !== undefined;
  }
  // without a price of its own, the table counts with the plan of the integration
  _usePlan() {
    const { price, subscription } = planEntities(this._hass);
    if (this._ownPrice || price === this._config.price) return;
    this._config = { ...this._config, price, subscription: this._config.subscription ?? subscription };
    this._loadedAt = 0;
  }
  _usesPlan() { return typeof this._config.price === "string" && this._config.price === planEntities(this._hass).price; }
  static getStubConfig(hass) { return { devices: stubDevices(hass) }; }
  static getConfigForm() { return form(["title", "icon", "price", "price_history", "subscription", "currency", "look", "devices"], "devices"); }
  getCardSize() { return 4 + this._config.devices.length; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }

  _key(offset) { return monthStart(this._hass, offset).toISOString(); }

  _build() {
    const c = this._config, t = this._f.text;
    this._layout = null; this._speeds = null;
    this._render(`<style>${STYLE}
      ha-card { container-type:inline-size; height:auto; }
      .nav { margin-left:auto; display:flex; align-items:center; gap:2px; font-weight:400; }
      .nav button { display:flex; padding:0 2px; border-radius:50%; }
      .nav button:disabled { opacity:.25; cursor:default; }
      .nav ha-icon { --mdc-icon-size:20px; color:inherit; }
      #month { font-size:13px; color:var(--secondary-text-color); min-width:112px; text-align:center; }
      .top { display:grid; grid-template-columns:repeat(3, 1fr); gap:12px; margin-top:10px; }
      .box { background:var(--secondary-background-color); border-radius:16px; padding:10px 14px; text-align:center;
             display:flex; flex-direction:column; justify-content:center; min-height:96px; box-sizing:border-box; }
      .box.live { flex-direction:row; align-items:center; gap:16px; }
      .big { font-size:28px; }
      .ring { position:relative; width:66px; height:66px; flex:none; }
      .ring svg { position:absolute; inset:0; width:100%; height:100%; }
      .ring circle { fill:none; stroke:var(--primary-color); stroke-width:3; stroke-dasharray:1.5 6.5; stroke-linecap:round;
                     transform-origin:50% 50%; animation:turn var(--time, 6s) linear infinite; }
      .ring.idle circle { animation:none; stroke:var(--secondary-text-color); stroke-opacity:.5; }
      .ring ha-icon { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); --mdc-icon-size:24px; color:var(--secondary-text-color); }
      @keyframes turn { to { transform:rotate(360deg); } }
      /* one grid for all the rows: the names take the width of the longest one, the bars the rest */
      .table { display:grid; grid-template-columns:26px fit-content(30%) 132px 104px minmax(0, 1fr) minmax(116px, max-content) minmax(72px, max-content); gap:0 12px; margin-top:12px; }
      .head, .row { display:grid; grid-column:1 / -1; grid-template-columns:subgrid;
                    grid-template-areas:"icon name now today bar energy cost" ". details details details details details details";
                    align-items:center; padding:5px 6px; }
      .head { padding-bottom:0; margin-bottom:2px; font-size:11px; color:var(--secondary-text-color); white-space:nowrap; }
      .head > span { min-width:0; text-align:right; }
      .head > .left { text-align:left; }
      #rows { display:contents; }
      .row { cursor:pointer; border-radius:10px; }
      .row:hover, .row:focus-visible { background:var(--secondary-background-color); }
      .row > ha-icon { grid-area:icon; --mdc-icon-size:18px; color:var(--secondary-text-color); }
      .row.active > ha-icon { color:var(--primary-color); }
      .name { grid-area:name; padding-right:2px; font-size:14px; color:var(--primary-text-color); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .now { grid-area:now; display:flex; align-items:center; justify-content:flex-end; gap:8px; }
      .watts { font-size:15px; font-variant-numeric:tabular-nums; color:var(--primary-text-color); min-width:64px; text-align:right; }
      .track { position:relative; width:48px; height:6px; overflow:hidden; flex:none; }
      .track i { position:absolute; top:1px; left:0; width:4px; height:4px; border-radius:50%; background:var(--primary-color); opacity:0;
                 animation:travel var(--time, 3s) linear infinite; }
      .track i:nth-child(2) { animation-delay:calc(var(--time, 3s) / -3); }
      .track i:nth-child(3) { animation-delay:calc(var(--time, 3s) * -2 / 3); }
      .track.idle i { animation:none; }
      @keyframes travel { 0% { transform:translateX(0); opacity:0; } 15%, 85% { opacity:1; } 100% { transform:translateX(44px); opacity:0; } }
      .today { grid-area:today; text-align:right; line-height:1.25; }
      .today span { display:block; white-space:nowrap; font-size:13px; color:var(--primary-text-color); font-variant-numeric:tabular-nums; }
      .today .small { font-size:11px; color:var(--secondary-text-color); }
      .bar { grid-area:bar; height:4px; border-radius:2px; background:var(--divider-color); overflow:hidden; }
      .bar i { display:block; height:100%; width:0; border-radius:2px; background:var(--primary-color); }
      .energy { grid-area:energy; text-align:right; font-size:11px; }
      .cost { grid-area:cost; text-align:right; font-size:15px; font-variant-numeric:tabular-nums; color:var(--primary-text-color); }
      .details { grid-area:details; font-size:11px; line-height:1.3; margin:-1px 0 2px; opacity:.85; }
      .foot { display:flex; justify-content:space-between; gap:12px; margin-top:6px; }
      @container (max-width: 760px) {
        .top { gap:8px; } .big { font-size:20px; } .box { padding:8px 6px; min-height:84px; }
        .box.live { flex-direction:column; gap:2px; } .ring { width:40px; height:40px; } .ring ha-icon { --mdc-icon-size:16px; }
        .table { display:block; margin-top:2px; } .head { display:none; }
        .row { grid-template-columns:20px 1fr auto auto; gap:2px 10px;
               grid-template-areas:"icon name name now" ". today energy cost" ". bar bar bar" ". details details details"; }
        .today { text-align:left; display:flex; flex-wrap:wrap; gap:0 6px; align-items:baseline; }
      }
      @media (prefers-reduced-motion: reduce) { .ring circle, .track i { animation:none; } }
    </style>
    <ha-card>
      <div class="title"><ha-icon icon="${esc(c.icon ?? "mdi:lightning-bolt")}"></ha-icon>${esc(c.title ?? t.energy)}
        <span class="nav"><button id="prev" title="${t.prev}" aria-label="${t.prev}"><ha-icon icon="mdi:chevron-left"></ha-icon></button><span id="month"></span>
        <button id="next" title="${t.next}" aria-label="${t.next}"><ha-icon icon="mdi:chevron-right"></ha-icon></button></span></div>
      <div class="top">
        <div class="box live"><div class="ring idle" id="ring"><svg viewBox="0 0 66 66"><circle cx="33" cy="33" r="29"/></svg><ha-icon icon="mdi:home"></ha-icon></div>
          <div><div class="small">${t.now}</div><div class="big" id="total">—</div><div class="small" id="count"></div></div></div>
        <div class="box"><div class="small">${t.today}</div><div class="big" id="today">—</div><div class="small" id="today2"></div></div>
        <div class="box"><div class="small" id="monthLabel"></div><div class="big" id="sum">—</div><div class="small" id="sum2"></div><div class="small" id="fee"></div></div>
      </div>
      <div class="table">
        <div class="head"><span></span><span></span><span>${t.now.toLowerCase()}</span><span>${t.today.toLowerCase()}</span><span class="left">${t.share}</span><span></span><span id="monthHead"></span></div>
        <div id="rows"></div>
      </div>
      <div class="small foot"><span id="foot"></span><span>${t.dots}</span></div>
    </ha-card>`);
    const open = (ev) => {
      const row = ev.target.closest(".row");
      if (row) this._moreInfo(list(c.devices[row.dataset.i].power)[0]);
    };
    this._el("rows").addEventListener("click", open);
    this._el("rows").addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(ev); } });
    this._el("prev").addEventListener("click", () => this._go(-1));
    this._el("next").addEventListener("click", () => this._go(1));
  }

  _go(step) {
    const offset = this._offset += step;   // the arrows are disabled at both ends
    this._update();
    if (!Array.isArray(this._months[this._key(offset)])) this._load(offset);   // not read yet, or failed
  }

  async _load(offset = 0) {
    const key = this._key(offset), hass = this._hass, devices = this._ids;
    try {
      if (!this._first) {
        const rows = await statistics(hass, new Date(2020, 0, 1), null, devices.flat(), "month", "change");
        if (devices !== this._ids) return;   // the card was edited meanwhile
        const starts = Object.values(rows).flat().map((r) => ms(r.start));
        if (starts.length) this._first = monthStart(hass, 0, Math.min(...starts));
      }
      const read = await readMonth(hass, devices, offset, this._config);
      if (devices !== this._ids) return;
      if (offset === 0) {
        // a new month: what was kept of the one that just ended stops at its last refresh
        if (this._read && this._read.start !== read.start) this._months = {};
        this._read = read;
      }
      this._months[key] = read.month;
    } catch {
      if (devices !== this._ids) return;
      this._months[key] ??= "error";
      if (offset === 0) this._loadedAt = Date.now() - REFRESH + RETRY;
    }
    this._layout = null;
    this._update();
    // the refresh reads the current month: read the month on screen too if it failed or was dropped
    if (offset === 0 && this._offset && !Array.isArray(this._months[this._key(this._offset)])) this._load(this._offset);
  }

  _update() {
    if (!this._root) return;
    const { _hass: hass, _config: c, _f: f, _offset: offset } = this, t = f.text, el = (id) => this._el(id);
    const set = (id, value) => { const e = el(id); if (e && e.textContent !== value) e.textContent = value; };
    const priced = Boolean(c.price), price = priceNow(hass, c.price), usable = price ?? this._read?.lastPrice ?? null, name = f.monthName(monthStart(hass, offset));
    const today = todayRows(hass, c.devices, this._read, usable);
    const stored = this._months[this._key(offset)], failed = stored === "error";
    const month = monthRows(c.devices, stored, offset === 0 ? today : null, usable);
    const total = (rows, k) => rows.reduce((a, r) => (r[k] === null ? a : (a ?? 0) + r[k]), null);
    const costKnown = (rows) => priced && rows.some((r) => r.kwh !== null) && rows.every((r) => r.kwh === null || r.cost !== null);

    const order = c.devices.map((_, i) => i).sort((a, b) => (month[b].kwh ?? -1) - (month[a].kwh ?? -1) || a - b);
    const layout = order.join();
    if (layout !== this._layout) {
      // rebuilt only when the order changes, so the animations don't restart on every state
      this._layout = layout; this._speeds = null;
      el("rows").innerHTML = order.map((i) => { const d = c.devices[i]; return `
        <div class="row" data-i="${i}" id="row${i}" role="button" tabindex="0"><ha-icon icon="${esc(d.icon ?? "mdi:power-plug")}"></ha-icon>
          <div class="name" title="${esc(d.name)}">${esc(d.name)}</div>
          <div class="now"><span class="track idle" id="track${i}"><i></i><i></i><i></i></span><span class="watts" id="watts${i}"></span></div>
          <div class="today"><span id="tk${i}"></span><span class="small" id="tc${i}"></span></div>
          <div class="bar"><i id="bar${i}"></i></div><div class="energy small" id="mk${i}"></div><div class="cost" id="mc${i}"></div>
          ${d.details ? `<div class="details small">${esc(d.details)}</div>` : ""}</div>`; }).join("");
    }

    const watts = c.devices.map((d) => sumStates(hass, list(d.power), powerFactor));
    const sum = total(month, "kwh"), max = Math.max(...month.map((m) => m.kwh ?? 0));
    c.devices.forEach((_, i) => {
      const m = month[i];
      set(`watts${i}`, watts[i] === null ? "—" : f.watts(watts[i]));
      el(`row${i}`).classList.toggle("active", (watts[i] ?? 0) >= 1);
      set(`tk${i}`, today[i].kwh === null ? "—" : `${f.num(today[i].kwh, 2)} kWh`);
      set(`tc${i}`, priced && today[i].cost !== null ? f.cost(today[i].cost) : "");
      el(`bar${i}`).style.width = max > 0 ? `${((m.kwh ?? 0) / max) * 100}%` : "0";
      set(`mk${i}`, m.kwh === null ? (stored ? t.noData : "") : `${f.kwh(m.kwh)}${sum > 0 ? ` · ${f.percent((m.kwh / sum) * 100, m.kwh / sum < 0.1 ? 1 : 0)}` : ""}`);
      set(`mc${i}`, priced && m.cost !== null ? f.cost(m.cost) : "");
    });

    set("month", name);
    el("next").disabled = offset >= 0;
    el("prev").disabled = !this._first || monthStart(hass, offset - 1) < this._first;
    const wattSum = watts.reduce((a, w) => (w === null ? a : (a ?? 0) + w), null);
    set("total", wattSum === null ? "—" : f.watts(wattSum));
    set("count", t.active(watts.filter((w) => (w ?? 0) >= 1).length, watts.length));
    const box = (big, small, rows, empty) => {
      const k = total(rows, "kwh"), known = costKnown(rows);
      set(big, k === null ? "—" : known ? f.cost(total(rows, "cost")) : priced ? "—" : f.kwh(k));
      set(small, k === null ? empty : priced ? f.kwh(k) : "");
    };
    box("today", "today2", today, "");
    box("sum", "sum2", month, failed ? t.noStats : stored ? t.noData : t.loading);
    set("monthLabel", offset === 0 ? t.month : name);
    set("monthHead", offset === 0 ? t.thisMonth : name);
    const fee = typeof c.subscription === "number" ? c.subscription : c.subscription ? stateNumber(hass, c.subscription) : null, cost = costKnown(month) ? total(month, "cost") : null;
    set("fee", fee > 0 && cost !== null ? t.withFee(f.cost(fee), f.cost(cost + fee)) : "");
    const notes = [];
    if (priced && offset === 0) notes.push(price !== null ? [t.priceNow(f.price(price)), ...periodOf(hass, c.price, t)].join(" · ") : usable !== null ? t.lastPrice(f.price(usable)) : t.noPrice);
    if (offset < 0 && cost !== null && sum > 0) notes.push(t.pricePaid(f.price(cost / sum)));
    if ((price !== null || offset < 0) && (typeof c.price === "string" || c.price_history) && month.some((m) => m.estimated)) notes.push(t.estimated);
    set("foot", notes.join(" · "));

    const speeds = [...watts, wattSum].map((w) => travelTime(w).toFixed(1));
    if (speeds.join() !== this._speeds) {
      this._speeds = speeds.join();
      speeds.forEach((s, i) => {
        const ring = i === watts.length, e = el(ring ? "ring" : `track${i}`);
        e.classList.toggle("idle", s === "0.0");
        e.style.setProperty("--time", `${ring ? s * 4 : s}s`);
      });
    }
  }
}

/* ---------- plug-power-graph ---------- */

const RANGES = [6, 24, 168, 720];
const W = 600, H = 150;
// a line through the points ([[x, y], …]), rounded or not. Rounded, it stays inside the drawing
const curve = (p, rounded) => {
  const at = (x, y) => `${x.toFixed(1)},${Math.max(0, Math.min(H, y)).toFixed(1)}`;
  return p.slice(1).reduce((path, b, i) => {
    const a = p[i], before = p[i - 1] ?? a, after = p[i + 2] ?? b;
    return `${path} ${rounded ? `C${at(a[0] + (b[0] - before[0]) / 6, a[1] + (b[1] - before[1]) / 6)} ${at(b[0] - (after[0] - a[0]) / 6, b[1] - (after[1] - a[1]) / 6)} ` : "L"}${at(...b)}`;
  }, `M${at(...p[0])}`);
};

class PlugPowerGraph extends PlugCard {
  setConfig(c) {
    if (!list(c?.entities).length) throw new Error('plug-power-graph: "entities" is required');
    if (c.hours !== undefined && !RANGES.includes(Number(c.hours))) throw new Error(`plug-power-graph: "hours" is one of ${RANGES.join(", ")}`);
    this._config = c; this._ids = list(c.entities);
    this._built = false; this._loadedAt = 0; this._run ??= 0; this._data = null;
    this._store = `plug-power-graph:${this._ids.join()}`;
    let saved = null;
    try { saved = Number(localStorage.getItem(this._store)); } catch { /* private window */ }
    this._hours = RANGES.includes(saved) ? saved : Number(c.hours ?? 24);
  }
  static getStubConfig(hass) { return { entities: stubDevices(hass).map((d) => d.power) }; }
  static getConfigForm() { return form(["title", "icon", "entities", "hours", "look"], "entities"); }
  getCardSize() { return 5; }
  getGridOptions() { return { columns: "full", rows: 7, min_rows: 4, min_columns: 6 }; }

  _range(h = this._hours) { const t = this._f.text; return h <= 24 ? `${h} ${t.h}` : `${h / 24} ${t.d}`; }

  _build() {
    const c = this._config, t = this._f.text;
    this._render(`<style>${STYLE}
      .bar { display:flex; justify-content:space-between; align-items:center; gap:8px; }
      .ranges { display:flex; gap:4px; flex:none; }
      .ranges button { font-size:12px; line-height:1; padding:5px 9px; border-radius:999px; border:1px solid var(--divider-color); color:var(--secondary-text-color); }
      .ranges button.on { background:var(--primary-color); border-color:var(--primary-color); color:var(--text-primary-color, #000); }
      .values { display:grid; grid-template-columns:1fr auto 1fr; align-items:end; margin-top:2px; }
      .values > :first-child { grid-column:2; text-align:center; }
      .big { font-size:26px; }
      #diff { text-align:right; }
      #diff b { display:block; font-weight:500; font-size:15px; }
      ha-card { container-type:inline-size; }
      @container (max-width: 520px) {
        .values { grid-template-columns:1fr; } .values > :first-child { grid-column:1; }
        #diff { text-align:center; } #diff b { display:inline; margin-right:6px; }
      }
      .graph { position:relative; flex:1 1 auto; min-height:150px; margin-top:12px; }
      #y { position:absolute; left:0; top:0; bottom:20px; width:46px; }
      #y span { position:absolute; right:6px; transform:translateY(-50%); }
      #x { position:absolute; left:46px; right:4px; bottom:0; height:14px; }
      #x span { position:absolute; transform:translateX(-50%); }
      #x span:first-child { transform:none; } #x span:last-child { transform:translateX(-100%); }
      #x span, #y span { font-size:10px; color:var(--secondary-text-color); white-space:nowrap; font-variant-numeric:tabular-nums; }
      #plot { position:absolute; left:46px; right:4px; top:0; bottom:20px; cursor:crosshair; }
      svg { position:absolute; inset:0; width:100%; height:100%; overflow:visible; }
      svg * { vector-effect:non-scaling-stroke; }
      .line { fill:none; stroke:var(--primary-color); stroke-width:2; stroke-linejoin:round; stroke-linecap:round; }
      .area { fill:url(#fade); }
      .grid { stroke:var(--divider-color); stroke-width:1; }
      .zero { stroke:var(--secondary-text-color); stroke-opacity:.6; stroke-width:1; }
      #end { position:absolute; width:8px; height:8px; margin:-4px 0 0 -4px; border-radius:50%; background:var(--primary-color); pointer-events:none; }
      .mean { stroke:var(--secondary-text-color); stroke-opacity:.7; stroke-dasharray:3 5; stroke-width:1; }
      #cursor { position:absolute; top:0; bottom:0; width:1px; background:var(--secondary-text-color); pointer-events:none; }
      #tip { position:absolute; top:-6px; transform:translate(-50%,-100%); padding:3px 8px; border-radius:8px; font-size:11px; white-space:nowrap; z-index:1;
             background:var(--secondary-background-color); color:var(--primary-text-color); border:1px solid var(--divider-color); pointer-events:none; }
      #message { position:absolute; inset:0; display:grid; place-items:center; pointer-events:none; }
    </style>
    <ha-card>
      <div class="bar"><div class="title"><ha-icon icon="${esc(c.icon ?? "mdi:chart-bell-curve-cumulative")}"></ha-icon><span id="title"></span></div>
        <div class="ranges" id="ranges">${RANGES.map((h) => `<button data-h="${h}">${this._range(h)}</button>`).join("")}</div></div>
      <div class="values"><div><div class="big" id="value">—</div><div class="small" id="summary"></div></div><div class="small" id="diff"></div></div>
      <div class="graph"><div id="y"></div>
        <div id="plot"><svg id="svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"></svg><div id="end" hidden></div><div id="cursor" hidden></div><div id="tip" hidden></div></div>
        <div id="x"></div><div id="message" class="small">${t.loading}</div></div>
    </ha-card>`);
    this._el("ranges").addEventListener("click", (ev) => {
      const h = Number(ev.target.closest("button")?.dataset.h);
      if (!h || h === this._hours) return;
      this._hours = h;
      try { localStorage.setItem(this._store, h); } catch { /* private window */ }
      this._loadedAt = Date.now();
      this._load(); this._update();
    });
    const plot = this._el("plot"), hide = () => { this._el("cursor").hidden = this._el("tip").hidden = true; };
    plot.addEventListener("click", () => this._moreInfo(this._ids[0]));
    plot.addEventListener("pointerleave", hide);
    plot.addEventListener("pointermove", (ev) => {
      const box = plot.getBoundingClientRect(), d = this._data;
      if (!d || !box.width) return;
      const k = Math.max(0, Math.min(d.n - 1, Math.round(((ev.clientX - box.left) / box.width) * (d.n - 1))));
      if (d.points[k] === null) { hide(); return; }
      const x = (k / (d.n - 1)) * 100, cursor = this._el("cursor"), tip = this._el("tip");
      cursor.style.left = `${x}%`;
      tip.style.left = `${Math.max(12, Math.min(88, x))}%`;
      tip.textContent = `${this._when(d.t0 + k * d.step, true)} · ${this._f.watts(d.points[k])}`;
      cursor.hidden = tip.hidden = false;
    });
  }

  _when(t, full) {
    const f = this._f, d = new Date(t);
    return this._hours <= 24 ? f.time(d) : full ? `${f.day(d)} ${f.time(d)}` : f.day(d);
  }

  _update() {
    if (!this._root) return;
    const f = this._f, now = sumStates(this._hass, this._ids, powerFactor), mean = this._data?.mean;
    this._el("value").textContent = now === null ? "—" : f.watts(now);
    this._el("title").textContent = `${this._config.title ?? f.text.power} · ${this._range()}`;
    this._root.querySelectorAll("#ranges button").forEach((b) => b.classList.toggle("on", Number(b.dataset.h) === this._hours));
    if (now === null || !mean) { this._el("diff").textContent = ""; return; }
    const sign = now >= mean ? "+" : "−", diff = Math.abs(now - mean);
    this._el("diff").innerHTML = `<b style="color:var(${now > mean ? "--warning-color" : "--success-color"})">${sign}${f.watts(diff)}</b>${f.text.versus(sign + f.percent((diff / mean) * 100))}`;
  }

  // up to 24 h: recorder history, averaged over 5 or 15 min; beyond: hourly means of the long-term statistics
  async _points(hours, end) {
    if (hours > 24) end = new Date(Math.floor(end / HOUR) * HOUR);   // statistics rows start on the hour
    const hass = this._hass, start = new Date(end - hours * HOUR), t0 = start.getTime();
    const minutes = hours <= 6 ? 5 : hours <= 24 ? 15 : 60, step = minutes * 60e3, n = (hours * HOUR) / step;
    let series;
    if (hours <= 24) {
      const res = await hass.callWS({ type: "history/history_during_period", start_time: start.toISOString(), end_time: end.toISOString(),
        entity_ids: this._ids, minimal_response: true, no_attributes: true, significant_changes_only: false });
      series = this._ids.map((id) => {
        const factor = powerFactor(hass, id);
        return stepMeans((res[id] ?? []).map((s) => [(s.lu ?? s.lc) * 1000, parseFloat(s.s) * factor]), t0, step, n);
      });
    } else {
      const res = await statistics(hass, start, end, this._ids, "hour", "mean");
      series = this._ids.map((id) => {
        const v = new Array(n).fill(null);
        for (const r of res[id] ?? []) {
          const k = Math.round((ms(r.start) - t0) / step);
          if (k >= 0 && k < n && Number.isFinite(r.mean)) v[k] = r.mean;
        }
        return v;
      });
    }
    const points = Array.from({ length: n }, (_, k) => series.reduce((a, s) => (s[k] === null ? a : (a ?? 0) + s[k]), null));
    return { points, n, t0, step, minutes };
  }

  async _load() {
    const run = ++this._run, hours = this._hours, f = this._f, t = f.text, el = (id) => this._el(id);
    let d = null, message = "";
    try { d = await this._points(hours, new Date()); } catch { message = t.noHistory; }
    if (run !== this._run) return;   // another range was picked meanwhile
    const known = d?.points.filter((v) => v !== null) ?? [];
    if (known.length < 2) {
      this._data = null; el("end").hidden = true;
      el("svg").innerHTML = el("x").innerHTML = el("y").innerHTML = el("summary").textContent = "";
      el("message").textContent = message || t.notEnough;
      this._update();
      return;
    }
    d.mean = known.reduce((a, v) => a + v, 0) / known.length;
    this._data = d;
    const peak = Math.max(...known), low = Math.min(0, ...known), tick = axisStep(Math.max(peak, -low, 1));
    const top = Math.max(1, Math.ceil(peak / tick)) * tick, bottom = Math.floor(low / tick) * tick;
    const X = (k) => (k / (d.n - 1)) * W, Y = (v) => ((top - v) / (top - bottom)) * H;
    let grid = "", yLabels = "", xLabels = "", area = "", line = "";
    for (let v = bottom; v <= top + tick / 100; v += tick) {
      grid += `<line class="${Math.abs(v) < tick / 100 ? "zero" : "grid"}" x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}"/>`;
      yLabels += `<span style="top:${(Y(v) / H) * 100}%">${top >= 1000 ? `${f.num(v / 1000, 0, 2)} kW` : `${f.num(v, 0, 1)} W`}</span>`;
    }
    for (let k = 0; k <= 4; k++) {
      const at = d.t0 + (k / 4) * hours * HOUR;   // over a day the nearest hour is enough
      xLabels += `<span style="left:${k * 25}%">${hours === 24 ? f.hour(new Date(Math.round(at / HOUR) * HOUR)) : this._when(at)}</span>`;
      if (k % 4) grid += `<line class="grid" x1="${k * (W / 4)}" x2="${k * (W / 4)}" y1="0" y2="${H}"/>`;
    }
    // one path per stretch without a gap
    for (let k = 0; k < d.n; k++) {
      if (d.points[k] === null) continue;
      const from = k;
      while (k + 1 < d.n && d.points[k + 1] !== null) k++;
      const path = k === from ? `M${X(k).toFixed(1)},${Y(d.points[k]).toFixed(1)} h0.1`
        : curve(d.points.slice(from, k + 1).map((v, i) => [X(from + i), Y(v)]), d.n <= 100);
      line += path;
      area += `${path} L${X(k).toFixed(1)},${Y(0)} L${X(from).toFixed(1)},${Y(0)} Z`;
    }
    el("svg").innerHTML = `<defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--primary-color)" stop-opacity=".32"/>
      <stop offset="1" stop-color="var(--primary-color)" stop-opacity="0"/></linearGradient></defs>${grid}<path class="area" d="${area}"/><line class="mean" x1="0" x2="${W}" y1="${Y(d.mean)}" y2="${Y(d.mean)}"/><path class="line" d="${line}"/>`;
    el("y").innerHTML = yLabels;
    el("x").innerHTML = xLabels;
    const last = d.points.findLastIndex((v) => v !== null), end = el("end");
    end.style.left = `${(X(last) / W) * 100}%`; end.style.top = `${(Y(d.points[last]) / H) * 100}%`; end.hidden = false;
    el("message").textContent = "";
    el("summary").textContent = `${t.average(this._range(hours), f.watts(d.mean))} · ${t.peak(f.watts(peak))[d.minutes]}`;
    this._update();
  }
}

/* ---------- plug-power-flow ---------- */

// places around the centre, in fractions of the drawing
const PLACES = [[0.175, 0.17], [0.825, 0.17], [0.175, 0.5], [0.825, 0.5], [0.175, 0.83], [0.825, 0.83], [0.5, 0.88], [0.5, 0.12]];
const PICK = { 1: [2], 2: [2, 3], 3: [0, 1, 6], 4: [0, 1, 4, 5] };

class PlugPowerFlow extends PlugCard {
  setConfig(c) {
    this._checkDevices(c, "plug-power-flow");
    if (c.devices.length > PLACES.length) throw new Error(`plug-power-flow: ${PLACES.length} devices at most, use plug-energy-table for more`);
    this._config = c; this._built = false; this._loadedAt = 0; this._read = null;
    this._ids = c.devices.map((d) => list(d.energy));
    this._store = `plug-power-flow:${c.devices.map((d) => list(d.power)[0]).join()}`;
  }
  static getStubConfig(hass) { return { devices: stubDevices(hass) }; }
  static getConfigForm() { return form(["title", "icon", "look", "devices"], "devices"); }
  getCardSize() { return 7; }
  getGridOptions() { return { columns: "full", rows: 7, min_rows: 5, min_columns: 6 }; }
  disconnectedCallback() { super.disconnectedCallback(); this._observer?.disconnect(); }
  connectedCallback() { super.connectedCallback(); if (this._built) this._observer?.observe(this._el("zone")); }

  _defaults() {
    const n = this._config.devices.length;
    return (PICK[n] ?? [...PLACES.keys()].slice(0, n)).map((i) => [...PLACES[i]]);
  }
  _saved() {
    try {
      const p = JSON.parse(localStorage.getItem(this._store));
      if (p?.length === this._config.devices.length && p.every((q) => q?.length === 2 && q.every(Number.isFinite))) return p;
    } catch { /* private window or old value */ }
    return null;
  }

  _build() {
    const c = this._config, t = this._f.text;
    const saved = this._saved();
    this._places = saved ?? this._defaults();
    this._speeds = null;
    this._render(`<style>${STYLE}
      #zone { position:relative; flex:1 1 auto; min-height:260px; margin-top:6px; container-type:inline-size; }
      svg { position:absolute; inset:0; width:100%; height:100%; overflow:visible; }
      path { stroke:var(--secondary-text-color); stroke-opacity:.45; stroke-width:1.6; stroke-dasharray:2 6; stroke-linecap:round; fill:none; }
      .dot { fill:var(--primary-color); }
      #ring { fill:var(--ha-card-background, var(--card-background-color)); stroke:var(--primary-color); stroke-width:3; stroke-dasharray:1.5 7; stroke-linecap:round; }
      .centre { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); text-align:center; pointer-events:none; }
      .centre ha-icon { --mdc-icon-size:26px; color:var(--secondary-text-color); }
      .centre .big { font-size:30px; }
      .device { position:absolute; transform:translate(-50%,-50%); width:24%; min-width:104px; max-width:230px; box-sizing:border-box; padding:9px 11px;
                border-radius:18px; background:var(--secondary-background-color); cursor:grab; touch-action:pan-y; user-select:none; -webkit-user-select:none; }
      .device.drag { cursor:grabbing; outline:1px solid var(--primary-color); z-index:1; }
      .name { display:flex; align-items:center; gap:6px; font-size:12px; color:var(--secondary-text-color); }
      .name ha-icon { --mdc-icon-size:16px; flex:none; }
      .device.active .name ha-icon { color:var(--primary-color); }
      .device .big { font-size:20px; margin-top:2px; }
      .device .small { font-size:11px; min-height:13px; }
      .foot { display:flex; justify-content:space-between; margin-top:4px; }
      @container (max-width: 420px) { .device { min-width:92px; padding:8px 9px; } .device .big { font-size:17px; } .centre .big { font-size:24px; } .centre .small { font-size:11px; } }
    </style>
    <ha-card>
      <div class="title"><ha-icon icon="${esc(c.icon ?? "mdi:home-lightning-bolt")}"></ha-icon>${esc(c.title ?? t.power)}</div>
      <div id="zone"><svg>${c.devices.map((_, i) => `<path id="p${i}"/>`).join("")}<g id="dots"></g><circle id="ring"/></svg>
        <div class="centre"><ha-icon icon="mdi:home"></ha-icon><div class="big" id="total">—</div><div class="small" id="today"></div><div class="small" id="month"></div></div>
        ${c.devices.map((d, i) => `<div class="device" id="d${i}" data-i="${i}"><div class="name"><ha-icon icon="${esc(d.icon ?? "mdi:power-plug")}"></ha-icon><span>${esc(d.name)}</span></div>
          <div class="big" id="w${i}">—</div><div class="small" id="k${i}"></div></div>`).join("")}
      </div>
      <div class="foot small"><span id="count"></span><button id="reset"${saved ? "" : " hidden"}>${t.reset}</button></div>
    </ha-card>`);
    this._root.querySelectorAll(".device").forEach((e) => this._draggable(e, Number(e.dataset.i)));
    this._el("reset").addEventListener("click", () => {
      try { localStorage.removeItem(this._store); } catch { /* private window */ }
      this._places = this._defaults(); this._el("reset").hidden = true; this._place();
    });
    this._observer?.disconnect();
    this._observer = new ResizeObserver(() => this._place());
    this._observer.observe(this._el("zone"));
  }

  _draggable(e, i) {
    let from = null;
    e.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      from = { x: ev.clientX, y: ev.clientY, place: this._places[i], box: this._el("zone").getBoundingClientRect(), moved: false };
      e.setPointerCapture?.(ev.pointerId);
    });
    e.addEventListener("pointermove", (ev) => {
      if (!from) return;
      const dx = ev.clientX - from.x, dy = ev.clientY - from.y;
      if (!from.moved && Math.hypot(dx, dy) < 5) return;
      from.moved = true; e.classList.add("drag");
      this._places[i] = [from.place[0] + dx / from.box.width, from.place[1] + dy / from.box.height].map((v) => Math.max(0, Math.min(1, v)));
      this._place();
    });
    const end = (ev) => {
      const moved = from?.moved, pressed = Boolean(from), place = from?.place;
      from = null; e.classList.remove("drag");
      if (moved && ev.type === "pointercancel") {   // the page scrolls instead: back where it was
        this._places[i] = place; this._place();
      } else if (moved) {
        try { localStorage.setItem(this._store, JSON.stringify(this._places)); } catch { /* private window */ }
        this._el("reset").hidden = false;
      } else if (pressed && ev.type === "pointerup") this._moreInfo(list(this._config.devices[i].power)[0]);
    };
    e.addEventListener("pointerup", end);
    e.addEventListener("pointercancel", end);
  }

  // drawn in real pixels, so the ring stays round at any card size
  _place() {
    const zone = this._el("zone"), w = zone.clientWidth, h = zone.clientHeight;
    if (!w || !h) return;
    const ring = this._el("ring");
    ring.setAttribute("cx", w / 2); ring.setAttribute("cy", h / 2);
    ring.setAttribute("r", Math.max(56, Math.min(110, h * 0.31, w * 0.2)));
    this._places.forEach(([fx, fy], i) => {
      const e = this._el(`d${i}`), hw = e.offsetWidth / 2, hh = e.offsetHeight / 2;
      const x = Math.max(hw, Math.min(w - hw, fx * w)), y = Math.max(hh, Math.min(h - hh, fy * h));
      e.style.left = `${x}px`; e.style.top = `${y}px`;
      this._el(`p${i}`).setAttribute("d", `M${w / 2},${h / 2} L${x},${y}`);
    });
  }

  async _load() {
    const devices = this._ids;
    const read = await readMonth(this._hass, devices, 0, {}).catch(() => null);
    if (devices !== this._ids) return;   // the card was edited meanwhile
    this._read = read ?? this._read;
    this._update();
  }

  _update() {
    if (!this._root) return;
    const f = this._f, t = f.text, devices = this._config.devices;
    const watts = devices.map((d) => sumStates(this._hass, list(d.power), powerFactor));
    // same numbers as the table
    const rows = todayRows(this._hass, devices, this._read, null), today = rows.map((r) => r.kwh);
    const month = this._read?.start === monthStart(this._hass, 0).getTime() ? monthRows(devices, this._read.month, rows, null).map((m) => m.kwh) : [];
    const sum = (a) => a.reduce((x, v) => (v === null ? x : (x ?? 0) + v), null);
    devices.forEach((_, i) => {
      this._el(`w${i}`).textContent = watts[i] === null ? "—" : f.watts(watts[i]);
      this._el(`k${i}`).textContent = today[i] === null ? "" : `${f.kwh(today[i])} ${t.today.toLowerCase()}`;
      this._el(`d${i}`).classList.toggle("active", (watts[i] ?? 0) >= 1);
    });
    this._el("total").textContent = sum(watts) === null ? "—" : f.watts(sum(watts));
    this._el("today").textContent = sum(today) === null ? "" : `${f.kwh(sum(today))} ${t.today.toLowerCase()}`;
    this._el("month").textContent = sum(month) === null ? "" : `${f.kwh(sum(month))} ${t.thisMonth}`;
    this._el("count").textContent = t.active(watts.filter((w) => (w ?? 0) >= 1).length, watts.length);
    const still = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const speeds = watts.map((w) => (still ? "0.0" : travelTime(w).toFixed(1)));
    if (speeds.join() === this._speeds) return;   // don't restart the dots on every state
    this._speeds = speeds.join();
    this._el("dots").innerHTML = speeds.map((s, i) => (s === "0.0" ? "" : [0, 1, 2].map((j) =>
      `<circle r="3.2" class="dot"><animateMotion dur="${s}s" begin="${((-s * j) / 3).toFixed(2)}s" repeatCount="indefinite"><mpath href="#p${i}"/></animateMotion></circle>`).join(""))).join("");
  }
}

/* ---------- plug-switches ---------- */

// one colour per plug, by its name in Home Assistant (--blue-color) so that themes can change them
const RINGS = ["blue", "green", "amber", "orange", "pink", "purple"];
const cssColor = (c) => (/^[a-z-]+$/.test(c) ? `var(--${c}-color, ${c})` : c);

class PlugSwitches extends PlugCard {
  setConfig(c) {
    if (!Array.isArray(c?.switches) || !c.switches.length) throw new Error('plug-switches: "switches" is required');
    for (const s of c.switches) if (!s?.name || !s.switch) throw new Error('plug-switches: every plug needs a "name" and a "switch"');
    this._config = c; this._built = false; this._loadedAt = Infinity;   // nothing to load
  }
  static getStubConfig(hass) {
    const found = switchesOf(hass).slice(0, 4).map(({ name, switch: id, power }) => ({ name, switch: id, power }));
    return { switches: found.length ? found : [{ name: "Plug", switch: "switch.plug" }] };
  }
  static getConfigForm() { return form(["title", "icon", "switches", "confirm", "look"], "switches"); }
  getCardSize() { return 1 + this._config.switches.length; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }

  _build() {
    const c = this._config;
    this._render(`<style>${STYLE}
      :host { display:grid; gap:8px; align-content:start; }
      .heading { display:flex; align-items:center; gap:8px; padding:0 4px; font-size:16px; line-height:25.6px; letter-spacing:.1px;
                 font-weight:var(--ha-heading-card-title-font-weight, 400); color:var(--ha-heading-card-title-color, var(--primary-text-color)); }
      .heading ha-icon { --mdc-icon-size:18px; display:flex; }
      ha-card { height:auto; padding:0; }
      .row { display:flex; align-items:center; gap:14px; width:100%; min-height:72px; padding:13px 16px; box-sizing:border-box; text-align:left; }
      .row:hover, .row:focus-visible { background:color-mix(in srgb, var(--primary-text-color) 4%, transparent); }
      .ring { flex:none; display:grid; place-items:center; width:46px; height:46px; border-radius:50%; background:var(--primary-background-color);
              color:var(--disabled-text-color); box-shadow:0 0 0 2px currentColor; }
      .row.active .ring { color:var(--ring); box-shadow:0 0 0 2px currentColor, 0 0 14px 1px color-mix(in srgb, currentColor 47%, transparent); }
      .ring ha-icon { --mdc-icon-size:24px; display:flex; }
      .text { flex:1; min-width:0; }
      .text .small { display:block; line-height:16px; }
      .name { display:block; font-size:15px; line-height:20px; font-weight:600; color:var(--primary-text-color); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .watts { font-size:17px; font-weight:500; font-variant-numeric:tabular-nums; color:var(--primary-text-color); white-space:nowrap; }
    </style>
    ${c.title ? `<div class="heading"><ha-icon icon="${esc(c.icon ?? "mdi:power-socket-eu")}"></ha-icon>${esc(c.title)}</div>` : ""}
    ${c.switches.map((s, i) => `<ha-card><button class="row" id="s${i}" data-i="${i}" style="--ring:${esc(cssColor(s.color ?? RINGS[i % RINGS.length]))}">
      <span class="ring"><ha-icon icon="${esc(s.icon ?? "mdi:power-socket-eu")}"></ha-icon></span>
      <span class="text"><span class="name">${esc(s.name)}</span><span class="small" id="state${i}"></span></span><span class="watts" id="w${i}"></span></button></ha-card>`).join("")}`);
    this._root.querySelectorAll(".row").forEach((row) => row.addEventListener("click", () => this._toggle(c.switches[row.dataset.i])));
  }

  _toggle({ name, switch: entity }) {
    const t = this._f.text, state = this._hass.states[entity]?.state;
    if (state !== "on" && state !== "off") { this._moreInfo(entity); return; }
    const text = state === "on" ? t.turnOff(name) : t.turnOn(name);
    // Home Assistant shows its own confirmation, then switches
    this.dispatchEvent(new CustomEvent("hass-action", { bubbles: true, composed: true, detail: { action: "tap",
      config: { entity, tap_action: { action: "toggle", ...(this._config.confirm === false ? {} : { confirmation: { text } }) } } } }));
  }

  _update() {
    if (!this._root) return;
    const f = this._f, t = f.text;
    this._config.switches.forEach((s, i) => {
      const state = this._hass.states[s.switch]?.state, w = sumStates(this._hass, list(s.power), powerFactor);
      this._el(`s${i}`).classList.toggle("active", state === "on");
      this._el(`state${i}`).textContent = state === "on" || state === "off" ? t[state] : t.unavailable;
      this._el(`w${i}`).textContent = w === null ? "" : `${f.num(w, 0)} W`;
    });
  }
}

/* ---------- plug-electricity-plan ---------- */

const PLAN_PRICES = { base: ["base"], off_peak: ["peak", "off_peak"], off_peak_weekend: ["peak", "off_peak"], super_off_peak: ["peak", "off_peak", "super_off_peak"],
  tempo: ["blue", "white", "red"].flatMap((c) => [`tempo_${c}_off_peak`, `tempo_${c}_peak`]) };
const PLAN_ICONS = { price_source: "mdi:cloud-sync", plan: "mdi:clock-time-four-outline", contract_power: "mdi:flash", off_peak_hours: "mdi:clock-outline",
  off_peak_hours_summer: "mdi:white-balance-sunny", super_off_peak_hours: "mdi:weather-night", tempo_today: "mdi:palette", tempo_tomorrow: "mdi:palette-outline",
  last_update: "mdi:update", status: "mdi:information-outline" };
const MONEY_ICONS = { EUR: "mdi:currency-eur", USD: "mdi:currency-usd", GBP: "mdi:currency-gbp" };

class PlugElectricityPlan extends PlugCard {
  setConfig(c) {
    this._config = c ?? {}; this._built = false; this._loadedAt = Infinity; this._shown = null;
    this._open = false;
    try { this._open = localStorage.getItem("plug-electricity-plan") === "open"; } catch { /* private window */ }
  }
  _usesPlan() { return true; }
  static getStubConfig() { return {}; }
  static getConfigForm() { return form(["title", "icon", "look"]); }
  getCardSize() { return this._open ? 8 : 1; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }

  _build() {
    const c = this._config, t = this._f.text;
    this._shown = null;
    this._render(`<style>${STYLE}
      :host { display:grid; gap:8px; align-content:start; }
      ha-card { height:auto; padding:0; }
      #head { display:flex; align-items:center; gap:10px; width:100%; min-height:56px; padding:0 10px; box-sizing:border-box; text-align:left; }
      #head:hover, #head:focus-visible { background:color-mix(in srgb, var(--primary-text-color) 4%, transparent); }
      .round { flex:none; display:grid; place-items:center; width:36px; height:36px; border-radius:50%; color:var(--state-icon-color, var(--secondary-text-color));
               background:color-mix(in srgb, currentColor 20%, transparent); }
      ha-icon { --mdc-icon-size:24px; display:flex; }
      .text { flex:1; min-width:0; color:var(--primary-text-color); }
      .name { display:block; font-size:14px; line-height:22.4px; font-weight:500; letter-spacing:.1px; }
      #now { display:block; font-size:12px; line-height:14.4px; letter-spacing:.4px; }
      #lines { padding:16px; display:grid; gap:8px; }
      .line { display:flex; align-items:center; gap:8px; min-height:40px; }
      .line > ha-icon { flex:none; padding-left:8px; color:var(--state-icon-color, var(--secondary-text-color)); }
      .line > label { flex:1; min-width:0; padding-left:16px; font-size:14px; color:var(--primary-text-color); }
      .value { text-align:right; font-size:14px; color:var(--primary-text-color); font-variant-numeric:tabular-nums; }
      .field { position:relative; flex:1; min-width:0; height:56px; display:flex; align-items:center; box-sizing:border-box; border-radius:4px 4px 0 0;
               background:var(--ha-color-form-background, var(--secondary-background-color)); border-bottom:1px solid var(--plug-field-line, var(--secondary-text-color)); }
      .field label { position:absolute; left:16px; top:8px; font-size:10.5px; line-height:16px; color:var(--plug-field-label, var(--secondary-text-color)); pointer-events:none; white-space:nowrap; }
      .field ha-icon { position:absolute; right:12px; top:16px; color:var(--secondary-text-color); pointer-events:none; }
      .field.number { flex:none; width:156px; padding-right:16px; }
      .line:has(input) { padding-bottom:8px; }
      .field.number .small { font-size:14px; white-space:nowrap; }
      select, input { font:inherit; font-size:14px; width:100%; height:100%; min-width:0; margin:0; padding:16px 16px 0; box-sizing:border-box; border:0; border-radius:inherit;
                      background:none; color:var(--primary-text-color); appearance:none; }
      select { padding-right:44px; text-overflow:ellipsis; cursor:pointer; }
      option { background:var(--card-background-color); color:var(--primary-text-color); }
      input[type=number] { padding:0 8px 0 12px; text-align:right; appearance:textfield; }
      input::-webkit-inner-spin-button { display:none; }
      :is(select, input, button):focus-visible { outline:2px solid var(--primary-color); outline-offset:-2px; }
      @media (pointer: coarse) { select, input { font-size:16px; } }   /* smaller, and an iPhone zooms in */
    </style>
    <ha-card><button id="head" aria-expanded="false" aria-controls="lines"><span class="round"><ha-icon icon="${esc(c.icon ?? "mdi:file-document-edit-outline")}"></ha-icon></span>
      <span class="text"><span class="name">${esc(c.title ?? t.plan)}</span><span id="now"></span></span></button></ha-card>
    <ha-card id="lines" hidden></ha-card>`);
    this._el("head").addEventListener("click", () => {
      this._open = !this._open;
      try { localStorage.setItem("plug-electricity-plan", this._open ? "open" : "closed"); } catch { /* private window */ }
      this._update();
    });
    this._el("lines").addEventListener("change", (ev) => this._send(ev.target));
  }

  // the settings that go with the plan, in the order of the menu
  _lines(ids) {
    const value = (key) => this._hass.states[ids[key]]?.state, plan = value("plan"), hours = ["off_peak", "off_peak_weekend", "super_off_peak"].includes(plan);
    return ["price_source", "plan", value("price_source") === "official" && "contract_power", ...(PLAN_PRICES[plan] ?? []).map((key) => `price_${key}`), "subscription",
      hours && "off_peak_hours", hours && "off_peak_hours_summer", plan === "super_off_peak" && "super_off_peak_hours",
      plan === "tempo" && "tempo_today", plan === "tempo" && "tempo_tomorrow",
      (plan === "tempo" || value("price_source") === "official") && "last_update", "status"].filter((key) => key && ids[key]);
  }
  _editable(id) { return !id.startsWith("sensor.") && this._hass.states[id]?.attributes.editable !== false; }
  // in the language of the profile, the names of the entities are in the one of the server
  _label(key, id) {
    return this._hass.localize?.(`component.plug_energy_cards.entity.${id.split(".")[0]}.${key}.name`) || this._hass.entities[id].name || key;
  }
  _word(id, state = this._hass.states[id]?.state) {
    const s = this._hass.states[id];
    return s && this._hass.formatEntityState ? this._hass.formatEntityState(s, state) : state ?? "—";
  }

  _send(field) {
    const id = field.dataset.id, value = field.value, domain = id.split(".")[0];
    if (domain === "number" && !Number.isFinite(parseFloat(value))) { this._fill(field, true); return; }
    const [service, data] = { select: ["select_option", { option: value }], number: ["set_value", { value: parseFloat(value) }], text: ["set_value", { value }] }[domain];
    // refused (hours that can't be read): Home Assistant says why, the old value comes back
    this._hass.callService(domain, service, { entity_id: id, ...data }).catch(() => this._fill(field, true));
  }
  _fill(field, force = false) {
    if (!force && this._root.activeElement === field) return;   // being typed
    const state = this._hass.states[field.dataset.id]?.state, value = state === "unknown" || state === "unavailable" ? "" : state ?? "";
    if (field.value !== value) field.value = value;
  }

  _update() {
    if (!this._root) return;
    const hass = this._hass, f = this._f, t = f.text, ids = planEntities(hass), price = priceNow(hass, ids.price);
    this._el("now").textContent = !ids.price ? t.noPlan
      : [price !== null ? f.price(price) : ["no_hours", "no_colour"].includes(hass.states[ids.status]?.state) ? this._word(ids.status) : t.noPrice, ...periodOf(hass, ids.price, t)].join(" · ");
    const lines = ids.price ? this._lines(ids) : [], open = this._open && lines.length > 0;
    this._el("head").setAttribute("aria-expanded", open);
    this._el("lines").hidden = !open;
    if (!open) return;
    const shown = lines.map((key) => `${ids[key]}:${this._editable(ids[key])}`).join();
    if (shown !== this._shown) {
      this._shown = shown;
      this._el("lines").innerHTML = lines.map((key) => {
        const id = ids[key], unit = hass.states[id]?.attributes.unit_of_measurement, options = hass.states[id]?.attributes.options;
        const icon = `<ha-icon icon="${PLAN_ICONS[key] ?? MONEY_ICONS[this._f.currency] ?? "mdi:cash"}"></ha-icon>`, label = `<label for="${key}">${esc(this._label(key, id))}</label>`;
        const field = !this._editable(id) ? `${label}<span class="value" data-value="${esc(id)}"></span>`
          : id.startsWith("select.") ? `<span class="field">${label}<select id="${key}" data-id="${esc(id)}"><option value="" hidden>—</option>${(options ?? []).map((o) => `<option value="${esc(o)}">${esc(this._word(id, o))}</option>`).join("")}</select><ha-icon icon="mdi:menu-down"></ha-icon></span>`
          : id.startsWith("number.") ? `${label}<span class="field number"><input id="${key}" data-id="${esc(id)}" type="number" min="0" step="any" inputmode="decimal"><span class="small">${esc(unit ?? "")}</span></span>`
          : `<span class="field">${label}<input id="${key}" data-id="${esc(id)}" type="text" placeholder="22:00-06:00" autocomplete="off"></span>`;
        return `<div class="line">${icon}${field}</div>`;
      }).join("");
    }
    this._root.querySelectorAll("[data-id]").forEach((field) => this._fill(field));
    this._root.querySelectorAll("[data-value]").forEach((e) => {
      const id = e.dataset.value, v = stateNumber(hass, id);
      const text = id === ids.subscription && v !== null ? f.cost(v) : id.startsWith("number.") && v !== null ? f.price(v) : this._word(id);
      if (e.textContent !== text) e.textContent = text;
    });
  }
}

/* ---------- the page: a dashboard, or a view of an existing one ---------- */

const PARTIAL = /(^|[._])(today|daily|day|yesterday|week|weekly|month|monthly|year|yearly|jour|hier|semaine|mois|annee|returned|export(ed)?|produc(ed|tion))([._]|$)/;
/* Devices with a power sensor, and a switch unless they were picked in the settings.
 * Several sensors of a kind: the shortest name first, it is the total more often than an outlet. */
function findPlugs(hass, picked = []) {
  const devices = new Map();
  for (const e of Object.values(hass.entities ?? {})) {
    if (!e.device_id || e.hidden || !hass.states[e.entity_id]) continue;
    if (!devices.has(e.device_id)) devices.set(e.device_id, []);
    devices.get(e.device_id).push(e);
  }
  const first = (entities, test) => entities.filter(test).map((e) => e.entity_id).sort((a, b) => PARTIAL.test(a) - PARTIAL.test(b) || a.length - b.length || a.localeCompare(b))[0];
  const plugs = [];
  for (const [id, entities] of devices) {
    const is = (device_class) => (e) => e.entity_id.startsWith("sensor.") && hass.states[e.entity_id].attributes.device_class === device_class;
    const counts = (e) => is("energy")(e) && ["total", "total_increasing"].includes(hass.states[e.entity_id].attributes.state_class);
    const power = first(entities, is("power")), energy = first(entities, counts), device = hass.devices?.[id];
    const button = first(entities, (e) => e.entity_id.startsWith("switch.") && !e.entity_category);
    if (!power || (picked.length ? !picked.includes(id) : !button)) continue;
    plugs.push({ id, name: device?.name_by_user ?? device?.name ?? power, power, energy, switch: button });
  }
  return plugs.sort((a, b) => (picked.length ? picked.indexOf(a.id) - picked.indexOf(b.id) : a.name.localeCompare(b.name)));
}

// an icon from the name of the plug, in English or French. The first line that fits wins
const ICONS = [
  ["water-boiler", "water heater|boiler|chauffe[- ]?eau|cumulus"], ["dishwasher", "dish ?washer|lave[- ]?vaisselle"], ["tumble-dryer", "dryer|s[èe]che[- ]?linge"],
  ["washing-machine", "wash(er|ing)?|laundry|lave[- ]?linge|machine [àa] laver"], ["fridge", "fridge|freezer|refrigerator|frigo|r[ée]frig[ée]rateur|cong[ée]lateur"],
  ["kettle", "kettle|bouilloire"], ["coffee-maker", "coffee|espresso|caf[ée]|cafeti[èe]re"], ["microwave", "microwave|micro[- ]?ondes?"], ["stove", "oven|cooker|stove|cuisini[èe]re"],
  ["air-conditioner", "air ?con(ditioner|ditioning)?|ac|clim(atiseur|atisation)?"], ["fan", "fan|ventilateur"], ["radiator", "heater|heating|radiator|radiateur|chauffage"],
  ["television", "tv|television|t[ée]l[ée](vision)?"], ["nas", "nas"], ["server", "server|serveur|homelab"], ["router-wireless", "router|modem|wi-?fi|routeur"],
  ["laptop", "laptop|notebook"], ["desktop-tower-monitor", "pc|computer|desktop|desk|ordinateur|ordi|bureau"], ["gamepad-variant", "console|playstation|xbox"],
  ["printer", "printer|imprimante"], ["speaker", "speakers?|soundbar|enceintes?"], ["lamp", "lamps?|lights?|lampes?"], ["robot-vacuum", "vacuum|aspirateur"],
  ["ev-station", "ev|car|voiture"], ["pump", "pump|pompe"], ["fishbowl", "aquarium"], ["usb-port", "usb"],
].map(([icon, words]) => [`mdi:${icon}`, new RegExp(`(^|[^\\p{L}])(${words})($|[^\\p{L}])`, "iu")]);
export const iconFor = (name) => ICONS.find(([, words]) => words.test(name))?.[0];

async function planPage(hass, topBar) {
  const { text: t } = formats(hass);
  const { devices: picked, details = {}, black = true } = await hass.callWS({ type: "plug_energy_cards/plugs" }).catch(() => ({ devices: [] }));
  const plugs = findPlugs(hass, picked), section = (column_span, cards) => ({ type: "grid", column_span, cards: cards.map((c) => ({ ...c, ...(black ? { look: "black" } : {}) })) });
  const view = { title: t.page, path: "consumption", icon: "mdi:lightning-bolt", type: "sections", max_columns: 3, ...(black ? { background: "#000000" } : {}) };
  const plan = planEntities(hass).price ? [{ type: "custom:plug-electricity-plan" }] : [];
  if (!plugs.length) return { ...view, sections: [{ type: "grid", column_span: 2, cards: [{ type: "markdown", content: t.noPlugs }] }, section(1, plan)] };
  const switches = plugs.filter((p) => p.switch).map((p) => ({ name: p.name, switch: p.switch, power: p.power }));
  return { ...view, sections: [
    section(2, [{ type: "custom:plug-energy-table", title: t.page, ...(black && topBar ? { top_bar: true } : {}), devices: plugs.map(({ id, name, power, energy, switch: button }) => {
      // the icon picked in the settings of the integration, or for the switch in Home Assistant, or one that goes with the name
      const icon = details[id]?.icon || hass.entities[button]?.icon || iconFor(name), text = details[id]?.details;
      return { name, ...(icon ? { icon } : {}), ...(text ? { details: text } : {}), power, ...(energy ? { energy } : {}) };
    }) }]),
    section(1, [...(switches.length ? [{ type: "custom:plug-switches", title: t.plugs, switches }] : []), ...plan]),
    section(3, [{ type: "custom:plug-power-graph", title: t.page, entities: plugs.map((p) => p.power) }]),
  ] };
}
class PlugEnergyView extends HTMLElement {
  static async generate(_, hass) { return planPage(hass); }
}
class PlugEnergyDashboard extends HTMLElement {
  static async generate(_, hass) { return { views: [await planPage(hass, true)] }; }
  static getCreateSuggestions(hass) { return { title: formats(hass).text.page, icon: "mdi:lightning-bolt" }; }
}

const DOCS = "https://github.com/Reznov6896/home-assistant-plug-energy-cards";
window.customCards = window.customCards || [];
for (const [type, card, name, description] of [
  ["plug-energy-table", PlugEnergyTable, "Plug energy table", "Power now, today and monthly cost, one row per plug"],
  ["plug-power-graph", PlugPowerGraph, "Plug power graph", "Total power over 6 h, 24 h, 7 d or 30 d"],
  ["plug-power-flow", PlugPowerFlow, "Plug power flow", "The total in the middle, the plugs around it"],
  ["plug-switches", PlugSwitches, "Plug switches", "One button per plug, with its power"],
  ["plug-electricity-plan", PlugElectricityPlan, "Electricity plan", "Prices, off-peak hours and Tempo colours"],
]) {
  if (customElements.get(type)) continue;
  customElements.define(type, card);
  window.customCards.push({ type, name, description, documentationURL: DOCS });
}
window.customStrategies = window.customStrategies || [];
if (!customElements.get("ll-strategy-dashboard-plug-energy")) {
  customElements.define("ll-strategy-dashboard-plug-energy", PlugEnergyDashboard);
  customElements.define("ll-strategy-view-plug-energy", PlugEnergyView);
  window.customStrategies.push({ type: "plug-energy", strategyType: "dashboard", name: "Plug energy",
    description: "Your smart plugs: cost today and this month, switches, power graph and electricity plan", documentationURL: DOCS });
}
console.info(`%c plug-energy-cards %c ${VERSION} `, "background:#00796b;color:#fff", "");
