# Smart plug energy cards for Home Assistant

An integration for smart plugs that report power (W) and energy (kWh). It adds a Consumption page with the cost of each plug today and this month, and it knows your electricity plan: one price, off-peak hours, weekends, super off-peak hours or Tempo. In France the regulated prices and the Tempo colours are read for you. The text is in English or French.

![Consumption page in black and turquoise: cost per plug, plug switches, electricity plan and power graph](images/page.png)

[The same page on a phone](images/page-phone.png)

Each hour is charged at the price that applied at that hour. It only knows consumption, not solar panels or a battery.

## Install

You need Home Assistant 2026.12 or newer. If you have version 1, read [Coming from version 1](#coming-from-version-1) first.

1. In Settings > Marketplace (HACS), select "Add from link" and paste `https://github.com/Reznov6896/home-assistant-plug-energy-cards` (type Integration), then install it. The Marketplace asks you to connect a GitHub account if you haven't yet. By hand: copy `custom_components/plug_energy_cards` into the `custom_components` folder of your configuration and restart Home Assistant.
2. In Settings > Devices & services > Add integration, search for "Plug energy cards" and answer the questions about your plan.
3. In Settings > Dashboards > Add dashboard, pick "Plug energy" under Community dashboards.

Reload the browser page if the cards don't show up. There is no resource to add.

To move things around, click the pencil, then Take control in the menu of the window that opens, and it becomes a normal dashboard. To get the page as a tab of a dashboard you already have, add this under `views` in its raw configuration:

```yaml
- title: Consumption
  strategy:
    type: custom:plug-energy
```

In both cases the plugs come from the settings of the integration, unless you took control.

To use one card on its own, add a card to any dashboard, open the "By card" tab, search for "plug" and fill in the form. Or write the YAML below. A price or a fee typed as a number, and a plug that adds up several sensors, only work in YAML.

![Form of the plug energy table in the card editor](images/editor.png)

## The page

It lists every device that has a switch and a power sensor. To choose them yourself, or to add a meter without a switch, open the settings of the integration and go to the list of plugs, next to last step.

It is black and turquoise whatever the theme of your Home Assistant, and needs no theme or card from somewhere else. The side menu keeps your theme. If you want the page in your theme too, turn off "Black and turquoise" in the last step.

![Settings, the last step: black and turquoise, and the icon and the appliances of each plug](images/look.png)

The same step has an icon and a line of text for each plug, for what is plugged into it. When you leave the icon empty, the page takes the one you gave the switch in Home Assistant, or one that goes with the name (Fridge, TV, Water heater...), or a plug.

A card that you add to another dashboard follows the theme of that dashboard. Add `look: black` to get the colours of the page. Once you took control of the page, `top_bar: true` on its table is what makes the bar above it black.

## Electricity plan

![Electricity plan menu, open on a Tempo plan](images/plan.png)

Click the electricity plan on the page, under the plugs, to open its menu. The menu and the settings of the integration change the same thing. Prices are with tax.

| Setting | Choices |
| --- | --- |
| French tariffs | on by default if your home is in France. Off, the official prices and Tempo are gone and nothing is downloaded |
| Price | official French prices, prices you type, a price sensor you already have, or no price |
| Plan | same price all day, peak and off-peak, the same with weekends off-peak, super off-peak, Tempo |
| Contract power | 3 to 36 kVA, for the official prices |
| Hours | like `22:30-06:30` or `01:00-07:00, 12:30-14:30`, with other ones from April to October if yours change in summer |
| Subscription | monthly fee, added under the cost of the month |

![Setup, the step that asks for the plan](images/settings.png)

There are no regulated prices for the weekend and super off-peak plans, for a single price above 15 kVA or for Tempo at 3 kVA, so you type them.

When you switch to a plan with off-peak hours in the menu, fill in the hours too. Until then the price is unavailable and the status says that the hours are missing. The hours since the switch are corrected once you have.

With Tempo, a day runs from 6:00 to 6:00 and off-peak is 22:00 to 6:00. The colour of tomorrow is read from 11:00. If it can't be read, the price is unavailable until you pick the colour in the menu, and the hours already gone are then corrected.

If a source stops answering or sends something odd, the last prices stay. After three days you get a repair notice.

The integration also gives you entities for automations: the current price, the period (peak, off-peak...) and the Tempo colours of today and tomorrow. The price sensor works in the Energy dashboard too.

If you have an Anker 250W charging station (A2345), the [Anker Bluetooth integration](https://github.com/Reznov6896/anker-bluetooth-integration-a2345) can use the price sensor and the Plan list from here.

The official prices come from the [CRE files on data.gouv.fr](https://www.data.gouv.fr/fr/datasets/historique-des-tarifs-reglementes-de-vente-delectricite-pour-les-consommateurs-residentiels/), the colours from [api-couleur-tempo.fr](https://www.api-couleur-tempo.fr/), a community service. This project isn't affiliated with either of them. The CRE file can change a few weeks after the prices do. When it does, the hours since the change get the right price, up to 40 days back.

### How the cost is calculated

The table reads the long-term statistics of your energy sensors, which Home Assistant keeps after the recorder purges its history. Each hour is multiplied by the average price recorded for that hour. If your price changes at half past, that hour gets the average of the two.

The integration records its price in the same statistics. When Home Assistant was off, or when a Tempo colour came late, it writes the missing hours afterwards (up to 31 days back). When you install it, it also writes the prices since the 1st of the month, assuming you had the same contract all along. Earlier months use the current price, and the card says so.

What a plug used while Home Assistant was off is counted in the hour it came back, at the price of that hour. Home Assistant keeps energy that way.

## Coming from version 1

The repository was a dashboard card, it is now an integration. The Marketplace shows version 2 as an update of the card, but that update fails and version 1 stays. You have to swap them once, your dashboards don't change.

1. In Settings > Marketplace, uninstall Plug energy cards, then remove it from the list in the menu > Custom repositories. If you had copied the file by hand, delete it from Settings > Dashboards > menu > Resources instead.
2. Install version 2 as described above.

Cards that have a `price` keep it. A table without `price` showed kWh only, it now shows the cost too: add `price: false` to keep it as it was. You can remove `price`, `price_history` and `subscription` to use the plan of the integration, but its price history starts on the 1st of the month you install it.

The Marketplace doesn't accept the link while version 1 is still in its list. If the old file is still loaded after that, a repair notice tells you which one to remove.

## Plug energy table

![Plug energy table: power now, cost today and this month, one row per plug](images/table.png)

```yaml
type: custom:plug-energy-table
title: Smart plugs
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
| `price` | price per kWh, a sensor (`EUR/kWh`, `EUR/MWh`, `ct/kWh`...) or a number like `0.21`, never in cents. Without it the plan of the integration is used, `false` shows kWh only |
| `price_history` | a sensor with the recorded price, if it isn't the one in `price` |
| `subscription` | monthly fee, an entity or a number, shown on top of the month's cost. The plan's one if there is no `price` |
| `currency` | code like `EUR`, default is the currency set in Home Assistant, or the euro with the official prices |
| `title`, `icon` | header of the card |
| `look` | `black` for the colours of the page, without it the card follows your theme. The other cards have it too |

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

The line is rounded up to 24 h. There the graph uses the recorder history, averaged over 5 minutes (6 h) or 15 minutes (24 h). A kettle that runs for 3 minutes shows lower than its real power there. For 7 d and 30 d it uses hourly means, so the sensors need `state_class: measurement`.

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

Same `devices` as the table and the same totals for today and this month, 8 devices at most. The dots go faster when the plug draws more. You can drag the plugs around (on a phone, start sideways), their places are kept in the browser.

## Plug switches and electricity plan

```yaml
type: custom:plug-switches
switches:
  - name: Desk
    switch: switch.desk_plug
    power: sensor.desk_plug_power
```

One button per plug. It asks before switching, add `confirm: false` if you don't want that. `title` and `icon` are the line above the buttons. Each plug can have an `icon`, and a `color` for its ring (`blue`, `#42a5f5`...).

```yaml
type: custom:plug-electricity-plan
```

The plan menu. Its options are `title`, `icon` and `look`.

## Limits

- Days and months follow the time zone set in Home Assistant, like its own statistics. If that zone is half an hour off (India for example), the first half hour of a month isn't counted, because the statistics are hourly.
- The subscription is the fee of today, past months show it too.
- The form of the visual editor is in English only.
- A power sensor that is unavailable is left out of the total.
- If Home Assistant shows a "units changed" repair for an energy sensor, fix it first, or its month can come out empty.
- Public holidays aren't off-peak, only Saturday and Sunday are, with the weekend plan.
- If the energy counter of a plug drops to 0 for a few seconds and comes back, the whole counter is added to that day. Home Assistant records it that way, the card only reads it. To put it right, go to Settings > Tools > Statistics and use the "Adjust sum" button at the end of the row of that sensor. A counter that starts again from 0 for good is fine.

Version 2 was tested on a throwaway Home Assistant 2026.12.2 that copied the live readings and the statistics of six real SONOFF S60ZBTPF plugs on ZHA. The kWh of this month and the last one matched a separate calculation to within 0.001 kWh, and the cost to the cent, with the official single price. Off-peak hours and Tempo were tested with simulated plugs. It has not run yet on the Home Assistant the plugs are paired with.

What changed between versions is in [CHANGELOG.md](CHANGELOG.md). The version in use shows in the browser console.

## Demo and tests

The screenshots use invented plugs. To see the cards without Home Assistant, clone the repository, run `python3 -m http.server` in its folder and open `http://localhost:8000/demo/` (`?light` and `?lang=fr` work too).

The tests need Node 24 and Python 3.14:

```sh
npm ci
npm test                              # cards
pip install -r requirements_test.txt
pytest                                # integration
```

Written with the help of [Claude Code](https://claude.com/claude-code).

## License

MIT, see [LICENSE](LICENSE).
