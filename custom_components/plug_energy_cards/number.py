"""The prices and the monthly fee."""

from typing import Any

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import CONF_SUBSCRIPTION, DOMAIN, MAX_NUMBER, price_option
from .entity import PlanEntity, entity_keys
from .plan import PlanConfigEntry
from .tariff import PRICE_KEYS

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant, entry: PlanConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    """Add the prices the settings need."""
    plan, keys = entry.runtime_data, entity_keys(entry.options)
    entities: list[NumberEntity] = [
        PriceNumber(plan, key) for key in PRICE_KEYS if price_option(key) in keys
    ]
    if CONF_SUBSCRIPTION in keys:
        entities.append(SubscriptionNumber(plan, CONF_SUBSCRIPTION))
    async_add_entities(entities)


class PlanNumber(PlanEntity, NumberEntity):
    """A number that is typed, or comes from the official prices and then can't be changed."""

    _attr_entity_category = EntityCategory.CONFIG
    _attr_mode = NumberMode.BOX
    _attr_native_min_value = 0
    _attr_native_max_value = MAX_NUMBER
    _option: str

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Tell the card if the number can be typed."""
        return {"editable": not self.plan.has_official_prices}

    async def async_set_native_value(self, value: float) -> None:
        """Keep a typed number."""
        if self.plan.has_official_prices:
            raise ServiceValidationError(
                translation_domain=DOMAIN, translation_key="official_prices_in_use"
            )
        self.plan.async_set(**{self._option: value})


class PriceNumber(PlanNumber):
    """One of the prices of a kWh."""

    _attr_native_step = 0.0001

    def __init__(self, plan, key: str) -> None:
        """Remember which price it is."""
        super().__init__(plan, price_option(key))
        self._key = key
        self._option = price_option(key)

    @property
    def native_unit_of_measurement(self) -> str:
        """Return the currency per kWh."""
        return self.plan.unit

    @property
    def native_value(self) -> float | None:
        """Return the price."""
        return self.plan.price(self._key)


class SubscriptionNumber(PlanNumber):
    """What the contract costs each month before the first kWh."""

    _attr_native_step = 0.01
    _option = CONF_SUBSCRIPTION

    @property
    def native_unit_of_measurement(self) -> str:
        """Return the currency."""
        return self.plan.unit.removesuffix("/kWh")

    @property
    def native_value(self) -> float | None:
        """Return the fee."""
        return self.plan.subscription
