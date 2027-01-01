"""The price that applies, hour by hour."""

from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from custom_components.plug_energy_cards.tariff import (
    Hours,
    SourceError,
    hour_mean,
    minutes_between_changes,
    official_on,
    parse_colour,
    parse_official,
    parse_ranges,
    period_at,
    price_key_at,
    tempo_day,
)

PARIS = ZoneInfo("Europe/Paris")
NIGHT = Hours(parse_ranges("22:00-06:00"))
FIXTURES = Path(__file__).parent / "fixtures"


def at(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=PARIS)


def official(plan: str) -> str:
    return (FIXTURES / f"{plan}.csv").read_text()


@pytest.mark.parametrize(
    ("time", "period"),
    [
        ("05:59", "off_peak"),
        ("06:00", "peak"),
        ("21:59", "peak"),
        ("22:00", "off_peak"),
        ("00:00", "off_peak"),
    ],
)
def test_range_past_midnight(time: str, period: str) -> None:
    assert period_at("off_peak", NIGHT, at(f"2026-12-29T{time}")) == period


def test_two_ranges_and_half_hours() -> None:
    hours = Hours(parse_ranges("01:30-07:00, 12:30-15:00"))
    found = [
        period_at("off_peak", hours, at(f"2026-12-29T{t}"))
        for t in ("01:29", "01:30", "12:29", "14:59", "15:00")
    ]
    assert found == ["peak", "off_peak", "peak", "off_peak", "peak"]


def test_until_midnight() -> None:
    assert parse_ranges("22:00-24:00") == ((1320, 0),)
    assert period_at("off_peak", Hours(((1320, 0),)), at("2026-12-29T00:00")) == "peak"
    assert parse_ranges("") == parse_ranges(None) == ()


@pytest.mark.parametrize(
    "text", ["22-6", "25:00-06:00", "22:00-22:00", "22:00/06:00", "22:60-06:00"]
)
def test_bad_ranges(text: str) -> None:
    with pytest.raises(ValueError):
        parse_ranges(text)


def test_summer_hours() -> None:
    hours = Hours(parse_ranges("22:00-06:00"), parse_ranges("11:00-17:00"))
    noon = [
        period_at("off_peak", hours, at(f"2026-{d}T12:00"))
        for d in ("03-31", "04-01", "10-31", "11-01")
    ]
    assert noon == ["peak", "off_peak", "off_peak", "peak"]
    assert (
        period_at("off_peak", NIGHT, at("2026-07-01T23:00")) == "off_peak"
    )  # no summer hours typed


def test_weekend_only_with_its_plan() -> None:
    saturday, monday = at("2026-12-26T12:00"), at("2026-12-28T12:00")
    assert period_at("off_peak_weekend", NIGHT, saturday) == "off_peak"
    assert period_at("off_peak_weekend", NIGHT, monday) == "peak"
    assert period_at("off_peak", NIGHT, saturday) == "peak"


def test_super_off_peak_comes_first() -> None:
    hours = Hours(parse_ranges("22:00-06:00"), (), parse_ranges("02:00-05:00"))
    found = [
        period_at("super_off_peak", hours, at(f"2026-12-29T{t}"))
        for t in ("01:59", "02:00", "05:00", "06:00")
    ]
    assert found == ["off_peak", "super_off_peak", "off_peak", "peak"]


def test_tempo_day_runs_from_6_to_6() -> None:
    colours = {date(2026, 12, 29): "blue", date(2026, 12, 30): "red"}
    found = [
        price_key_at("tempo", Hours(), at(t), colours.get)
        for t in (
            "2026-12-29T12:00",
            "2026-12-29T22:00",
            "2026-12-30T05:59",
            "2026-12-30T06:00",
            "2026-12-31T05:59",
        )
    ]
    assert found == [
        "tempo_blue_peak",
        "tempo_blue_off_peak",
        "tempo_blue_off_peak",
        "tempo_red_peak",
        "tempo_red_off_peak",
    ]
    assert price_key_at("tempo", Hours(), at("2026-12-31T06:00"), colours.get) is None
    assert tempo_day(at("2027-01-01T03:00")) == date(2026, 12, 31)


def mean(start: str, hours: Hours) -> float | None:
    prices = {"peak": 0.3, "off_peak": 0.1}
    return hour_mean(
        datetime.fromisoformat(start).replace(tzinfo=UTC),
        lambda when: prices[period_at("off_peak", hours, when.astimezone(PARIS))],
    )


def test_hour_cut_in_two() -> None:
    hours = Hours(parse_ranges("22:30-06:30"))
    assert mean("2026-12-29T20:00", hours) == 0.3
    assert mean("2026-12-29T21:00", hours) == pytest.approx(0.2)
    assert mean("2026-12-29T22:00", hours) == 0.1


def test_clock_changes() -> None:
    hours = Hours(parse_ranges("02:00-03:00"))
    # 25 October 2026: 2:00 to 3:00 comes twice, so two off-peak hours
    assert [mean(f"2026-10-2{h}:00", hours) for h in ("4T23", "5T00", "5T01", "5T02")] == [
        0.3,
        0.1,
        0.1,
        0.3,
    ]
    # 28 March 2027: it doesn't exist that night
    assert [mean(f"2027-03-28T0{h}:00", hours) for h in range(3)] == [0.3, 0.3, 0.3]


def test_unknown_minute_makes_the_hour_unknown() -> None:
    start = datetime(2026, 12, 29, tzinfo=UTC)
    assert hour_mean(start, lambda when: None if when.minute == 59 else 0.2) is None


def test_official_prices_of_each_period() -> None:
    rows = parse_official(official("base"), "base", 6)
    assert official_on(rows, date(2026, 7, 31)).prices == {"base": 0.194}
    assert official_on(rows, date(2026, 8, 1)).prices == {"base": 0.2001}
    assert official_on(rows, date(2026, 8, 1)).fee == 15.9
    assert official_on(rows, date(2030, 1, 1)).prices == {"base": 0.2001}
    assert official_on(rows, date(2010, 1, 1)) is None


def test_official_off_peak_and_tempo() -> None:
    row = official_on(parse_official(official("off_peak"), "off_peak", 6), date(2026, 12, 29))
    assert row.prices == {"peak": 0.2142, "off_peak": 0.1589}
    row = official_on(parse_official(official("tempo"), "tempo", 6), date(2026, 12, 29))
    assert row.prices["tempo_red_peak"] == 0.7295
    assert row.prices["tempo_blue_off_peak"] == 0.1356
    assert parse_official(official("tempo"), "tempo", 7) == []


@pytest.mark.parametrize(
    "text",
    [
        "",
        "<html>maintenance</html>",
        official("base").replace("PART_VARIABLE_TTC", "TTC"),
        official("base").splitlines()[0],
        official("base").replace("0,2001", "2001"),
        official("base").replace("0,2001", "0"),
        official("base").replace("0,2001", "n/a"),
        official("base").replace("01/08/2026", "2026-08-01"),
    ],
)
def test_bad_official_file(text: str) -> None:
    with pytest.raises(SourceError):
        parse_official(text, "base", 6)


def test_colour_answers() -> None:
    day = date(2026, 12, 30)
    good = {"dateJour": "2026-12-30", "codeJour": 3}
    assert parse_colour(good, day) == "red"
    assert parse_colour(good | {"codeJour": 0}, day) is None
    for bad in (
        good | {"codeJour": 9},
        good | {"codeJour": True},
        good | {"dateJour": "2026-12-29"},
        [],
        None,
        "x",
    ):
        with pytest.raises(SourceError):
            parse_colour(bad, day)


def test_a_day_costs_what_each_hour_cost() -> None:
    """A Tempo evening before a red day, added up by hand."""
    colours = {date(2026, 12, 29): "blue", date(2026, 12, 30): "red"}
    prices = parse_official(official("tempo"), "tempo", 6)[-1].prices
    start = at("2026-12-29T21:00").astimezone(UTC)
    means = [
        hour_mean(
            start + timedelta(hours=h),
            lambda w: prices[price_key_at("tempo", Hours(), w.astimezone(PARIS), colours.get)],
        )
        for h in range(10)
    ]
    assert means == [0.1654] + [0.1356] * 8 + [0.7295]


@pytest.mark.parametrize(
    ("ranges", "offset", "step"),
    [("22:00-06:00", 60, 60), ("22:30-06:30", 60, 30), ("22:38-06:38", 60, 2), ("", 330, 30)],
)
def test_hour_mean_reads_the_price_only_when_it_can_change(ranges, offset, step) -> None:
    hours = Hours(parse_ranges(ranges))
    assert minutes_between_changes(hours, offset) == step
    zone = timezone(timedelta(minutes=offset))

    def price(when: datetime) -> float:
        return {"peak": 0.3, "off_peak": 0.1}[period_at("off_peak", hours, when.astimezone(zone))]

    start = datetime(2026, 12, 29, tzinfo=UTC)
    for hour in range(24):
        begin = start + timedelta(hours=hour)
        assert hour_mean(begin, price, step) == hour_mean(begin, price)
