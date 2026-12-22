/** VISTA (API): serializa el modelo a las respuestas JSON y eventos SSE que consume el visor. */

export const renderState = (model) => ({
  cursor: model.cursor,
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

/**
 * Solo lo que se mueve (NPCs y camiones), sin tocar la base de datos: para animarlos fluido entre sondeos lentos.
 * Los palets de cabeceras y playas no van aqui: solo cambian con el sondeo (evento `update`), y reenviarlos 4 veces
 * por segundo multiplicaba el tamaño de cada mensaje y obligaba al navegador a redibujarlos sin motivo.
 */
export const renderEntitiesTick = (model) => {
  const { workers, trucks } = model.entities(true);
  return { entities: { workers, trucks } };
};

export const renderHealth = (model) => ({ ok: true, mode: model.mode });

export const renderSse = (event, payload) => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
