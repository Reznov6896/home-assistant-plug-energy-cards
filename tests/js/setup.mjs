// A browser page for the cards: jsdom plus the two things it lacks.
import { JSDOM } from "jsdom";

const { window } = new JSDOM("<!DOCTYPE html><body></body>", { url: "http://localhost/", pretendToBeVisual: true });
Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, customElements: window.customElements,
  CustomEvent: window.CustomEvent, localStorage: window.localStorage,
  ResizeObserver: class { observe() {} disconnect() {} } });

export const HOUR = 3600e3;
export const cards = await import("../../custom_components/plug_energy_cards/www/plug-energy-cards.js");

export const sensor = (state, unit, extra = {}) => ({ state: String(state), attributes: { unit_of_measurement: unit, ...extra } });

// rows(msg, id) answers one statistic or one history series
export function hassWith(states, rows = () => []) {
  const calls = [];
  return {
    states, calls, language: "en", config: { currency: "EUR" }, locale: { language: "en", number_format: "language", time_format: "language" },
    callWS: async (msg) => {
      calls.push(msg);
      return Object.fromEntries((msg.statistic_ids ?? msg.entity_ids).map((id) => [id, rows(msg, id)]));
    },
  };
}

export async function show(type, config, hass) {
  const card = document.createElement(type);
  card.setConfig(config);
  document.body.append(card);
  card.hass = hass;
  await settle();
  return card;
}
export const settle = () => new Promise((done) => setTimeout(done, 20));
export const text = (card, id) => card.shadowRoot.getElementById(id).textContent;
