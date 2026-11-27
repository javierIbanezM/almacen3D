/** VISTA (API): serializa el modelo a las respuestas JSON y eventos SSE que consume el visor. */

export const renderState = (model) => ({
  mode: model.mode,
  layout: model.layout,
  positions: model.positions(),
  entities: model.entities(),
  kpis: model.kpis(),
});

export const renderUpdate = (model, changed) => ({
  changed,
  entities: model.entities(),
  kpis: model.kpis(),
});

/** Solo las posiciones de los NPCs (sin tocar la base de datos): para animarlos fluido entre sondeos lentos. */
export const renderEntitiesTick = (model) => ({ entities: model.entities() });

export const renderHealth = (model) => ({ ok: true, mode: model.mode });

export const renderSse = (event, payload) => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
