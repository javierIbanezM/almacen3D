# Almacén 3D · diagnóstico de rendimiento

## Resultado de la implementación local

El diagnóstico que sigue describe el punto de partida. Se aplicaron los cambios de caché, gzip y ETag de propuestas, cursor SSE con recuperación, actualización parcial de instancias, selección por índice, comparación completa de palés y lectura SQL separada. El cliente sigue consultando la propuesta cada 15 s mientras está activa. Si no cambia, reutiliza la anterior. El primer cálculo de cada versión sigue siendo síncrono.

En la última prueba de 120 pasos con 57.640 posiciones se compararon los cuerpos JSON de la misma secuencia. El formato completo de update ocupó 2.144.478 bytes y el compacto 376.125 bytes (82,5 % menos). Sumando los 516.789 bytes de las muestras móviles comunes a ambos, la reducción combinada estimada fue del 66,4 %. Se excluyeron cabeceras, metadatos de transporte y el indicador stale del canal móvil. La propuesta pasó de 5.412.858 a 374.915 bytes con gzip. La revalidación HTTP devolvió 304 sin cuerpo.

Pasaron 139 pruebas de API y el build web. En Chrome sin interfaz con WebGL por software se probó búsqueda, selección, calor y propuesta. Con una segunda conexión manteniendo activa la simulación se cortó la primera y el navegador reanudó el flujo con Last-Event-ID sin volver a descargar el estado inicial.

El nuevo visor envía el cursor de /api/state a /api/stream. El servidor conserva hasta 64 eventos de stock y 4 MiB por proceso. Si el cursor queda fuera del historial o cambia el proceso, resync indica que se debe recargar el estado. Los clientes sin cursor siguen recibiendo el formato anterior.

La lectura de SQL se probó con respuestas simuladas. Para medirla en un entorno autorizado, STOCK_METRICS=1 activa un resumen de tiempos y filas cada 60 sondeos correctos en stockReader.js. No se modificaron esquemas, índices ni la configuración de producción. Quedan por medir el rendimiento en GPU física, las jornadas largas, el efecto de la VPN y la carga real de SQL y del Planificador.

22 de diciembre de 2026. Revisión del código y mediciones locales en Windows con Node 20.12.2. Los resultados corresponden a demo, con 20 pasillos, 2 caras, 131 bahías y 11 niveles. Las 57.640 posiciones de esta prueba difieren de los huecos físicos de Sagunto. El modo SQL excluye alturas y bahías inexistentes.

## Resultados reproducibles en demo

Crear la fuente con createDemoSource, envolverla con createWarehouseModel(source, 0.25) e inicializarla. Medir con performance.now(), descartar una ejecución de calentamiento por operación y usar Buffer.byteLength para JSON. La simulación es aleatoria. Las cifras son orientativas y los máximos observados no son percentiles de producción.

| Operación | Muestras | Mediana | Máximo |
|---|---:|---:|---:|
| Calcular KPI y operaciones | 50 | 1,51 ms | 4,20 ms |
| Buscar xyz en la API | 15 | 7,68 ms | 9,31 ms |
| Construir propuesta sin caché | 9 | 71,92 ms | 81,37 ms |
| Serializar propuesta | 9 | 33,08 ms | 56,94 ms |
| Interpretar propuesta en Node | 7 | 42,57 ms | 44,94 ms |
| Serializar estado inicial | 9 | 47,71 ms | 56,28 ms |
| Interpretar estado en Node | 7 | 61,97 ms | 86,24 ms |

| Respuesta | JSON en bytes | gzip nivel 4 en bytes | Mediana de compresión, 5 muestras |
|---|---:|---:|---:|
| Estado inicial | 12.487.992 | 1.202.979 | 59,54 ms |
| Propuesta | 5.404.143 | 373.550 | 24,58 ms |

La prueba usa gzipSync para aislar el coste. El servidor ya usa gzip asíncrono para el estado. La propuesta sale con res.json y podría comprimirse después en un proxy. No se midieron HTTP, SQL Server, VPN, React ni GPU. La interpretación en Node no predice el tiempo de renderizado.

## 1. Propuesta de orden · mayor ahorro medido por petición

En web/src/controllers/useOptimizer.ts se consulta cada 15 s mientras está activa. En api/src/models/warehouseModel.js la caché dura 5 s. Con un solo visor cada consulta programada suele encontrarla caducada. Aun con caché, api/src/controllers/warehouseController.js vuelve a serializar la respuesta. El cálculo y la serialización son síncronos y comparten el hilo que atiende los eventos de movimiento cada 250 ms.

1. Reutilizar la compresión asíncrona de state en optimizer. En esta muestra reduce el cuerpo un 93,1 %. Confirmar la transferencia efectiva en la pestaña Red antes de atribuir el ahorro al servidor.
2. Versionar la propuesta por cambios relevantes de posiciones, rotación, clase o geometría. Compartir el JSON y gzip ya calculados por versión entre clientes. Agrupar solicitudes simultáneas y descartar resultados obsoletos. Si hay mucha actividad, mantener un intervalo mínimo de recálculo.
3. Enviar una versión en SSE y conservar el objeto React mientras siga vigente. Si se usa ETag, comprobarlo antes de generar la respuesta y manejar la revalidación en el cliente. Un objeto nuevo invalida colorCtx y provoca el repintado completo en Scene.tsx.
4. Si persisten pausas, medir un worker de Node con datos compactos. Incluir el tiempo de copia al worker. Antes de cambiar el algoritmo verificar destinos únicos, huecos bloqueados, reparto de rotación por referencia y kilómetros estimados.

**Aceptación.** En un minuto con stock y rotación constantes, un solo cálculo y una sola descarga completa por visor. Un cambio de clase sin movimiento físico debe invalidar la propuesta. Comprobar con 1, 5 y 10 visores.

## 2. Eventos en vivo · reducir tráfico sin perder información

En dos ensayos se adelantaron 120 pasos de 250 ms sin esperar al reloj. En el primero hubo 10 cambios de posiciones, 2.037.959 bytes de update y 526.353 de entities. El segundo comparó variantes sobre la misma secuencia, sin cabeceras SSE ni HTTP.

| Variante del segundo ensayo | Bytes de update en 30 s simulados |
|---|---:|
| Actual en demo | 2.100.245 |
| Omitir listas de palés idénticas | 771.173 |
| Además dejar operarios y camiones solo en entities | 261.872 |

El canal entities sigue consumiendo tráfico en las tres variantes. En 103 de 120 pasos la lista coincidía con la anterior. La comparación con JSON fue un instrumento de medida. En demoSource.js:674 se crea una lista nueva en cada getEntities, incluso cuando renderEntitiesTick acaba descartándola. Separar la lectura de móviles y conservar una versión de palés actualizada en las mutaciones. El modo SQL ya reutiliza listas y no se le puede atribuir este ahorro de demo.

En streamController.js:40-61 ambos ritmos envían móviles. Antes de suprimirlos de update, verificar el contrato TypeScript, la interpolación y el intervalo entre muestras. Los temporizadores son independientes. Conservar estado inicial completo y distinguir entre campo omitido y lista vacía.

**Integridad antes de optimizar.**

- sqlSource.js:564 compara id, sku y kind. Una HU que mantiene hueco y cambia cantidad, lote, cliente o descripción puede conservar la ficha antigua. Comparar todos los campos visibles antes de reutilizar la lista. Probar un cambio aislado de cantidad y otro de lote.
- useWarehouse.ts:45-60 pide el estado antes de abrir SSE. Puede perder cambios durante esa ventana o durante una reconexión automática de EventSource. Usar revisiones consecutivas para los cambios de stock, detectar saltos y resincronizar. Comprobar con dos clientes, cortando uno mientras una HU cambia de hueco.
- streamController.js ignora el resultado de write. Medir writableLength con un cliente lento. Descartar muestras intermedias de movimiento si se acumulan. Para cambios de stock, reproducir los pendientes o forzar una recarga completa.

## 3. SQL Server y Planificador · medir en Sagunto

El filtro de ubicaciones, la huella de stock, la relectura cada 120 s y el filtro de almacén del Planificador ya existen. OPTIMIZACIONES.md recoge una situación anterior. Una consulta que devuelve una fila puede seguir leyendo muchas páginas del servidor.

- En sqlSource.js:66-70 y 422-430 medir por separado duración, lecturas lógicas y CPU de STOCK_CHECKSUM y SELECT_STOCK. Registrar qué proporción de sondeos requiere ambas consultas. Comparar un periodo tranquilo y otro de expediciones. El sondeo evita solaparse, por lo que también interesa la edad del último dato confirmado.
- SELECT_STOCK incluye albaran y la huella lo omite. Un cambio exclusivo de albarán puede quedar pendiente hasta otra modificación o la relectura periódica. Incorporarlo al criterio y probar la actualización de huAlbaran. Verificar también los consumidores que solo reaccionan al cambio de ubicación.
- Si la lectura completa es frecuente y costosa, evaluar SQL Server Change Tracking con el responsable de base de datos. Requiere comprobar claves, permisos y retención. Cubrir borrados, HU que salen del filtro y recuperación tras caducar la versión. Evitar crear índices sin revisar planes reales y coste de escritura.
- En sqlSource.js:479-574 medir el trabajo en playas aunque no cambie la huella. Invalidar por zona afectada y por vencimientos de reservas, retiradas y palés temporales. Saltarse todo el sondeo por huella idéntica puede congelar movimientos.
- En planificadorWatcher.js:110-156 revisar el plan de búsqueda del último muelle y el historial de bultos por referencia. Separar arranque y sondeo continuo en las métricas.

## 4. Visor 3D · aislar cambios frecuentes

En useWarehouseController.ts:54-67 la selección, el filtrado del rack y los muelles dependen de data. Cada evento rápido genera un objeto nuevo. Usar dependencias específicas de positions, entities.pallets y layout. Reutilizar el índice por id y agrupar índices de posición por rack si el perfil lo justifica. La búsqueda y el filtrado de un rack al final del array consumieron juntos 0,77 ms de mediana en Node. Tienen menor prioridad que la propuesta. Revisar también maxRot, que depende solo de la longitud y puede quedar obsoleto al cambiar la rotación.

Scene.tsx:193-203 ya actualiza solo las instancias diferentes, pero recorre todas las posiciones y marca dos matrices y el color para actualización. Son hasta 8.069.600 bytes de atributos por actualización completa en demo, calculados como 57.640 × (16 + 16 + 3) × 4. Es una estimación del volumen de atributos, no una medición de tráfico GPU.

Propagar índices modificados desde useWarehouse.ts, acumularlos si React agrupa eventos y usar rangos de actualización contiguos. Conservar la actualización completa para filtros, escala de color, cambio de propuesta o reconexión. Entities.tsx ya usa PalletInstances. Medir antes de reescribirlo.

**Prueba visual.** Misma cámara y resolución durante 60 s por escenario. Comparar vista general, rack seleccionado, calor y propuesta con movimiento. Registrar p95 de tiempo por fotograma, llamadas de dibujo, memoria y commits de React. Verificar selección, colores y ausencia de palés duplicados. Probar menor resolución de render solo si la GPU limita el rendimiento.

## Orden de entrega

1. Añadir medición y pruebas de actualización de fichas, albaranes y reconexión.
2. Comprimir y versionar propuestas. Comparar bytes reales, tiempo de respuesta y retraso del bucle de Node.
3. Separar móviles y stock. Medir cada modo por separado y probar clientes lentos.
4. Usar los perfiles de SQL y navegador para elegir entre consultas incrementales y cambios de renderizado.

En cada entrega ejecutar npm --prefix api test y npm --prefix web run build. Contrastar el estado incremental con una nueva lectura de /api/state tras detener los cambios. La mejora debe conservar la misma información de stock y la fluidez de los recorridos.
