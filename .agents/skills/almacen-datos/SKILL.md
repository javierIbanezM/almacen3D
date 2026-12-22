---
name: almacen-datos
description: Usa esta guía para investigar o modificar ubicaciones, movimientos de HU, fuentes demo, events o SQL Server y sincronización REST y SSE en Almacén 3D.
---

# Seguir un cambio de almacén

Identifica una HU o ubicación de ejemplo y anota su estado esperado antes y después del movimiento. Trabaja con datos sintéticos al reproducirlo.

Consulta README.md para reproducir SOURCE=events con EVENTS_FILE. En ese modo, verifica que tras un evento inválido se procese el siguiente válido. En SOURCE=sql, comprueba por separado los movimientos de LUX y los eventos de bultos del Planificador. Ambos watchers son opcionales y se inicializan en sqlSource.js.

Para rendimiento consulta OPTIMIZACIONES.md, apartados 1, 2 y 4 a 6. En refresh compara dos lecturas sin cambios y una con un cambio de HU. Distingue la consulta STOCK_CHECKSUM de la recarga completa de stockSGADet. En el SSE rápido comprueba que renderEntitiesTick solo incluya workers y trucks dentro de entities.

1. Localiza la fuente en api/src/server.js. Sigue la rama correspondiente en api/src/models/sources. Para SQL revisa parseUbicacion, classifyLiveLocation y refresh en sqlSource.js. Comprueba la cara y el número de pasillos al convertir códigos. Para eventos revisa eventSource.js y el watcher que origina el movimiento en api/src/watcher.
2. Compara el resultado de la fuente con warehouseModel.js y la serialización en api/src/views/warehouseView.js. Si falla solo al actualizar, compara GET /api/state con los eventos de /api/stream en controllers/streamController.js.
3. Distingue update de entities. El segundo actualiza el movimiento sin consultar SQL. En update se puede omitir pallets si se conserva la referencia anterior. Mantén la lista previa cuando falta el campo y acepta una lista vacía explícita. Si cambian los palés, comprueba que cambie la referencia.
4. Verifica la recepción en web/src/controllers/useWarehouse.ts y los tipos en web/src/models/types.ts. Comprueba que una reconexión recupere el estado actual.

Añade el caso de regresión en api/test. Desde api ejecuta, por ejemplo, `node --test test/sqlSource.test.js test/warehouseModel.test.js`. Para eventos usa eventSource.test.js y la prueba del watcher correspondiente. Termina con las comprobaciones de AGENTS.md.
