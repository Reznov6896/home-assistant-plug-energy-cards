"""The price that applies now, the period, and the state of the official prices."""

from datetime import datetime
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT, EntityCategory
from homeassistant.core import Event, EventStateChangedData, HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util import dt as dt_util

from .const import CONF_PRICE_SENSOR, CONF_SOURCE, SOURCE_SENSOR
from .entity import PlanEntity, entity_keys
from .plan import PlanConfigEntry
from .tariff import tempo_day

PARALLEL_UPDATES = 0

ENERGY_IN_KWH = {"Wh": 0.001, "kWh": 1, "MWh": 1000}
CENTS = ("ct", "cts", "c", "cent", "cents", "¢", "p", "öre", "øre")


async def async_setup_entry(
    hass: HomeAssistant, entry: PlanConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    """Add the sensors the settings need."""
    plan, keys = entry.runtime_data, entity_keys(entry.options)
    entities: list[SensorEntity] = []
    if "price" in keys:
        copied = entry.options[CONF_SOURCE] == SOURCE_SENSOR
        entities.append(CopiedPriceSensor(plan, "price") if copied else PriceSensor(plan, "price"))
    for key, cls in (
        ("period", PeriodSensor),
        ("status", StatusSensor),
        ("last_update", LastUpdateSensor),
    ):
        if key in keys:
            entities.append(cls(plan, key))
    async_add_entities(entities)


class PriceSensor(PlanEntity, SensorEntity):
    """The price of a kWh now. Its long-term statistics are what past costs are made of."""

    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_suggested_display_precision = 4

    async def async_added_to_hass(self) -> None:
        """Tell the plan which statistics to correct."""
        await super().async_added_to_hass()
        self.plan.price_entity_id = self.entity_id

    @property
    def native_unit_of_measurement(self) -> str:
        """Return the currency per kWh."""
        return self.plan.unit

    @property
    def available(self) -> bool:
        """An unknown price is not recorded, a wrong one would be."""
        return self.plan.current_price is not None

    @property
    def native_value(self) -> float | None:
        """Return the price."""
        return self.plan.current_price

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return the period, and the colour with Tempo."""
        attributes = {"period": self.plan.period}
        if self.plan.tempo:
            attributes["colour"] = self.plan.colour(tempo_day(dt_util.now()))
        return attributes


class CopiedPriceSensor(PlanEntity, SensorEntity):
    """The price of a sensor picked by the user, in currency per kWh and with statistics."""

    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_suggested_display_precision = 4

    async def async_added_to_hass(self) -> None:
        """Follow the other sensor."""
        await super().async_added_to_hass()
        source = self.plan.options[CONF_PRICE_SENSOR]
        self.async_on_remove(async_track_state_change_event(self.hass, source, self._async_changed))

    @callback
    def _async_changed(self, event: Event[EventStateChangedData]) -> None:
        self.async_write_ha_state()

    @property
    def native_unit_of_measurement(self) -> str:
        """Return the currency per kWh."""
        return self.plan.unit

    @property
    def available(self) -> bool:
        """Follow the other sensor."""
        return self.native_value is not None

    @property
    def native_value(self) -> float | None:
        """Return the price, brought back from cents or MWh."""
        if not (state := self.hass.states.get(self.plan.options[CONF_PRICE_SENSOR])):
            return None
        try:
            price = float(state.state)
        except ValueError:
            return None
        unit = str(state.attributes.get(ATTR_UNIT_OF_MEASUREMENT, ""))
        money, _, energy = (part.strip() for part in unit.partition("/"))
        price *= 0.01 if money.lower() in CENTS else 1
        return round(price / ENERGY_IN_KWH.get(energy, 1), 6)


class PeriodSensor(PlanEntity, SensorEntity):
    """Peak, off-peak…, for automations."""

    _attr_device_class = SensorDeviceClass.ENUM
    _attr_options = ["base", "peak", "off_peak", "super_off_peak"]

    @property
    def native_value(self) -> str | None:
        """Return the period, None while the hours are missing."""
        return self.plan.period


class StatusSensor(PlanEntity, SensorEntity):
    """Where the prices come from, and what is wrong."""

    _attr_device_class = SensorDeviceClass.ENUM
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_options = [
        "official",
        "typed",
        "waiting",
        "no_official_price",
        "no_colour",
        "no_hours",
        "source_down",
    ]

    @property
    def native_value(self) -> str:
        """Return the status."""
        return self.plan.status


class LastUpdateSensor(PlanEntity, SensorEntity):
    """When a public source last answered."""

    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    @property
    def native_value(self) -> datetime | None:
        """Return the time."""
        return self.plan.last_update
