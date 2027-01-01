"""Read the public sources now."""

from homeassistant.components.button import ButtonEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .entity import PlanEntity, entity_keys
from .plan import PlanConfigEntry

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant, entry: PlanConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    """Add the button of the French part."""
    if "refresh" in entity_keys(entry.options):
        async_add_entities([RefreshButton(entry.runtime_data, "refresh")])


class RefreshButton(PlanEntity, ButtonEntity):
    """Read the prices and the colours again."""

    _attr_entity_category = EntityCategory.DIAGNOSTIC

    async def async_press(self) -> None:
        """Ask the sources."""
        await self.plan.async_refresh(force=True)
