"""The off-peak hours."""

from homeassistant.components.text import TextEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import DOMAIN, HOURS_KEYS
from .entity import PlanEntity, entity_keys
from .plan import PlanConfigEntry
from .tariff import parse_ranges

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant, entry: PlanConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    """Add the hours if the plan can have some."""
    keys = entity_keys(entry.options)
    async_add_entities(HoursText(entry.runtime_data, key) for key in HOURS_KEYS if key in keys)


class HoursText(PlanEntity, TextEntity):
    """Time ranges, like 22:00-06:00, 12:30-14:00."""

    _attr_entity_category = EntityCategory.CONFIG
    _attr_native_max = 100

    def __init__(self, plan, key: str) -> None:
        """Remember which hours they are."""
        super().__init__(plan, key)
        self._key = key

    @property
    def native_value(self) -> str:
        """Return the ranges."""
        return self.plan.options.get(self._key) or ""

    async def async_set_value(self, value: str) -> None:
        """Keep the ranges if they can be read."""
        try:
            parse_ranges(value)
        except ValueError as err:
            raise ServiceValidationError(
                translation_domain=DOMAIN, translation_key="invalid_hours"
            ) from err
        self.plan.async_set(**{self._key: value.strip()})
