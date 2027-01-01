"""The choices of the plan, and the Tempo colours."""

from datetime import date, timedelta

from homeassistant.components.select import SelectEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util import dt as dt_util

from .const import (
    CONF_FRENCH,
    CONF_PLAN,
    CONF_POWER,
    CONF_SOURCE,
    PLANS,
    POWERS,
    SOURCE_MANUAL,
    SOURCE_OFFICIAL,
)
from .entity import PlanEntity, entity_keys
from .plan import PlanConfigEntry
from .tariff import COLOURS, PLAN_TEMPO, tempo_day

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant, entry: PlanConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    """Add the choices the settings need."""
    plan, keys = entry.runtime_data, entity_keys(entry.options)
    french = entry.options.get(CONF_FRENCH, False)
    choices = {
        CONF_SOURCE: [SOURCE_OFFICIAL, SOURCE_MANUAL],
        CONF_PLAN: [p for p in PLANS if french or p != PLAN_TEMPO],
        CONF_POWER: POWERS,
    }
    entities: list[SelectEntity] = [
        SettingSelect(plan, key, options) for key, options in choices.items() if key in keys
    ]
    for key, days in (("tempo_today", 0), ("tempo_tomorrow", 1)):
        if key in keys:
            entities.append(ColourSelect(plan, key, days))
    async_add_entities(entities)


class SettingSelect(PlanEntity, SelectEntity):
    """One setting of the plan."""

    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, plan, key: str, options: list[str]) -> None:
        """Keep the choices."""
        super().__init__(plan, key)
        self._key = key
        self._attr_options = options

    @property
    def current_option(self) -> str | None:
        """Return the choice."""
        return self.plan.options.get(self._key)

    async def async_select_option(self, option: str) -> None:
        """Change the setting."""
        self.plan.async_set(**{self._key: option})


class ColourSelect(PlanEntity, SelectEntity):
    """The colour of a Tempo day, read from the public service or picked by hand."""

    _attr_options = list(COLOURS)

    def __init__(self, plan, key: str, days: int) -> None:
        """Remember if it is today or tomorrow."""
        super().__init__(plan, key)
        self._days = days

    @property
    def _day(self) -> date:
        return tempo_day(dt_util.now()) + timedelta(days=self._days)

    @property
    def current_option(self) -> str | None:
        """Return the colour, None while it isn't known."""
        return self.plan.colour(self._day)

    async def async_select_option(self, option: str) -> None:
        """Use this colour for that day."""
        self.plan.async_pick_colour(self._day, option)
