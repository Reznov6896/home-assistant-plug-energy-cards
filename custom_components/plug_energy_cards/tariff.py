"""Which price applies at a given time. No Home Assistant in here, so it can be tested alone."""

from collections.abc import Callable
import csv
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
import io
from math import gcd
import re
from typing import Any

PLAN_BASE = "base"
PLAN_OFF_PEAK = "off_peak"
PLAN_WEEKEND = "off_peak_weekend"
PLAN_SUPER = "super_off_peak"
PLAN_TEMPO = "tempo"

COLOURS = ("blue", "white", "red")

# the prices each plan needs
PLAN_PRICES = {
    PLAN_BASE: ("base",),
    PLAN_OFF_PEAK: ("peak", "off_peak"),
    PLAN_WEEKEND: ("peak", "off_peak"),
    PLAN_SUPER: ("peak", "off_peak", "super_off_peak"),
    PLAN_TEMPO: tuple(f"tempo_{c}_{p}" for c in COLOURS for p in ("off_peak", "peak")),
}
PRICE_KEYS = tuple(dict.fromkeys(key for keys in PLAN_PRICES.values() for key in keys))

TEMPO_OFF_PEAK = ((22 * 60, 6 * 60),)
TEMPO_DAY_STARTS = 6  # a Tempo day runs from 6:00 to 6:00

RANGE = re.compile(r"([01]\d|2[0-3]):([0-5]\d)-(?:([01]\d|2[0-3]):([0-5]\d)|24:00)")

type Ranges = tuple[tuple[int, int], ...]


class SourceError(Exception):
    """A public source answered something that can't be used."""


def parse_ranges(text: str | None) -> Ranges:
    """Read "22:00-06:00, 12:30-14:00" as minutes of the day."""
    ranges = []
    for part in (text or "").replace(" ", "").split(","):
        if not part:
            continue
        if not (match := RANGE.fullmatch(part)):
            raise ValueError(f"not a time range: {part}")
        start = int(match[1]) * 60 + int(match[2])
        end = 0 if match[3] is None else int(match[3]) * 60 + int(match[4])
        if start == end:
            raise ValueError(f"empty time range: {part}")
        ranges.append((start, end))
    return tuple(ranges)


def in_ranges(ranges: Ranges, minute: int) -> bool:
    """Tell if a minute of the day is in one of the ranges, which may go past midnight."""
    return any(
        start <= minute < end if start < end else minute >= start or minute < end
        for start, end in ranges
    )


def tempo_day(local: datetime) -> date:
    """Return the date whose colour applies: before 6:00 it is still the day before."""
    return local.date() - timedelta(days=local.hour < TEMPO_DAY_STARTS)


@dataclass(frozen=True)
class Hours:
    """The off-peak hours of a contract."""

    off_peak: Ranges = ()
    off_peak_summer: Ranges = ()  # April to October, empty = same as the rest of the year
    super_off_peak: Ranges = ()


def hours_missing(plan: str, hours: Hours) -> bool:
    """Tell if the plan needs hours that aren't filled in."""
    if plan == PLAN_SUPER and not hours.super_off_peak:
        return True
    return plan in (PLAN_OFF_PEAK, PLAN_WEEKEND, PLAN_SUPER) and not hours.off_peak


def period_at(plan: str, hours: Hours, local: datetime) -> str:
    """Return base, peak, off_peak or super_off_peak."""
    minute = local.hour * 60 + local.minute
    if plan == PLAN_BASE:
        return "base"
    if plan == PLAN_TEMPO:
        return "off_peak" if in_ranges(TEMPO_OFF_PEAK, minute) else "peak"
    if plan == PLAN_SUPER and in_ranges(hours.super_off_peak, minute):
        return "super_off_peak"
    if plan == PLAN_WEEKEND and local.weekday() >= 5:
        return "off_peak"
    summer = 4 <= local.month <= 10 and hours.off_peak_summer
    return "off_peak" if in_ranges(summer or hours.off_peak, minute) else "peak"


def price_key_at(
    plan: str, hours: Hours, local: datetime, colour_of: Callable[[date], str | None]
) -> str | None:
    """Return the name of the price that applies, None without the hours or the Tempo colour."""
    if hours_missing(plan, hours):
        return None
    period = period_at(plan, hours, local)
    if plan != PLAN_TEMPO:
        return period
    colour = colour_of(tempo_day(local))
    return f"tempo_{colour}_{period}" if colour else None


def minutes_between_changes(hours: Hours, offset: int) -> int:
    """Return how far apart two prices can be. offset: minutes of the time zone."""
    ranges = (*hours.off_peak, *hours.off_peak_summer, *hours.super_off_peak)
    return gcd(60, offset, *(minute for edges in ranges for minute in edges))


def hour_mean(
    start: datetime, price_at: Callable[[datetime], float | None], step: int = 1
) -> float | None:
    """Return the mean price of an hour, None if a part of it is unknown.

    The price is read every step minutes.
    Minutes are counted in UTC, so the night the clocks change is right too.
    """
    total = 0.0
    start = start.astimezone(UTC)
    for minute in range(0, 60, step):
        if (price := price_at(start + timedelta(minutes=minute))) is None:
            return None
        total += price
    return round(total * step / 60, 6)


# ---------- official French prices (CRE, data.gouv.fr), one file per plan ----------

OFFICIAL_COLUMNS = {
    PLAN_BASE: {"base": "PART_VARIABLE_TTC"},
    PLAN_OFF_PEAK: {"peak": "PART_VARIABLE_HP_TTC", "off_peak": "PART_VARIABLE_HC_TTC"},
    PLAN_TEMPO: {
        f"tempo_{colour}_{period}": f"PART_VARIABLE_{hours}{name}_TTC"
        for colour, name in zip(COLOURS, ("Bleu", "Blanc", "Rouge"), strict=True)
        for period, hours in (("off_peak", "HC"), ("peak", "HP"))
    },
}


@dataclass(frozen=True)
class OfficialPrices:
    """The regulated prices between two dates, tax included."""

    start: date
    end: date | None
    fee: float  # per month
    prices: dict[str, float]

    def as_dict(self) -> dict[str, Any]:
        """Return what is written to disk."""
        end = self.end.isoformat() if self.end else None
        return {"start": self.start.isoformat(), "end": end, "fee": self.fee, "prices": self.prices}

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> OfficialPrices:
        """Read back what was written to disk."""
        end = date.fromisoformat(data["end"]) if data["end"] else None
        return cls(date.fromisoformat(data["start"]), end, data["fee"], data["prices"])


def _number(text: str) -> float:
    return float(text.strip().replace(",", "."))


def _day(text: str) -> date | None:
    return datetime.strptime(text.strip(), "%d/%m/%Y").date() if text.strip() else None


def parse_official(text: str, plan: str, power: int) -> list[OfficialPrices]:
    """Read the file of a plan. An empty list means no regulated price for that power."""
    try:
        return _parse_official(text, plan, power)
    except csv.Error as err:
        raise SourceError(f"not a CSV file: {err}") from err


def _parse_official(text: str, plan: str, power: int) -> list[OfficialPrices]:
    columns = OFFICIAL_COLUMNS[plan]
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")), delimiter=";")
    needed = {"DATE_DEBUT", "DATE_FIN", "P_SOUSCRITE", "PART_FIXE_TTC", *columns.values()}
    if missing := needed - set(reader.fieldnames or ()):
        raise SourceError(f"columns missing: {', '.join(sorted(missing))}")
    found, lines = [], 0
    for line in reader:
        lines += 1
        try:
            if int(_number(line["P_SOUSCRITE"])) != power or not line["PART_FIXE_TTC"].strip():
                continue  # another power, or a period where this one wasn't sold
            row = OfficialPrices(
                _day(line["DATE_DEBUT"]) or date.min,
                _day(line["DATE_FIN"]),
                round(_number(line["PART_FIXE_TTC"]) / 12, 2),
                {key: _number(line[column]) for key, column in columns.items()},
            )
        except (AttributeError, TypeError, ValueError) as err:
            raise SourceError(f"line {lines + 1} can't be read") from err
        if not 0 < row.fee < 500 or not all(0 < price < 2 for price in row.prices.values()):
            raise SourceError(f"line {lines + 1} has a price that makes no sense")
        found.append(row)
    if not lines:
        raise SourceError("empty file")
    return sorted(found, key=lambda row: row.start)


def official_on(rows: list[OfficialPrices], day: date) -> OfficialPrices | None:
    """Return the prices of a day. After the last known period, the last ones stay."""
    return next((row for row in reversed(rows) if row.start <= day), None)


def parse_colour(answer: Any, day: date) -> str | None:
    """Read the colour of a day, None if it isn't out yet."""
    if not isinstance(answer, dict) or answer.get("dateJour") != day.isoformat():
        raise SourceError(f"no answer for {day}")
    code = answer.get("codeJour")
    if code == 0:
        return None
    if code not in (1, 2, 3) or isinstance(code, bool):
        raise SourceError(f"unknown colour code: {code}")
    return COLOURS[code - 1]
