"""The electricity plan: settings, official prices, Tempo colours, and the price that applies."""

from datetime import UTC, date, datetime, time, timedelta
from functools import lru_cache
import logging
from typing import Any

from aiohttp import ClientError, ClientTimeout

from homeassistant.components.recorder.models import StatisticData, StatisticMeanType
from homeassistant.components.recorder.statistics import async_import_statistics
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import async_track_time_change, async_track_time_interval
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import (
    CONF_FRENCH,
    CONF_PLAN,
    CONF_POWER,
    CONF_SOURCE,
    CONF_SUBSCRIPTION,
    DOMAIN,
    HOURS_KEYS,
    SOURCE_MANUAL,
    SOURCE_OFFICIAL,
    price_option,
)
from .tariff import (
    OFFICIAL_COLUMNS,
    PLAN_BASE,
    PLAN_PRICES,
    PLAN_TEMPO,
    TEMPO_DAY_STARTS,
    Hours,
    OfficialPrices,
    SourceError,
    hour_mean,
    hours_missing,
    minutes_between_changes,
    official_on,
    parse_colour,
    parse_official,
    parse_ranges,
    period_at,
    price_key_at,
    tempo_day,
)

_LOGGER = logging.getLogger(__name__)

# official files of the French energy regulator (CRE)
OFFICIAL_URL = "https://www.data.gouv.fr/fr/datasets/r/{}"
OFFICIAL_FILES = {
    "base": "c13d05e5-9e55-4d03-bf7e-042a2ade7e49",
    "off_peak": "f7303b3a-93c7-4242-813d-84919034c416",
    "tempo": "0c3d1d36-c412-4620-8566-e5cbb4fa2b5a",
}
COLOUR_URL = "https://www.api-couleur-tempo.fr/api/jourTempo/{}"  # community service

CHECK_EVERY = timedelta(minutes=30)
PRICES_EVERY = timedelta(hours=24)
COLOUR_OF_TOMORROW_HOUR = 11  # it comes out around that time
SOURCE_DOWN_AFTER = timedelta(days=3)
KEEP_DAYS = 40
CORRECT_DAYS = 31  # how far back recorded prices are put right
RECORDER_NEEDS = timedelta(minutes=1)  # it writes an hour 10 seconds after its end
TIMEOUT = ClientTimeout(total=30)

type PlanConfigEntry = ConfigEntry[ElectricityPlan]
type Options = dict[str, Any]


class ElectricityPlan:
    """What the entities read. The options of the entry are the only place settings are kept."""

    def __init__(self, hass: HomeAssistant, entry: PlanConfigEntry) -> None:
        """Start with nothing known."""
        self.hass = hass
        self.entry = entry
        self.price_entity_id: str | None = None
        self.last_update: datetime | None = None
        self.failed = False  # the last read of a source went wrong
        self._store: Store[dict[str, Any]] = Store(hass, 1, DOMAIN)
        self._official: dict[str, list[OfficialPrices]] = {}  # per plan and power
        self._official_read: dict[str, datetime] = {}
        self._colours: dict[str, str] = {}
        self._picked: dict[str, str] = {}  # colours chosen by hand, they win for their day
        self._past: list[tuple[datetime, Options]] = []  # settings, each with the time they began
        self._exact_until: datetime | None = None  # recorded prices are right until then
        self._new_prices_from: datetime | None = None  # official prices that came out late
        self._failing_since: datetime | None = None
        self._listeners: set[CALLBACK_TYPE] = set()

    # ---------- settings ----------

    @property
    def options(self) -> Options:
        """Return the current settings."""
        return dict(self.entry.options)

    @property
    def tempo(self) -> bool:
        """Tell if the Tempo colours are needed."""
        options = self.options
        tempo = options.get(CONF_PLAN) == PLAN_TEMPO and options.get(CONF_FRENCH, False)
        return tempo and _is_computed(options)  # the plan stays in the settings with another price

    @callback
    def async_set(self, **changes: Any) -> None:
        """Change settings from an entity."""
        options = self.options
        if (
            changes.get(CONF_SOURCE) == SOURCE_MANUAL
            and options.get(CONF_SOURCE) == SOURCE_OFFICIAL
            and (row := self._official_row(options, dt_util.now().date()))
        ):
            # typed prices start from the official ones
            options |= {price_option(key): price for key, price in row.prices.items()}
            options[CONF_SUBSCRIPTION] = row.fee
        options |= changes
        self.hass.config_entries.async_update_entry(self.entry, options=options)
        self._remember_settings()
        if set(HOURS_KEYS) & changes.keys():
            self.async_correct_history()
        self.async_notify()
        if {CONF_SOURCE, CONF_PLAN, CONF_POWER} & changes.keys():
            self.entry.async_create_task(self.hass, self.async_refresh())

    @callback
    def _remember_settings(self) -> None:
        now = dt_util.utcnow()
        if not self._past or self._past[-1][1] != self.options:
            self._past.append((now, self.options))
        if not _lacks_hours(self.options):
            # hours typed after the plan was chosen count from that choice
            hours = {key: self.options.get(key) for key in HOURS_KEYS}
            for i in range(len(self._past) - 2, -1, -1):
                start, options = self._past[i]
                if options.get(CONF_PLAN) != self.options.get(CONF_PLAN):
                    break
                if not _lacks_hours(options):
                    break
                self._past[i] = (start, options | hours)
        # the one in force KEEP_DAYS ago is the oldest that can still be asked for
        limit = now - timedelta(days=KEEP_DAYS)
        while len(self._past) > 1 and self._past[1][0] < limit:
            self._past.pop(0)
        self._save()

    def _options_at(self, when: datetime) -> Options:
        return next((o for start, o in reversed(self._past) if start <= when), self._past[0][1])

    # ---------- prices ----------

    def _official_row(self, options: Options, day: date) -> OfficialPrices | None:
        if options.get(CONF_SOURCE) != SOURCE_OFFICIAL:
            return None
        return official_on(self._official.get(_contract(options), []), day)

    def _uses_official(self, options: Options) -> bool:
        """Some plans have no official price, nor do some powers: these are typed."""
        return _wants_official(options) and self._official.get(_contract(options)) != []

    @property
    def has_official_prices(self) -> bool:
        """Tell if the prices are the official ones, so not for typing."""
        return self._uses_official(self.options)

    def price(self, key: str) -> float | None:
        """Return one of the prices of the plan, official or typed."""
        if self.has_official_prices and key in PLAN_PRICES[self.options[CONF_PLAN]]:
            row = self._official_row(self.options, dt_util.now().date())
            return row.prices[key] if row else None
        return self.options.get(price_option(key))

    @property
    def subscription(self) -> float | None:
        """Return the monthly fee."""
        if self.has_official_prices:
            row = self._official_row(self.options, dt_util.now().date())
            return row.fee if row else None
        return self.options.get(CONF_SUBSCRIPTION)

    def _price_at(self, when: datetime, options: Options) -> float | None:
        local = dt_util.as_local(when)
        plan = options.get(CONF_PLAN, PLAN_BASE)
        key = price_key_at(plan, _hours(options), local, self.colour)
        if key is None:
            return None
        if self._uses_official(options):
            row = self._official_row(options, local.date())
            return row.prices[key] if row else None
        return options.get(price_option(key))

    @property
    def current_price(self) -> float | None:
        """Return the price that applies now."""
        return self._price_at(dt_util.utcnow(), self.options)

    @property
    def period(self) -> str | None:
        """Return base, peak, off_peak or super_off_peak, None while the hours are missing."""
        options = self.options
        if _lacks_hours(options):
            return None
        return period_at(options.get(CONF_PLAN, PLAN_BASE), _hours(options), dt_util.now())

    # ---------- Tempo colours ----------

    def colour(self, day: date) -> str | None:
        """Return the colour of a day."""
        return self._picked.get(day.isoformat()) or self._colours.get(day.isoformat())

    @callback
    def async_pick_colour(self, day: date, colour: str) -> None:
        """Set the colour of a day by hand."""
        self._picked[day.isoformat()] = colour
        # the hours of that day already recorded get the right price too
        began = datetime.combine(day, time(TEMPO_DAY_STARTS), dt_util.get_default_time_zone())
        self._exact_until = min(self._exact_until, began.astimezone(UTC))
        self.async_correct_history()
        self._save()
        self.async_notify()

    # ---------- start and stop ----------

    async def async_setup(self) -> None:
        """Read what was kept, then start the timers."""
        data = await self._store.async_load() or {}
        for contract, rows in data.get("official", {}).items():
            self._official[contract] = [OfficialPrices.from_dict(row) for row in rows]
        self._official_read = {c: _time(when) for c, when in data.get("official_read", {}).items()}
        self._colours = data.get("colours", {})
        self._picked = data.get("picked", {})
        self._past = [(_time(start), options) for start, options in data.get("past", [])]
        # the contract is taken as the same since the 1st, so the first month has its prices
        month = dt_util.as_utc(dt_util.start_of_local_day().replace(day=1))
        self._past = self._past or [(month, self.options)]
        self._exact_until = _time(data.get("exact_until")) or month
        self.last_update = _time(data.get("last_update"))
        self._failing_since = _time(data.get("failing_since"))
        self.failed = self._failing_since is not None
        self._remember_settings()

        entry = self.entry
        entry.async_on_unload(
            async_track_time_change(self.hass, self._async_every_minute, second=0)
        )
        entry.async_on_unload(
            async_track_time_change(self.hass, self._async_every_hour, minute=10, second=0)
        )
        entry.async_on_unload(
            async_track_time_interval(self.hass, self._async_check_sources, CHECK_EVERY)
        )
        entry.async_on_unload(async_at_started(self.hass, self._async_started))
        entry.async_create_background_task(self.hass, self.async_refresh(), "first refresh")

    async def _async_started(self, hass: HomeAssistant) -> None:
        self.async_correct_history()

    async def async_unload(self) -> None:
        """Write what is known, a reload starts from it."""
        await self._store.async_save(self._to_save())

    async def async_forget(self) -> None:
        """Remove what was kept."""
        await self._store.async_remove()

    @callback
    def async_add_listener(self, listener: CALLBACK_TYPE) -> CALLBACK_TYPE:
        """Call back when a price, a colour or a setting changes."""
        self._listeners.add(listener)
        return lambda: self._listeners.discard(listener)

    @callback
    def async_notify(self) -> None:
        """Update the entities."""
        for listener in list(self._listeners):
            listener()

    @callback
    def _async_every_minute(self, now: datetime) -> None:
        self.async_notify()

    @callback
    def _async_every_hour(self, now: datetime) -> None:
        self.async_correct_history()

    # ---------- recorded prices ----------

    @callback
    def async_correct_history(self) -> None:
        """Write the price of the hours that just ended, from the settings of that time.

        The recorder does it too, but it repeats the last price for the time Home Assistant was
        stopped, and has nothing for the hours before the colour of a Tempo day was known.
        """
        # an hour written before the recorder does it makes it drop that hour for every sensor
        now = dt_util.utcnow() - RECORDER_NEEDS
        if not _is_computed(self.options):
            self._exact_until = now
            return
        if not self.price_entity_id or "recorder" not in self.hass.config.components:
            return
        this_hour = _hour_of(now)
        hour = max(_hour_of(self._exact_until), this_hour - timedelta(days=CORRECT_DAYS))
        if self._new_prices_from:
            hour = min(hour, _hour_of(max(self._new_prices_from, self._past[0][0])))
            self._new_prices_from = None
        rows: list[StatisticData] = []
        unknown = None  # first hour that still has no price, tried again next time
        while hour < this_hour:
            start, hour = hour, hour + timedelta(hours=1)
            options = self._options_at(start)
            if not _is_computed(options):
                continue  # the price of another sensor, already recorded
            step = 1  # settings changed in that hour: minute by minute
            if self._options_at(hour) is options:
                offset = int(dt_util.as_local(start).utcoffset().total_seconds() // 60)
                step = minutes_between_changes(_hours(options), offset)
            mean = hour_mean(start, lambda when: self._price_at(when, self._options_at(when)), step)
            if mean is not None:
                rows.append(StatisticData(start=start, mean=mean, min=mean, max=mean))
            elif (
                _wants_official(options)
                or options.get(CONF_PLAN) == PLAN_TEMPO
                or _lacks_hours(self._options_at(hour))
                or _lacks_hours(options)
            ):
                unknown = unknown or start
        if rows:
            async_import_statistics(
                self.hass,
                {
                    "source": "recorder",
                    "statistic_id": self.price_entity_id,
                    "name": None,
                    "unit_of_measurement": self.unit,
                    "unit_class": None,
                    "mean_type": StatisticMeanType.ARITHMETIC,
                    "has_sum": False,
                },
                rows,
            )
        self._exact_until = unknown or now
        self._save()

    @property
    def unit(self) -> str:
        """Return the unit of the price."""
        euro = self.options.get(CONF_SOURCE) == SOURCE_OFFICIAL
        return f"{'EUR' if euro else self.hass.config.currency}/kWh"

    # ---------- public sources ----------

    async def _async_check_sources(self, now: datetime) -> None:
        await self.async_refresh()

    async def async_refresh(self, force: bool = False) -> None:
        """Read the official prices and the colours, if they are needed and not known yet."""
        if not self._needs_source:
            if self.failed:
                self._failing_since, self.failed = None, False
                ir.async_delete_issue(self.hass, DOMAIN, "source_down")
                self._save()
                self.async_notify()
            return
        errors, answered = [], False
        for part in (self._async_read_prices, self._async_read_colours):
            try:
                answered = await part(force) or answered
            except (ClientError, TimeoutError, SourceError, ValueError) as err:
                errors.append(f"{type(err).__name__}: {err}")
        now = dt_util.utcnow()
        if errors:
            if not self.failed:
                _LOGGER.warning("Prices or colours not updated, keeping the last ones: %s", errors)
            self._failing_since = self._failing_since or now
        elif answered:
            self._failing_since = None
        if answered and not errors:
            self.last_update = now
            self.async_correct_history()
        self.failed = self._failing_since is not None
        if self.failed and now - self._failing_since > SOURCE_DOWN_AFTER:
            ir.async_create_issue(
                self.hass,
                DOMAIN,
                "source_down",
                is_fixable=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key="source_down",
                translation_placeholders={"since": self._failing_since.date().isoformat()},
            )
        elif not self.failed:
            ir.async_delete_issue(self.hass, DOMAIN, "source_down")
        self._save()
        self.async_notify()

    @property
    def _needs_source(self) -> bool:
        french = self.options.get(CONF_FRENCH, False)
        return french and (_wants_official(self.options) or self.tempo)

    async def _async_read_prices(self, force: bool) -> bool:
        plan, power = self.options.get(CONF_PLAN), self.options.get(CONF_POWER)
        now = dt_util.utcnow()
        if not _wants_official(self.options) or not power:
            return False
        contract = _contract(self.options)
        last = self._official_read.get(contract)
        if last and not force and now - last < PRICES_EVERY:
            return False
        session = async_get_clientsession(self.hass)
        url = OFFICIAL_URL.format(OFFICIAL_FILES[plan])
        async with session.get(url, timeout=TIMEOUT, raise_for_status=True) as answer:
            text = (await answer.read()).decode("utf-8-sig")
        rows = await self.hass.async_add_executor_job(parse_official, text, plan, int(power))
        known = {(row.start, *row.prices.values()) for row in self._official.get(contract, [])}
        late = [row.start for row in rows if (row.start, *row.prices.values()) not in known]
        if known and late:
            # the file can change weeks after the prices, the hours since then are put right
            first = max(min(late), dt_util.now().date() - timedelta(days=KEEP_DAYS))
            began = datetime.combine(first, time(), dt_util.get_default_time_zone())
            self._new_prices_from = began.astimezone(UTC)
        self._official[contract], self._official_read[contract] = rows, now
        return True

    async def _async_read_colours(self, force: bool) -> bool:
        if not self.tempo:
            return False
        local = dt_util.now()
        today = tempo_day(local)
        days = [today, today + timedelta(days=1)]
        if local.date() == today and local.hour < COLOUR_OF_TOMORROW_HOUR:
            days.pop()  # not out yet
        # then the days of an outage, needed to correct the recorded prices
        day = max(tempo_day(dt_util.as_local(self._exact_until)), today - timedelta(CORRECT_DAYS))
        while day < today:
            days.append(day)
            day += timedelta(days=1)
        session = async_get_clientsession(self.hass)
        answered = False
        for day in days:
            if day.isoformat() in self._colours and not force:
                continue
            url = COLOUR_URL.format(day.isoformat())
            async with session.get(url, timeout=TIMEOUT, raise_for_status=True) as answer:
                colour = parse_colour(await answer.json(content_type=None), day)
            answered = True
            if colour:
                self._colours[day.isoformat()] = colour
        return answered

    # ---------- disk ----------

    @callback
    def _save(self) -> None:
        self._store.async_delay_save(self._to_save, 5)

    def _to_save(self) -> dict[str, Any]:
        oldest = (dt_util.now().date() - timedelta(days=KEEP_DAYS)).isoformat()
        return {
            "official": {c: [row.as_dict() for row in rows] for c, rows in self._official.items()},
            "official_read": {c: _text(when) for c, when in self._official_read.items()},
            "colours": {day: c for day, c in self._colours.items() if day >= oldest},
            "picked": {day: c for day, c in self._picked.items() if day >= oldest},
            "past": [(_text(start), options) for start, options in self._past],
            "exact_until": _text(self._exact_until),
            "last_update": _text(self.last_update),
            "failing_since": _text(self._failing_since),
        }

    # ---------- what the status sensor says ----------

    @property
    def status(self) -> str:
        """Return the state of the prices in one word."""
        options = self.options
        if _lacks_hours(options):
            return "no_hours"
        if self.tempo and self.colour(tempo_day(dt_util.now())) is None:
            return "no_colour"
        if self.failed:
            return "source_down"
        if self.has_official_prices:
            return "official" if _contract(options) in self._official else "waiting"
        if options.get(CONF_SOURCE) == SOURCE_OFFICIAL:
            return "no_official_price"
        return "typed"


@lru_cache(maxsize=32)
def _read_hours(off_peak: str, off_peak_summer: str, super_off_peak: str) -> Hours:
    return Hours(*(parse_ranges(text) for text in (off_peak, off_peak_summer, super_off_peak)))


def _hours(options: Options) -> Hours:
    return _read_hours(*(options.get(key) or "" for key in HOURS_KEYS))


def _lacks_hours(options: Options) -> bool:
    return _is_computed(options) and hours_missing(
        options.get(CONF_PLAN, PLAN_BASE), _hours(options)
    )


def _is_computed(options: Options) -> bool:
    return options.get(CONF_SOURCE) in (SOURCE_OFFICIAL, SOURCE_MANUAL)


def _wants_official(options: Options) -> bool:
    return (
        options.get(CONF_SOURCE) == SOURCE_OFFICIAL and options.get(CONF_PLAN) in OFFICIAL_COLUMNS
    )


def _contract(options: Options) -> str:
    return f"{options.get(CONF_PLAN)} {options.get(CONF_POWER)}"


def _hour_of(when: datetime) -> datetime:
    return when.replace(minute=0, second=0, microsecond=0)


def _time(text: str | None) -> datetime | None:
    return datetime.fromisoformat(text).astimezone(UTC) if text else None


def _text(when: datetime | None) -> str | None:
    return when.isoformat() if when else None
