"""The settings page."""

from collections.abc import Mapping
from typing import Any, Literal

import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigEntryState,
    ConfigFlow,
    ConfigFlowResult,
    OptionsFlowWithReload,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er, selector

from .const import (
    CONF_BLACK,
    CONF_DETAILS,
    CONF_FRENCH,
    CONF_HOURS,
    CONF_HOURS_SUMMER,
    CONF_HOURS_SUPER,
    CONF_PLAN,
    CONF_PLUGS,
    CONF_POWER,
    CONF_PRICE_SENSOR,
    CONF_SOURCE,
    CONF_SUBSCRIPTION,
    DOMAIN,
    HOURS_KEYS,
    MAX_NUMBER,
    PLANS,
    POWERS,
    SOURCE_MANUAL,
    SOURCE_NONE,
    SOURCE_OFFICIAL,
    SOURCE_SENSOR,
    price_option,
)
from .tariff import (
    OFFICIAL_COLUMNS,
    PLAN_BASE,
    PLAN_OFF_PEAK,
    PLAN_PRICES,
    PLAN_SUPER,
    PLAN_TEMPO,
    PLAN_WEEKEND,
    parse_ranges,
)

TITLE = "Plug energy cards"


def _choice(key: str, options: list[str]) -> selector.SelectSelector:
    dropdown = key == CONF_POWER
    return selector.SelectSelector(
        selector.SelectSelectorConfig(
            options=options,
            translation_key=key,
            mode=selector.SelectSelectorMode.DROPDOWN
            if dropdown
            else selector.SelectSelectorMode.LIST,
        )
    )


def _number(step: float | Literal["any"], unit: str) -> selector.NumberSelector:
    return selector.NumberSelector(
        selector.NumberSelectorConfig(
            min=0,
            max=MAX_NUMBER,
            step=step,
            unit_of_measurement=unit,
            mode=selector.NumberSelectorMode.BOX,
        )
    )


def _switchable_plugs(hass: HomeAssistant) -> list[str]:
    """Return the devices the page finds by itself: a switch and a power sensor."""
    power, switch = set(), set()
    for entity in er.async_get(hass).entities.values():
        if entity.domain == "switch" and not entity.entity_category:
            switch.add(entity.device_id)
        elif (entity.device_class or entity.original_device_class) == "power":
            power.add(entity.device_id)
    registry = dr.async_get(hass)
    found = [device for plug in power & switch if plug and (device := registry.async_get(plug))]
    return [d.id for d in sorted(found, key=lambda d: d.name_by_user or d.name or "")]


class PlanFlow:
    """The steps shared by the first setup and the settings."""

    hass: HomeAssistant
    _data: dict[str, Any]

    def _show(
        self,
        step: str,
        fields: dict[vol.Marker, Any],
        given: Mapping[str, Any] | None = None,
        errors: dict[str, str] | None = None,
    ) -> ConfigFlowResult:
        schema = self.add_suggested_values_to_schema(vol.Schema(fields), given or self._data)
        return self.async_show_form(step_id=step, data_schema=schema, errors=errors)

    async def _async_first(self, step: str, user_input: dict[str, Any] | None) -> ConfigFlowResult:
        if user_input is not None:
            self._data.update(user_input)
            return await self.async_step_source()
        return self._show(step, {vol.Required(CONF_FRENCH): selector.BooleanSelector()})

    async def async_step_source(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask where the price comes from."""
        if user_input is not None:
            self._data.update(user_input)
            if user_input[CONF_SOURCE] == SOURCE_SENSOR:
                return await self.async_step_sensor()
            if user_input[CONF_SOURCE] == SOURCE_NONE:
                return await self.async_step_plugs()
            return await self.async_step_plan()
        sources = [SOURCE_MANUAL, SOURCE_SENSOR, SOURCE_NONE]
        if self._data[CONF_FRENCH]:
            sources.insert(0, SOURCE_OFFICIAL)
        if self._data.get(CONF_SOURCE) not in sources:
            self._data[CONF_SOURCE] = sources[0]
        return self._show("source", {vol.Required(CONF_SOURCE): _choice(CONF_SOURCE, sources)})

    async def async_step_sensor(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask which sensor has the price."""
        errors = {}
        if user_input is not None:
            chosen = er.async_get(self.hass).async_get(user_input[CONF_PRICE_SENSOR])
            if chosen is None or chosen.platform != DOMAIN:
                self._data.pop(CONF_SUBSCRIPTION, None)
                self._data.update(user_input)
                return await self.async_step_plugs()
            errors[CONF_PRICE_SENSOR] = "own_price"  # it would copy itself
        price = selector.EntitySelector(
            selector.EntitySelectorConfig(domain=["sensor", "input_number", "number"])
        )
        currency = self.hass.config.currency
        return self._show(
            "sensor",
            {
                vol.Required(CONF_PRICE_SENSOR): price,
                vol.Optional(CONF_SUBSCRIPTION): _number(0.01, currency),
            },
            user_input,
            errors,
        )

    async def async_step_plan(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask for the plan, and the power of the contract for the official prices."""
        official = self._data[CONF_SOURCE] == SOURCE_OFFICIAL
        if user_input is not None:
            self._data.update(user_input)
            plan = user_input[CONF_PLAN]
            if official and plan in (PLAN_BASE, PLAN_TEMPO):
                return await self.async_step_plugs()
            return await self.async_step_prices()
        plans = [
            plan
            for plan in PLANS
            if (plan in OFFICIAL_COLUMNS if official else plan != PLAN_TEMPO)
            or (plan == PLAN_TEMPO and self._data[CONF_FRENCH])
        ]
        if self._data.get(CONF_PLAN) not in plans:
            self._data[CONF_PLAN] = PLAN_BASE
        fields = {vol.Required(CONF_PLAN): _choice(CONF_PLAN, plans)}
        if self._data[CONF_FRENCH]:
            self._data.setdefault(CONF_POWER, "6")
        if official:
            fields[vol.Required(CONF_POWER)] = _choice(CONF_POWER, POWERS)
        return self._show("plan", fields)

    async def async_step_prices(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask for the hours of the plan, and the prices unless they are official."""
        plan = self._data[CONF_PLAN]
        fields: dict[vol.Marker, Any] = {}
        if self._data[CONF_SOURCE] == SOURCE_MANUAL:
            currency = self.hass.config.currency
            for key in PLAN_PRICES[plan]:
                fields[vol.Required(price_option(key))] = _number("any", f"{currency}/kWh")
            fields[vol.Optional(CONF_SUBSCRIPTION)] = _number(0.01, currency)
        if plan in (PLAN_OFF_PEAK, PLAN_WEEKEND, PLAN_SUPER):
            fields[vol.Required(CONF_HOURS)] = selector.TextSelector()
            fields[vol.Optional(CONF_HOURS_SUMMER)] = selector.TextSelector()
        if plan == PLAN_SUPER:
            fields[vol.Required(CONF_HOURS_SUPER)] = selector.TextSelector()

        errors = {}
        if user_input is not None:
            for key in HOURS_KEYS:
                try:
                    parse_ranges(user_input.get(key))
                except ValueError:
                    errors[key] = "invalid_hours"
            if not errors:
                for key in fields:
                    self._data.pop(str(key), None)  # an emptied field is not sent back
                self._data.update(user_input)
                return await self.async_step_plugs()
        return self._show("prices", fields, user_input, errors)

    async def async_step_plugs(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask which plugs the page shows."""
        if user_input is not None:
            self._data[CONF_PLUGS] = user_input.get(CONF_PLUGS, [])
            return await self.async_step_page()
        plugs = selector.DeviceSelector(
            selector.DeviceSelectorConfig(
                multiple=True,
                entity=[selector.EntityFilterSelectorConfig(domain="sensor", device_class="power")],
            )
        )
        return self._show("plugs", {vol.Optional(CONF_PLUGS): plugs})

    async def async_step_page(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask for the look of the page, and the icon and the appliances of each plug."""
        if user_input is not None:
            filled = {
                item["plug"]: item
                for item in user_input.get(CONF_DETAILS, [])
                if item.get("icon") or item.get("details")
            }
            self._data[CONF_DETAILS] = list(filled.values())
            self._data[CONF_BLACK] = user_input[CONF_BLACK]
            return self._finish()
        known = {item["plug"]: item for item in self._data.get(CONF_DETAILS, [])}
        plugs = self._data[CONF_PLUGS] or _switchable_plugs(self.hass)
        rows = [known.get(plug, {"plug": plug}) for plug in plugs]
        fields = {
            vol.Required(CONF_BLACK, default=True): selector.BooleanSelector(),
            vol.Optional(CONF_DETAILS): selector.ObjectSelector(
                selector.ObjectSelectorConfig(
                    multiple=True,
                    translation_key=CONF_DETAILS,
                    label_field="plug",
                    description_field="details",
                    fields={
                        "plug": {"required": True, "selector": {"device": {}}},
                        "icon": {"selector": {"icon": {}}},
                        "details": {"selector": {"text": {}}},
                    },
                )
            ),
        }
        return self._show("page", fields, {**self._data, CONF_DETAILS: rows})

    def _finish(self) -> ConfigFlowResult:
        raise NotImplementedError


class PlugEnergyConfigFlow(PlanFlow, ConfigFlow, domain=DOMAIN):
    """The first setup."""

    VERSION = 1

    def __init__(self) -> None:
        """Start empty."""
        self._data = {}

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask for the French part, on at once in France."""
        self._data.setdefault(CONF_FRENCH, self.hass.config.country == "FR")
        return await self._async_first("user", user_input)

    def _finish(self) -> ConfigFlowResult:
        return self.async_create_entry(title=TITLE, data={}, options=self._data)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> PlugEnergyOptionsFlow:
        """Return the settings of an existing setup."""
        return PlugEnergyOptionsFlow(config_entry)


class PlugEnergyOptionsFlow(PlanFlow, OptionsFlowWithReload):
    """The settings, same steps with the current values filled in."""

    def __init__(self, config_entry: ConfigEntry) -> None:
        """Start from the current settings."""
        self._data = dict(config_entry.options)
        if config_entry.state is ConfigEntryState.LOADED:
            # typing prices starts from the ones in use, official or not
            plan = config_entry.runtime_data
            for key in PLAN_PRICES[self._data.get(CONF_PLAN, PLAN_BASE)]:
                if (price := plan.price(key)) is not None:
                    self._data[price_option(key)] = price
            if plan.subscription is not None:
                self._data[CONF_SUBSCRIPTION] = plan.subscription

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask for the French part."""
        return await self._async_first("init", user_input)

    def _finish(self) -> ConfigFlowResult:
        return self.async_create_entry(data=self._data)
