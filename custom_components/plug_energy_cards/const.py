"""Names used across the integration."""

from .tariff import PLAN_BASE, PLAN_OFF_PEAK, PLAN_SUPER, PLAN_TEMPO, PLAN_WEEKEND

DOMAIN = "plug_energy_cards"

CONF_FRENCH = "french_tariffs"
CONF_SOURCE = "price_source"
CONF_PLAN = "plan"
CONF_POWER = "contract_power"
CONF_PRICE_SENSOR = "price_sensor"
CONF_SUBSCRIPTION = "subscription"
CONF_HOURS = "off_peak_hours"
CONF_HOURS_SUMMER = "off_peak_hours_summer"
CONF_HOURS_SUPER = "super_off_peak_hours"
CONF_PLUGS = "plugs"
CONF_DETAILS = "plug_details"  # [{plug, icon, details}]
CONF_BLACK = "black_page"
HOURS_KEYS = (CONF_HOURS, CONF_HOURS_SUMMER, CONF_HOURS_SUPER)

SOURCE_OFFICIAL = "official"
SOURCE_MANUAL = "manual"
SOURCE_SENSOR = "sensor"
SOURCE_NONE = "none"

PLANS = [PLAN_BASE, PLAN_OFF_PEAK, PLAN_WEEKEND, PLAN_SUPER, PLAN_TEMPO]
POWERS = ["3", "6", "9", "12", "15", "18", "24", "30", "36"]  # kVA
MAX_NUMBER = 10000  # a kWh costs more than 100 in some currencies


def price_option(key: str) -> str:
    """Return the option that holds a typed price."""
    return f"price_{key}"
