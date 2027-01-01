# Changelog

## 2.0.0 - 2027-01-01

The repository is now an integration. If you have version 1, the update shown by the Marketplace fails: uninstall the card, remove it from Custom repositories and add the repository again. Your dashboards don't change. See [Coming from version 1](README.md#coming-from-version-1).

- Electricity plan: one price, peak and off-peak, weekends, super off-peak or Tempo, or a price sensor you already have.
- Official French prices and Tempo colours, updated on their own. You can turn the French part off.
- Consumption page, in the list of new dashboards. It is black and turquoise, a setting keeps your theme instead. Each plug has its icon and a line for what is plugged into it.
- Two cards: plug switches and electricity plan.
- Power graph: rounded line, vertical marks and a dot on the last value.
- `look: black` gives any card the colours of the page. Without it, cards follow your theme as before.
- Power under 10 W always has one decimal, except on the plug switches card.
- The table uses the plan when it has no `price`. Add `price: false` for kWh only.
- Price history without holes: the hours Home Assistant was off get the price of that time. It starts on the 1st of the month you install it, assuming the same contract since then.
- The cards are loaded by the integration, there is no resource to add.

## 1.0.1 - 2026-12-26

- Power flow on a phone: the page scrolls when the finger starts on a plug. It used to move the plug. To move one, start sideways.
- Power graph on a phone: the difference from the average is under the other values, it was squeezed on the right.
- Table on a phone: today's kWh and cost no longer break in the middle.
- Table: Space opens a row, like Enter.

## 1.0.0 - 2026-12-23

- First release: plug energy table, plug power graph and plug power flow.
