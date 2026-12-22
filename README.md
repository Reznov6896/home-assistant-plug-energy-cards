# Smart plug energy cards for Home Assistant

Three Lovelace cards for smart plugs that report power (W) and energy (kWh): a table with the cost of each plug today and this month, a power graph, and a power flow. One JavaScript file, no other card needed. The text is in English or French, following your Home Assistant profile.

![Plug energy table: power now, cost today and this month, one row per plug](images/table.png)

I wanted one page that shows what each plug draws right now and what it cost this month, at the price that applied at the time. If you have solar panels or a battery, look at [power-flow-card-plus](https://github.com/flixlix/power-flow-card-plus), these cards only know consumption.

## Install

With HACS: menu > Custom repositories, add `https://github.com/Reznov6896/home-assistant-plug-energy-cards` with the type Dashboard, then download it.

By hand: copy `plug-energy-cards.js` to `config/www/`, then add `/local/plug-energy-cards.js?v=1` in Settings > Dashboards > menu > Resources, as a JavaScript module. Change `?v=` after every update, or the browser keeps the old file.

Then add a card from the card picker (search for "plug") and fill in the form, or write the YAML below. A fixed price or fee (a number instead of a sensor), or a plug that adds up several sensors, has to be written in YAML.

![Visual editor of the plug energy table](images/editor.png)

## Plug energy table

```yaml
type: custom:plug-energy-table
title: Smart plugs
price: sensor.electricity_price
subscription: input_number.monthly_subscription
devices:
  - name: Desk
    icon: mdi:desktop-tower-monitor
    details: PC, monitor, router
    power: sensor.desk_plug_power
    energy_today: sensor.desk_plug_energy_today
    energy: sensor.desk_plug_energy
  - name: Fridge
    icon: mdi:fridge
    power: sensor.fridge_plug_power
    energy: sensor.fridge_plug_energy
```

| Option | What it is |
| --- | --- |
| `devices` | required, one entry per plug, see below |
| `price` | price per kWh, a sensor (`EUR/kWh`, `EUR/MWh`, `ct/kWh`...) or a number like `0.21`, never in cents. Without it the card shows kWh only |
| `price_history` | a sensor with the recorded price, if it isn't the one in `price` |
| `subscription` | monthly fee, an entity or a number, shown on top of the month's cost |
| `currency` | code like `EUR`, default is the currency set in Home Assistant |
| `title`, `icon` | header of the card |

For each device:

| Option | What it is |
| --- | --- |
| `name` | required |
| `power` | required, power sensor in W or kW |
| `energy` | energy counter that only goes up, in kWh or Wh. Needed for the month and the cost |
| `energy_today` | counter that goes back to 0 at midnight, for example a daily Utility Meter. Optional, keeps today up to the minute instead of 5 to 10 minutes late |
| `icon`, `details` | icon, and a line of text under the name |

`power`, `energy` and `energy_today` also take a list of sensors, which are added up.

The plug that used the most this month is at the top. The arrows go back to the first month that has data. Click a row to open its power sensor.

![The same table on a phone](images/phone.png)

### How the cost is calculated

The card reads the long-term statistics of `energy`, which Home Assistant keeps after the recorder purges its history. Each hour is multiplied by the average price recorded for that hour, so peak and off-peak hours or a price change in the middle of the month are counted. If your price changes at half past, that hour gets the average of the two.

The recorded price comes from the statistics of the price sensor, so the sensor needs `state_class: measurement`. An `input_number` has no statistics. If the price of an hour isn't recorded, the card uses the current price and says so at the bottom. If the price sensor is unavailable, it uses the last recorded price.

This template sensor records the price from an `input_number`:

```yaml
template:
  - sensor:
      - name: Electricity price
        unit_of_measurement: EUR/kWh
        state_class: measurement
        state: "{{ states('input_number.electricity_price') }}"
        availability: "{{ has_value('input_number.electricity_price') }}"
```

## Plug power graph

![Power graph over 7 days with the average](images/graph.png)

```yaml
type: custom:plug-power-graph
hours: 24
entities:
  - sensor.desk_plug_power
  - sensor.fridge_plug_power
```

It draws the sum of the sensors. The buttons switch between 6 h, 24 h, 7 d and 30 d, and the browser remembers the last one. `hours` is the range on first load (6, 24, 168 or 720), `title` and `icon` are optional.

Up to 24 h the graph uses the recorder history, averaged over 5 minutes (6 h) or 15 minutes (24 h). A kettle that runs for 3 minutes shows lower than its real power there. For 7 d and 30 d it uses hourly means, so the sensors need `state_class: measurement`.

## Plug power flow

![Power flow, the total in the middle and six plugs around it](images/flow.png)

```yaml
type: custom:plug-power-flow
devices:
  - name: Desk
    icon: mdi:desktop-tower-monitor
    power: sensor.desk_plug_power
    energy_today: sensor.desk_plug_energy_today
    energy: sensor.desk_plug_energy
```

Same `devices` as the table and the same totals for today and this month, 8 devices at most. The dots go faster when the plug draws more. You can drag the plugs around, their places are kept in the browser.

## Limits

- Days and months follow the time zone set in Home Assistant, like its own statistics. If that zone is half an hour off (India for example), the first half hour of a month isn't counted, because the statistics are hourly.
- `subscription` is the fee of today, past months show it too.
- The form of the visual editor is in English only.
- If Home Assistant shows a "units changed" repair for an energy sensor, fix it first, or its month can come out empty.
- Tested on Home Assistant 2026.12.2.

At home I run an earlier French version of these cards, with six SONOFF S60ZBTPF plugs on ZHA. On that data, the table here gives the same kWh and cost for this month and the last one.

What changed between versions is in [CHANGELOG.md](CHANGELOG.md). The version in use shows in the browser console.

## Demo and tests

The screenshots use invented plugs. To see the cards without Home Assistant, run `python3 -m http.server` in this folder and open `http://localhost:8000/demo/` (`?light` and `?lang=fr` work too).

```sh
npm ci
npm test
```

Written with the help of [Claude Code](https://claude.com/claude-code).

## License

MIT, see [LICENSE](LICENSE).
