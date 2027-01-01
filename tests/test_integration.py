"""Setup, settings, public sources and recorded prices."""

from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any
from unittest.mock import ANY

from aiohttp import ClientError
from freezegun.api import FrozenDateTimeFactory
import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
from pytest_homeassistant.components.recorder.common import async_wait_recording_done
from pytest_homeassistant.test_util.aiohttp import AiohttpClientMocker
from pytest_homeassistant.typing import RecorderInstanceContextManager, WebSocketGenerator

from custom_components.plug_energy_cards.const import DOMAIN
from custom_components.plug_energy_cards.plan import COLOUR_URL, OFFICIAL_FILES, OFFICIAL_URL
from homeassistant.components.recorder import Recorder, get_instance
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.components.recorder.tasks import StatisticsTask
from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import device_registry as dr, entity_registry as er, issue_registry as ir
from homeassistant.setup import async_setup_component

FIXTURES = Path(__file__).parent / "fixtures"
TEMPO = {"french_tariffs": True, "price_source": "official", "plan": "tempo", "contract_power": "6"}
BASE = {"french_tariffs": True, "price_source": "official", "plan": "base", "contract_power": "6"}
OFF_PEAK = {
    "french_tariffs": False,
    "price_source": "manual",
    "plan": "off_peak",
    "price_peak": 0.3,
    "price_off_peak": 0.1,
    "subscription": 12.5,
    "off_peak_hours": "22:00-06:00",
}


@pytest.fixture
async def mock_recorder_before_hass(async_test_recorder: RecorderInstanceContextManager) -> None:
    """Start the recorder before Home Assistant."""


@pytest.fixture(autouse=True)
async def home(
    recorder_mock: Recorder, hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """A home in Paris, on 29 December 2026 at 14:00."""
    await hass.config.async_set_time_zone("Europe/Paris")
    hass.config.currency = "EUR"
    hass.config.country = "FR"
    freezer.move_to("2026-12-29T13:00:00+00:00")


def sources(
    aioclient_mock: AiohttpClientMocker, colours: dict[str, int], **prices: str | Exception
) -> None:
    """Answer like the two public sources.

    A colour that isn't listed is blue before 29 December, an error after.
    """
    aioclient_mock.clear_requests()
    for plan, file in OFFICIAL_FILES.items():
        answer = prices.get(plan, (FIXTURES / f"{plan}.csv").read_text())
        broken = {"exc": answer} if isinstance(answer, Exception) else {"text": answer}
        aioclient_mock.get(OFFICIAL_URL.format(file), **broken)
    for date in ("2026-11-30", *(f"2026-12-{day:02}" for day in range(1, 32))):
        url = COLOUR_URL.format(date)
        colour = colours.get(date, 1 if date < "2026-12-29" else None)
        if colour is not None:
            aioclient_mock.get(url, json={"dateJour": date, "codeJour": colour})
        else:
            aioclient_mock.get(url, exc=ClientError("down"))


async def setup(hass: HomeAssistant, options: dict[str, Any]) -> MockConfigEntry:
    entry = MockConfigEntry(domain=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)
    return entry


def entity(hass: HomeAssistant, domain: str, key: str) -> str:
    entity_id = er.async_get(hass).async_get_entity_id(domain, DOMAIN, key)
    assert entity_id, key
    return entity_id


def state(hass: HomeAssistant, domain: str, key: str) -> str:
    return hass.states.get(entity(hass, domain, key)).state


async def call(hass: HomeAssistant, domain: str, service: str, key: str, **data: Any) -> None:
    target = {"entity_id": entity(hass, domain, key)}
    await hass.services.async_call(domain, service, target | data, blocking=True)
    await hass.async_block_till_done(wait_background_tasks=True)


async def go_to(hass: HomeAssistant, freezer: FrozenDateTimeFactory, when: str) -> None:
    freezer.move_to(when)
    async_fire_time_changed(hass, datetime.fromisoformat(when))
    await hass.async_block_till_done(wait_background_tasks=True)


async def recorded(hass: HomeAssistant, start: str, hours: int) -> list[float | None]:
    """Return the recorded price of each hour."""
    await async_wait_recording_done(hass)
    begin = datetime.fromisoformat(start).astimezone(UTC)
    price = entity(hass, "sensor", "price")
    found = await get_instance(hass).async_add_executor_job(
        statistics_during_period,
        hass,
        begin,
        begin + timedelta(hours=hours),
        {price},
        "hour",
        None,
        {"mean"},
    )
    means = {row["start"]: row["mean"] for row in found.get(price, [])}
    return [means.get((begin + timedelta(hours=h)).timestamp()) for h in range(hours)]


async def test_typed_prices(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, aioclient_mock: AiohttpClientMocker
) -> None:
    await setup(hass, OFF_PEAK)
    assert state(hass, "sensor", "price") == "0.3"
    assert (
        hass.states.get(entity(hass, "sensor", "price")).attributes["unit_of_measurement"]
        == "EUR/kWh"
    )
    assert state(hass, "number", "subscription") == "12.5"
    await go_to(hass, freezer, "2026-12-29T21:00:00+00:00")
    assert state(hass, "sensor", "price") == "0.1"
    assert state(hass, "sensor", "period") == "off_peak"
    await call(hass, "text", "set_value", "off_peak_hours", value="02:00-07:00")
    assert state(hass, "sensor", "price") == "0.3"
    with pytest.raises(ServiceValidationError):
        await call(hass, "text", "set_value", "off_peak_hours", value="2am")
    assert aioclient_mock.call_count == 0  # nothing leaves the house without the French part


async def test_french_part_off_has_no_french_entity(hass: HomeAssistant) -> None:
    await setup(hass, OFF_PEAK)
    keys = {e.unique_id for e in er.async_get(hass).entities.values() if e.platform == DOMAIN}
    assert not {
        k
        for k in keys
        if "tempo" in k or k in ("price_source", "contract_power", "last_update", "refresh")
    }
    assert "tempo" not in hass.states.get(entity(hass, "select", "plan")).attributes["options"]


async def test_tempo(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, aioclient_mock: AiohttpClientMocker
) -> None:
    sources(aioclient_mock, {"2026-12-29": 1, "2026-12-30": 3})
    await setup(hass, TEMPO)
    assert state(hass, "sensor", "price") == "0.1654"
    assert state(hass, "number", "subscription") == "15.83"
    assert (state(hass, "select", "tempo_today"), state(hass, "select", "tempo_tomorrow")) == (
        "blue",
        "red",
    )
    assert state(hass, "sensor", "status") == "official"
    for when, price in (
        ("29T21:00", 0.1356),
        ("30T04:59", 0.1356),
        ("30T05:00", 0.7295),
        ("30T21:00", 0.1615),
    ):
        await go_to(hass, freezer, f"2026-12-{when}:00+00:00")
        assert float(state(hass, "sensor", "price")) == price
    with pytest.raises(ServiceValidationError):
        await call(hass, "number", "set_value", "price_tempo_red_peak", value=0.1)


async def test_colour_source_down_then_picked_by_hand(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, aioclient_mock: AiohttpClientMocker
) -> None:
    sources(aioclient_mock, {"2026-12-29": 1})
    await setup(hass, TEMPO)
    await go_to(hass, freezer, "2026-12-30T05:00:00+00:00")
    assert state(hass, "sensor", "price") == "unavailable"  # better than a wrong price
    assert state(hass, "sensor", "status") == "no_colour"
    await go_to(hass, freezer, "2026-12-30T08:10:00+00:00")
    assert await recorded(hass, "2026-12-30T04:00:00+00:00", 4) == [0.1356, None, None, None]
    await call(hass, "select", "select_option", "tempo_today", option="red")
    assert state(hass, "sensor", "price") == "0.7295"
    assert await recorded(hass, "2026-12-30T04:00:00+00:00", 4) == [0.1356, 0.7295, 0.7295, 0.7295]
    # picked wrong, then right: the hours of the day follow
    await call(hass, "select", "select_option", "tempo_today", option="white")
    assert await recorded(hass, "2026-12-30T04:00:00+00:00", 4) == [0.1356, 0.1921, 0.1921, 0.1921]


async def test_source_back_fills_the_hours_it_missed(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, aioclient_mock: AiohttpClientMocker
) -> None:
    sources(aioclient_mock, {"2026-12-29": 1})
    await setup(hass, TEMPO)
    await go_to(hass, freezer, "2026-12-30T09:10:00+00:00")
    assert state(hass, "sensor", "price") == "unavailable"
    sources(aioclient_mock, {"2026-12-29": 1, "2026-12-30": 3, "2026-12-31": 0})
    await go_to(hass, freezer, "2026-12-30T10:20:00+00:00")
    assert state(hass, "sensor", "price") == "0.7295"
    assert await recorded(hass, "2026-12-30T04:00:00+00:00", 6) == [0.1356] + [0.7295] * 5


async def test_restart_after_an_outage(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, aioclient_mock: AiohttpClientMocker
) -> None:
    """Stopped from 14:00 to 9:00: each hour gets its own price, with the sources down too."""
    sources(aioclient_mock, {"2026-12-29": 1, "2026-12-30": 3})
    entry = await setup(hass, TEMPO)
    assert await hass.config_entries.async_unload(entry.entry_id)
    sources(aioclient_mock, {}, tempo=ClientError("down"))
    freezer.move_to("2026-12-30T08:00:00+00:00")
    assert await hass.config_entries.async_setup(entry.entry_id)
    await go_to(hass, freezer, "2026-12-30T08:10:00+00:00")
    assert state(hass, "sensor", "price") == "0.7295"
    assert (
        await recorded(hass, "2026-12-29T20:00:00+00:00", 11)
        == [0.1654] + [0.1356] * 8 + [0.7295] * 2
    )


async def test_bad_answer_keeps_the_last_prices(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, aioclient_mock: AiohttpClientMocker
) -> None:
    base = TEMPO | {"plan": "base"}
    sources(aioclient_mock, {})
    await setup(hass, base)
    assert state(hass, "sensor", "price") == "0.2001"
    sources(aioclient_mock, {}, base="<html>maintenance</html>")
    for day in (1, 2, 3, 4, 5):
        await go_to(
            hass,
            freezer,
            (datetime(2026, 12, 29, 13, 5, tzinfo=UTC) + timedelta(days=day)).isoformat(),
        )
    assert state(hass, "sensor", "price") == "0.2001"
    assert state(hass, "sensor", "status") == "source_down"
    assert ir.async_get(hass).async_get_issue(DOMAIN, "source_down")
    sources(aioclient_mock, {})
    await call(hass, "button", "press", "refresh")
    assert state(hass, "sensor", "status") == "official"
    assert not ir.async_get(hass).async_get_issue(DOMAIN, "source_down")


async def test_plan_without_official_price(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    sources(aioclient_mock, {})
    await setup(hass, TEMPO | {"plan": "base", "off_peak_hours": "22:00-06:00"})
    await call(hass, "select", "select_option", "plan", option="off_peak_weekend")
    assert state(hass, "sensor", "status") == "no_official_price"
    await call(hass, "number", "set_value", "price_peak", value=0.25)
    assert state(hass, "sensor", "price") == "0.25"


async def test_power_without_official_price(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """Tempo isn't sold in 3 kVA at the official price: the prices can be typed."""
    sources(aioclient_mock, {"2026-12-29": 1, "2026-12-30": 3})
    await setup(hass, TEMPO | {"contract_power": "3"})
    assert state(hass, "sensor", "status") == "no_official_price"
    await call(hass, "number", "set_value", "price_tempo_blue_peak", value=0.17)
    assert state(hass, "sensor", "price") == "0.17"


async def test_history_of_a_copied_sensor_is_left_alone(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    hass.states.async_set("sensor.market", "0.5", {"unit_of_measurement": "EUR/kWh"})
    entry = await setup(
        hass,
        {
            "french_tariffs": False,
            "price_source": "sensor",
            "price_sensor": "sensor.market",
            "price_base": 0.2,
        },
    )
    for hour in range(14, 18):
        await go_to(hass, freezer, f"2026-12-29T{hour}:10:00+00:00")
    typed = {"french_tariffs": False, "price_source": "manual", "plan": "base", "price_base": 0.2}
    hass.config_entries.async_update_entry(entry, options=typed)
    await hass.config_entries.async_reload(entry.entry_id)
    for hour in range(18, 21):
        await go_to(hass, freezer, f"2026-12-29T{hour}:10:00+00:00")
    found = await recorded(hass, "2026-12-29T14:00:00+00:00", 6)
    assert (
        found[:3] == [None] * 3
    )  # the test doesn't run the recorder's own job, and nothing else wrote here
    assert found[4:] == [0.2, 0.2]


async def test_typing_starts_from_the_official_prices(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    sources(aioclient_mock, {})
    entry = await setup(hass, TEMPO | {"plan": "base"})
    await call(hass, "select", "select_option", "price_source", option="manual")
    assert state(hass, "sensor", "price") == "0.2001"
    assert entry.options["subscription"] == 15.9
    await call(hass, "number", "set_value", "price_base", value=0.18)
    assert state(hass, "sensor", "price") == "0.18"


async def test_copied_sensor(hass: HomeAssistant) -> None:
    hass.states.async_set("sensor.market", "85.5", {"unit_of_measurement": "EUR/MWh"})
    await setup(
        hass, {"french_tariffs": False, "price_source": "sensor", "price_sensor": "sensor.market"}
    )
    assert state(hass, "sensor", "price") == "0.0855"
    hass.states.async_set("sensor.market", "21", {"unit_of_measurement": "ct/kWh"})
    await hass.async_block_till_done()
    assert state(hass, "sensor", "price") == "0.21"
    hass.states.async_set("sensor.market", "unavailable")
    await hass.async_block_till_done()
    assert state(hass, "sensor", "price") == "unavailable"


async def test_price_of_the_integration_is_not_a_source(hass: HomeAssistant) -> None:
    entry = await setup(hass, OFF_PEAK)
    hass.states.async_set("sensor.market", "0.2", {"unit_of_measurement": "EUR/kWh"})
    flow = hass.config_entries.options
    step = await flow.async_init(entry.entry_id)
    step = await flow.async_configure(step["flow_id"], {"french_tariffs": False})
    step = await flow.async_configure(step["flow_id"], {"price_source": "sensor"})
    for own in (entity(hass, "sensor", "price"), entity(hass, "number", "price_peak")):
        step = await flow.async_configure(step["flow_id"], {"price_sensor": own})
        assert (step["type"], step["step_id"]) == (FlowResultType.FORM, "sensor")
        assert step["errors"] == {"price_sensor": "own_price"}
    step = await flow.async_configure(step["flow_id"], {"price_sensor": "sensor.market"})
    assert step["step_id"] == "plugs"
    step = await flow.async_configure(step["flow_id"], {})
    step = await flow.async_configure(step["flow_id"], {})
    assert step["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done(wait_background_tasks=True)
    assert state(hass, "sensor", "price") == "0.2"


async def test_first_setup_in_france(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    sources(aioclient_mock, {"2026-12-29": 1, "2026-12-30": 3})
    flow = hass.config_entries.flow
    step = await flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    answers = (
        ("user", {"french_tariffs": True}),
        ("source", {"price_source": "official"}),
        ("plan", {"plan": "off_peak", "contract_power": "6"}),
        ("prices", {"off_peak_hours": "nights"}),
        ("prices", {"off_peak_hours": "22:30-06:30"}),
        ("plugs", {}),
        ("page", {"black_page": True}),
    )
    for name, answer in answers:
        assert (step["type"], step["step_id"]) == (FlowResultType.FORM, name)
        step = await flow.async_configure(step["flow_id"], answer)
        assert step.get("errors") == (
            {"off_peak_hours": "invalid_hours"} if "nights" in answer.values() else None
        ) or not step.get("errors")
    assert step["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done(wait_background_tasks=True)
    assert state(hass, "sensor", "price") == "0.2142"


async def test_settings_turn_the_french_part_off(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    sources(aioclient_mock, {"2026-12-29": 1, "2026-12-30": 3})
    entry = await setup(hass, TEMPO)
    flow = hass.config_entries.options
    step = await flow.async_init(entry.entry_id)
    for answer in (
        {"french_tariffs": False},
        {"price_source": "manual"},
        {"plan": "base"},
        {"price_base": 0.22, "subscription": 9},
        {},
        {},
    ):
        step = await flow.async_configure(step["flow_id"], answer)
    assert step["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done(wait_background_tasks=True)
    assert state(hass, "sensor", "price") == "0.22"
    assert er.async_get(hass).async_get_entity_id("select", DOMAIN, "tempo_today") is None


async def test_cards_only(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    await setup(hass, {"french_tariffs": False, "price_source": "none", "plugs": ["abc"]})
    assert not [e for e in er.async_get(hass).entities.values() if e.platform == DOMAIN]
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "plug_energy_cards/plugs"})
    look = {"devices": ["abc"], "details": {}, "black": True}
    assert (await client.receive_json())["result"] == look


async def test_look_of_the_page(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """The last step lists the plugs, and only keeps the ones that were filled in."""
    other = MockConfigEntry(domain="zha")
    other.add_to_hass(hass)
    plugs = {}
    for name in ("TV", "Desk", "Meter"):
        device = dr.async_get(hass).async_get_or_create(
            config_entry_id=other.entry_id, identifiers={("zha", name)}, name=name
        )
        plugs[name] = device.id
        add = partial(er.async_get(hass).async_get_or_create, platform="zha", device_id=device.id)
        add("sensor", unique_id=f"{name}_power", original_device_class="power")
        if name != "Meter":
            add("switch", unique_id=name)
    entry = await setup(hass, {"french_tariffs": False, "price_source": "none"})
    flow = hass.config_entries.options

    async def last_step() -> dict:
        step = await flow.async_init(entry.entry_id)
        for answer in ({"french_tariffs": False}, {"price_source": "none"}, {}):
            step = await flow.async_configure(step["flow_id"], answer)
        assert step["step_id"] == "page"
        return step

    def rows(step: dict) -> list:
        marker = next(key for key in step["data_schema"].schema if key == "plug_details")
        return marker.description["suggested_value"]

    step = await last_step()
    assert rows(step) == [{"plug": plugs["Desk"]}, {"plug": plugs["TV"]}]
    desk = {"plug": plugs["Desk"], "icon": "mdi:desk", "details": "PC, monitor"}
    answer = {"black_page": False, "plug_details": [desk, {"plug": plugs["TV"]}]}
    await flow.async_configure(step["flow_id"], answer)
    await hass.async_block_till_done(wait_background_tasks=True)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "plug_energy_cards/plugs"})
    look = {"devices": [], "details": {plugs["Desk"]: desk}, "black": False}
    assert (await client.receive_json())["result"] == look
    assert rows(await last_step()) == [desk, {"plug": plugs["TV"]}]


async def test_cards_are_served_and_the_old_one_is_reported(
    hass: HomeAssistant, hass_client_no_auth
) -> None:
    await async_setup_component(hass, "lovelace", {})
    resources = hass.data["lovelace"].resources
    await resources.async_get_info()
    old = await resources.async_create_item(
        {"res_type": "module", "url": "/local/plug-energy-cards.js?v=1"}
    )
    await setup(hass, {"french_tariffs": False, "price_source": "none"})
    assert ir.async_get(hass).async_get_issue(DOMAIN, "old_card")
    answer = await (await hass_client_no_auth()).get("/plug_energy_cards/plug-energy-cards.js")
    assert answer.status == 200
    await resources.async_delete_item(old["id"])
    await hass.async_block_till_done()
    assert not ir.async_get(hass).async_get_issue(DOMAIN, "old_card")


async def test_colour_picked_right_after_the_hour(hass, freezer, aioclient_mock) -> None:
    """The recorder makes its hour at hh:00:10. A price written before makes it drop every sensor."""
    sources(aioclient_mock, {"2026-12-29": 3, "2026-12-30": 1})
    await setup(hass, TEMPO)
    hour = datetime(2026, 12, 29, 14, tzinfo=UTC)
    hass.states.async_set(
        "sensor.room", "20", {"state_class": "measurement", "unit_of_measurement": "°C"}
    )
    await go_to(hass, freezer, "2026-12-29T15:00:04+00:00")
    await call(hass, "select", "select_option", "tempo_today", option="blue")
    await async_wait_recording_done(hass)
    recorder = get_instance(hass)
    for step in range(12):
        recorder.queue_task(StatisticsTask(hour + timedelta(minutes=5 * step), False))
    await async_wait_recording_done(hass)
    found = await recorder.async_add_executor_job(
        statistics_during_period,
        hass,
        hour,
        hour + timedelta(hours=1),
        {"sensor.room"},
        "hour",
        None,
        {"mean"},
    )
    assert [row["mean"] for row in found.get("sensor.room", [])] == [20]
    await go_to(hass, freezer, "2026-12-29T15:10:00+00:00")
    assert await recorded(hass, "2026-12-29T15:00:00+01:00", 1) == [0.1654]


async def test_official_prices_published_late(hass, freezer, aioclient_mock) -> None:
    """The file of the CRE changed on 26 August for the prices of 1 August."""
    old = (FIXTURES / "base.csv").read_text()
    sources(aioclient_mock, {})
    await setup(hass, BASE)
    before = float(state(hass, "sensor", "price"))
    for day in range(30, 32):
        await go_to(hass, freezer, f"2026-12-{day}T13:10:00+00:00")
    for day in range(1, 21):
        await go_to(hass, freezer, f"2027-01-{day:02}T13:10:00+00:00")
    assert await recorded(hass, "2027-01-05T00:00:00+01:00", 1) == [before]
    line = next(x for x in old.splitlines() if x.startswith("01/08/2026;;6;"))
    new = line.replace("01/08/2026", "01/01/2027").rsplit(";", 1)[0] + ";0,2501"
    sources(aioclient_mock, {}, base=old.rstrip("\n") + "\n" + new + "\n")
    await go_to(hass, freezer, "2027-01-21T14:00:00+00:00")
    await go_to(hass, freezer, "2027-01-21T14:10:00+00:00")
    assert state(hass, "sensor", "price") == "0.2501"
    assert await recorded(hass, "2026-12-31T22:00:00+01:00", 4) == [before, before, 0.2501, 0.2501]
    assert await recorded(hass, "2027-01-05T00:00:00+01:00", 1) == [0.2501]


async def test_nothing_is_written_before_the_first_month(hass, freezer, aioclient_mock) -> None:
    """Prices start on the 1st of the month of the setup, new ones too."""
    old = (FIXTURES / "base.csv").read_text()
    sources(aioclient_mock, {})
    await setup(hass, BASE)
    line = next(x for x in old.splitlines() if x.startswith("01/08/2026;;6;"))
    new = line.replace("01/08/2026", "20/11/2026").rsplit(";", 1)[0] + ";0,2501"
    sources(aioclient_mock, {}, base=old.rstrip("\n") + "\n" + new + "\n")
    await go_to(hass, freezer, "2026-12-30T13:40:00+00:00")
    assert await recorded(hass, "2026-11-30T22:00:00+01:00", 4) == [None, None, 0.2501, 0.2501]


async def test_first_month(hass, freezer, aioclient_mock) -> None:
    """Installed on the 29th: the hours since the 1st get their price, a red day too."""
    sources(aioclient_mock, {"2026-12-04": 3, "2026-12-29": 1, "2026-12-30": 1})
    await setup(hass, TEMPO)
    await go_to(hass, freezer, "2026-12-29T14:10:00+00:00")
    assert await recorded(hass, "2026-11-30T23:00:00+01:00", 8) == [None] + [0.1356] * 6 + [0.1654]
    red_day = [0.1356] + [0.7295] * 16 + [0.1615] * 8 + [0.1654]
    assert await recorded(hass, "2026-12-04T05:00:00+01:00", 26) == red_day


async def test_price_above_100(hass) -> None:
    """A kWh costs more than 100 won."""
    hass.config.currency = "KRW"
    await setup(hass, OFF_PEAK | {"price_peak": 214.6})
    await call(hass, "number", "set_value", "price_peak", value=220)
    assert state(hass, "sensor", "price") == "220.0"


async def test_off_peak_chosen_without_hours(hass, freezer, aioclient_mock) -> None:
    """No price until the hours are typed, then the hours since the choice are put right."""
    sources(aioclient_mock, {})
    await setup(hass, BASE)
    await go_to(hass, freezer, "2026-12-29T20:10:00+00:00")
    await call(hass, "select", "select_option", "plan", option="off_peak")
    await go_to(hass, freezer, "2026-12-30T02:10:00+00:00")
    assert state(hass, "sensor", "price") == "unavailable"
    assert state(hass, "sensor", "period") == "unknown"
    assert state(hass, "sensor", "status") == "no_hours"
    assert await recorded(hass, "2026-12-29T22:00:00+01:00", 3) == [None] * 3
    await call(hass, "text", "set_value", "off_peak_hours", value="23:00-07:00")
    assert state(hass, "sensor", "status") == "official"
    night = float(state(hass, "sensor", "price"))
    assert night < 0.2142
    assert await recorded(hass, "2026-12-29T20:00:00+01:00", 4) == [0.2001, ANY, 0.2142, night]


async def test_hours_missing_outside_france(hass) -> None:
    await setup(hass, OFF_PEAK | {"plan": "super_off_peak", "price_super_off_peak": 0.05})
    assert state(hass, "sensor", "price") == "unavailable"
    assert state(hass, "sensor", "status") == "no_hours"
    await call(hass, "text", "set_value", "super_off_peak_hours", value="02:00-06:00")
    assert state(hass, "sensor", "price") == "0.3"
    assert state(hass, "sensor", "status") == "typed"


async def test_french_part_off_clears_the_notice(hass, freezer, aioclient_mock) -> None:
    sources(aioclient_mock, {}, tempo=ClientError("down"))
    entry = await setup(hass, TEMPO)
    for day in range(1, 4):
        aioclient_mock.get(COLOUR_URL.format(f"2027-01-0{day}"), exc=ClientError("down"))
    for when in ("2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"):
        await go_to(hass, freezer, f"{when}T13:30:00+00:00")
    assert ir.async_get(hass).async_get_issue(DOMAIN, "source_down")
    flow = hass.config_entries.options
    step = await flow.async_init(entry.entry_id)
    for answer in ({"french_tariffs": False}, {"price_source": "none"}, {}, {}):
        step = await flow.async_configure(step["flow_id"], answer)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert not ir.async_get(hass).async_get_issue(DOMAIN, "source_down")


@pytest.mark.parametrize("source", ["sensor", "none"])
async def test_no_colour_is_read_without_the_plan(hass, aioclient_mock, source) -> None:
    """Tempo before, then another sensor or no price: the old plan stays in the options."""
    sources(aioclient_mock, {"2026-12-29": 1, "2026-12-30": 3})
    await setup(hass, TEMPO | {"price_source": source, "price_sensor": "sensor.other"})
    assert aioclient_mock.call_count == 0


async def test_file_that_is_not_a_csv(hass, aioclient_mock) -> None:
    sources(aioclient_mock, {"2026-12-29": 1, "2026-12-30": 3}, tempo="<html>" + "x" * 140000)
    await setup(hass, TEMPO)
    assert state(hass, "sensor", "status") == "source_down"
    assert state(hass, "select", "tempo_today") == "blue"
