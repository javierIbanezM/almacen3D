# Almacén 3D

Trabaja desde la raíz. La API Express usa JavaScript ESM y el cliente React usa TypeScript, Vite y React Three Fiber. Consulta README.md y ESTADO_PROYECTO.md como contexto histórico. Verifica los modos activos en api/src/server.js y los comandos en los tres package.json.

## Documentación heredada

Antes de modificar una función, consulta la sección correspondiente de las notas del proyecto. Conserva las decisiones de negocio y señala las discrepancias con el código.

- [ESTADO_PROYECTO.md](ESTADO_PROYECTO.md) recoge la nomenclatura, las reglas ABC, los flujos físicos y la navegación. La lista de pendientes SQL refleja una etapa anterior.
- [README.md](README.md) explica el arranque y el formato de SOURCE=events. Para integraciones reales revisa también sqlSource.js, que puede activar LUX y Planificador según la configuración.
- [OPTIMIZACIONES.md](OPTIMIZACIONES.md) contiene propuestas y criterios de comprobación. Verifica cada punto antes de planificarlo. Los apartados 1 y 2 ya tienen cambios en el código.

## Dónde intervenir

- Para SQL Server, eventos del WMS, simulación y actualizaciones SSE sigue [.agents/skills/almacen-datos/SKILL.md](.agents/skills/almacen-datos/SKILL.md).
- Para paneles, búsqueda, cámara, geometría y movimiento sigue [.agents/skills/almacen-3d/SKILL.md](.agents/skills/almacen-3d/SKILL.md).
- Si cambia un campo compartido, revisa la respuesta inicial, las actualizaciones parciales y el consumidor TypeScript. Comprueba el resultado al cargar y después de recibir eventos.

## Desarrollo y verificación

Instala dependencias con `npm run install:all` si faltan. Arranca ambos procesos con `npm run dev` o usa `npm run dev:api` y `npm run dev:web` por separado. En PowerShell puedes usar npm.cmd.

Para pruebas locales sin datos reales, comprueba que la API use SOURCE=demo. Evita publicar credenciales de .env o incluir registros reales en fixtures. Conserva los datos locales de api/data.

Ejecuta `npm --prefix api test` para el servidor y `npm --prefix web run build` para el cliente. Si modificas el contrato, ejecuta ambos. Para cambios visuales indica qué interacción verificaste en el navegador y qué quedó sin probar.
