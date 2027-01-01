"""Plug energy cards: dashboard cards for smart plugs, and the electricity plan that prices them."""

from datetime import timedelta
from pathlib import Path
from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.components.frontend import add_extra_js_url, remove_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.components.lovelace.const import LOVELACE_DATA
from homeassistant.components.lovelace.resources import ResourceStorageCollection
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import (
    config_validation as cv,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.typing import ConfigType
from homeassistant.loader import async_get_integration

from .const import CONF_BLACK, CONF_DETAILS, CONF_PLUGS, DOMAIN
from .entity import entity_keys
from .plan import ElectricityPlan, PlanConfigEntry

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
PLATFORMS = [Platform.BUTTON, Platform.NUMBER, Platform.SELECT, Platform.SENSOR, Platform.TEXT]

CARDS_FILE = "plug-energy-cards.js"
CARDS_URL = f"/{DOMAIN}"


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Serve the cards."""
    folder = str(Path(__file__).parent / "www")
    await hass.http.async_register_static_paths([StaticPathConfig(CARDS_URL, folder, False)])
    websocket_api.async_register_command(hass, websocket_plugs)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: PlanConfigEntry) -> bool:
    """Load the cards on every page and start the electricity plan."""
    integration = await async_get_integration(hass, DOMAIN)
    # the version makes browsers load the new file after an update
    script = f"{CARDS_URL}/{CARDS_FILE}?v={integration.version}"
    add_extra_js_url(hass, script)
    entry.async_on_unload(lambda: remove_extra_js_url(hass, script))

    entry.runtime_data = ElectricityPlan(hass, entry)
    await entry.runtime_data.async_setup()
    _remove_unused_entities(hass, entry)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    async def check(*_: Any) -> None:
        await _async_check_old_card(hass)

    entry.async_on_unload(async_at_started(hass, check))
    resources = hass.data[LOVELACE_DATA].resources
    if isinstance(resources, ResourceStorageCollection):
        entry.async_on_unload(resources.async_add_listener(check))  # the notice goes at once
    entry.async_on_unload(async_track_time_interval(hass, check, timedelta(hours=1)))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: PlanConfigEntry) -> bool:
    """Stop the plan and take the cards off the pages."""
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        await entry.runtime_data.async_unload()
    return unloaded


async def async_remove_entry(hass: HomeAssistant, entry: PlanConfigEntry) -> None:
    """Forget what was kept on disk."""
    await ElectricityPlan(hass, entry).async_forget()
    for issue in ("old_card", "source_down"):
        ir.async_delete_issue(hass, DOMAIN, issue)


@callback
def _remove_unused_entities(hass: HomeAssistant, entry: PlanConfigEntry) -> None:
    """Remove the entities the settings no longer create."""
    registry = er.async_get(hass)
    wanted = entity_keys(entry.options)
    for entity in er.async_entries_for_config_entry(registry, entry.entry_id):
        if entity.unique_id not in wanted:
            registry.async_remove(entity.entity_id)


async def _async_check_old_card(hass: HomeAssistant) -> None:
    """Tell when the card of version 1 is still installed next to this one."""
    resources = hass.data[LOVELACE_DATA].resources
    await resources.async_get_info()  # loads them
    old = [item["url"] for item in resources.async_items() if CARDS_FILE in item["url"]]
    if not old:
        ir.async_delete_issue(hass, DOMAIN, "old_card")
        return
    ir.async_create_issue(
        hass,
        DOMAIN,
        "old_card",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="old_card",
        translation_placeholders={"url": old[0]},
    )


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/plugs"})
@callback
def websocket_plugs(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Return the devices picked for the page (none = every plug) and how it looks."""
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    options = entries[0].options if entries else {}
    connection.send_result(
        msg["id"],
        {
            "devices": options.get(CONF_PLUGS, []),
            "details": {item["plug"]: item for item in options.get(CONF_DETAILS, [])},
            "black": options.get(CONF_BLACK, True),
        },
    )
