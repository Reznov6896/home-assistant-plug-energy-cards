"""What the entities have in common, and which ones the settings need."""

from collections.abc import Mapping
from typing import Any

from homeassistant.core import callback
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity import Entity

from .const import (
    CONF_FRENCH,
    CONF_PLAN,
    CONF_POWER,
    CONF_SOURCE,
    CONF_SUBSCRIPTION,
    DOMAIN,
    HOURS_KEYS,
    SOURCE_NONE,
    SOURCE_SENSOR,
    price_option,
)
from .plan import ElectricityPlan
from .tariff import PLAN_TEMPO, PRICE_KEYS


def entity_keys(options: Mapping[str, Any]) -> set[str]:
    """Return the entities to create. Those of the French part only exist when it is on."""
    source = options.get(CONF_SOURCE, SOURCE_NONE)
    if source == SOURCE_NONE:
        return set()
    if source == SOURCE_SENSOR:
        return {"price", CONF_SUBSCRIPTION}
    keys = {"price", "period", "status", CONF_SUBSCRIPTION, CONF_PLAN, *HOURS_KEYS}
    keys |= {price_option(key) for key in PRICE_KEYS if not key.startswith(PLAN_TEMPO)}
    if options.get(CONF_FRENCH, False):
        keys |= {price_option(key) for key in PRICE_KEYS}
        keys |= {CONF_SOURCE, CONF_POWER, "tempo_today", "tempo_tomorrow"}
        keys |= {"last_update", "refresh"}
    return keys


class PlanEntity(Entity):
    """An entity that shows a part of the plan."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, plan: ElectricityPlan, key: str) -> None:
        """Name the entity after its key."""
        self.plan = plan
        self._attr_translation_key = key
        self._attr_unique_id = key
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, "plan")},
            translation_key="plan",
            entry_type=DeviceEntryType.SERVICE,
        )

    async def async_added_to_hass(self) -> None:
        """Follow the plan."""
        self.async_on_remove(self.plan.async_add_listener(self._async_plan_changed))

    @callback
    def _async_plan_changed(self) -> None:
        self.async_write_ha_state()
