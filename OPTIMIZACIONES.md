# Optimizaciones · fluidez y rendimiento (`almacen3d`)

Mejoras propuestas tras revisar el proyecto completo (27-nov-2026), ordenadas por impacto. Cada punto indica dónde está el problema en el código, qué cambiar y cómo comprobar que funciona. Nada de esto está implementado todavía.

---

## Resumen

| # | Mejora | Dónde | Impacto | Esfuerzo | Riesgo |
|---|---|---|---|---|---|
| 1 | Dejar de leer `stockSGADet` entera cada segundo | `api/src/models/sources/sqlSource.js` → `refresh()` | **Alto** (base de datos, red y CPU) | Bajo | Bajo |
| 2 | No reenviar los palets en el SSE rápido (cada 250 ms) | `api/src/views/warehouseView.js`, `sqlSource.js` → `getEntities()`, `web/src/controllers/useWarehouse.ts` | **Alto** (red y render del navegador) | Bajo | Bajo |
| 3 | Claves estables e instancing para los palets de cabeceras y playas | `sqlSource.js` → `refresh()`, `web/src/views/Entities.tsx` → `Pallets` | Medio (render del navegador) | Medio | Bajo |
| 4 | Consulta inicial de bultos que use índices | `api/src/watcher/planificadorWatcher.js` → `fetchBultoProgress()` | Medio (arranque y carga en el Planificador) | Bajo | Bajo |
| 5 | Planificador emite eventos estructurados (HTTP o NDJSON) | Planificador + nuevo endpoint en el API | Medio-alto (fiabilidad, menos lógica frágil) | Medio | Medio |
| 6 | Investigar los movimientos de LUX que se descartan | `api/src/watcher/movementWatcher.js` | Medio (animaciones perdidas) | Por determinar | Bajo |
| 7 | Limpieza del entorno de desarrollo | Procesos locales | Bajo | Bajo | Ninguno |

---

## 1. Lectura de `stockSGADet` (prioridad 1)

**Problema.** `refresh()` ejecuta `SELECT referencia, propietario, hu, ubicacion, cantidad, lote FROM dbo.stockSGADet` sin `WHERE`, cada `POLL_MS` (mínimo 1 s en modo sql). Trae **todas** las filas de la tabla, incluidas las de zonas que el visor no modela (603, miniload, etc.), y en JS parsea cada ubicación y compara unas 20.000 posiciones. Es, con diferencia, la operación más cara del sistema, y se repite aunque no haya cambiado nada.

**Cambios propuestos.**

1. **Filtrar en el SQL** solo las ubicaciones que el visor entiende (las mismas que acepta `parseUbicacion`):

   ```sql
   SELECT referencia, propietario, hu, ubicacion, cantidad, lote
   FROM dbo.stockSGADet
   WHERE ubicacion LIKE '602%' OR ubicacion LIKE 'CAB2%'
      OR ubicacion LIKE 'S2%'  OR ubicacion LIKE 'E2%'
   ```

2. **Comprobación barata antes de descargar la tabla.** Una consulta que devuelve una sola fila; si el resultado es igual al del sondeo anterior, no hay cambios y se salta la lectura completa:

   ```sql
   SELECT COUNT(*) AS n,
          CHECKSUM_AGG(BINARY_CHECKSUM(hu, ubicacion, cantidad, lote)) AS h
   FROM dbo.stockSGADet
   WHERE ubicacion LIKE '602%' OR ubicacion LIKE 'CAB2%'
      OR ubicacion LIKE 'S2%'  OR ubicacion LIKE 'E2%'
   ```

   `CHECKSUM_AGG` puede dar colisiones muy raras (dos estados distintos con el mismo valor). Para cubrirlo, forzar una lectura completa cada N sondeos (por ejemplo cada 30 s) aunque el checksum no cambie.

3. **Subir el intervalo** de `POLL_MS` a 2000–3000 ms en `api/.env`. El stock no necesita refrescarse cada segundo: el movimiento de los NPC ya llega por el log de LUX y el Planificador, que van por su cuenta.

4. **A futuro (requiere al administrador de la base de datos):** una columna `rowversion` o de fecha de modificación en `stockSGADet` permitiría leer solo las filas cambiadas desde el último sondeo. Con el usuario actual de solo lectura no se puede añadir.

**Cómo comprobarlo.** Registrar en consola el tiempo de cada `refresh()` y cuántas veces se salta la lectura por checksum igual. En reposo, casi todos los sondeos deberían saltarse.

---

## 2. SSE rápido sin palets (prioridad 1)

**Problema.** El evento `entities` sale cada 250 ms para que los NPC se muevan fluidos. Pero `getEntities()` incluye también `pallets`: todos los palets de cabeceras y playas, con descripción, cliente, lote y cantidad. Esos datos solo cambian cuando se relee el SQL (punto 1), y aun así viajan 4 veces por segundo y son la mayor parte del mensaje. En el navegador, cada evento crea un array nuevo de palets y obliga a React a volver a renderizar cientos de meshes 4 veces por segundo.

**Cambios propuestos.**

- **API:** que el evento rápido lleve solo `workers` y `trucks`. Los `pallets` van únicamente en el evento lento `update`, que ya existe (`renderUpdate`). Concretamente: separar en la fuente un `getMovingEntities()` (workers + trucks) del `getEntities()` completo, y usar el primero en `renderEntitiesTick`.
- **Front (`useWarehouse.ts`):** en el listener de `entities`, conservar los palets anteriores:

  ```ts
  setData((prev) => (prev ? { ...prev, entities: { ...prev.entities, ...tick.entities } } : prev))
  ```

  y que el listener de `update` sea el único que sustituye `entities.pallets`.

**Cómo comprobarlo.** En las herramientas de desarrollo del navegador (pestaña Red → `/api/stream`), los eventos `entities` deberían reducirse mucho de tamaño. Con el perfilador de React, el componente `Pallets` solo debería renderizarse con cada `update`, no cada 250 ms.

---

## 3. Palets del front: claves estables e instancing (prioridad 2)

**Problema.** En `refresh()` los palets reciben ids secuenciales (`cab-${seq++}`, `pla-${seq++}`). Si entra o sale un solo palet, cambian los ids de todos los que van detrás, y React desmonta y vuelve a montar sus meshes. Además, cada palet es un componente con sus propios meshes (`PalletModel`), es decir, varias llamadas de dibujo por palet.

**Cambios propuestos.**

1. **Clave estable:** usar `${where}-${slot}` (zona + hueco) como `id`. Así un palet que no se mueve conserva su clave entre refrescos.
2. **Instancing:** dibujar los palets de cabeceras y playas con un `InstancedMesh`, igual que ya se hace con las ~20.000 ubicaciones de estantería en `Boxes` (`Scene.tsx`). Eso convierte cientos de llamadas de dibujo en unas pocas.

El paso 1 es pequeño y ya evita la mayoría de remontajes. El paso 2 solo merece la pena si tras el punto 2 el render sigue yendo justo.

---

## 4. Consulta inicial de bultos (prioridad 2)

**Problema.** Al arrancar, `fetchBultoProgress()` reconstruye cuántos bultos lleva cada camión ya atracado con:

```sql
... FROM dbo.logs WHERE tiporeferencia='idplanigrid' AND TRY_CAST(referencia AS INT)=@id
```

`TRY_CAST` sobre la columna impide usar índices: SQL Server recorre la tabla `logs` entera (todos los almacenes, todo el histórico) **por cada camión atracado**, y se lanzan en paralelo.

**Cambios propuestos.**

- Comparar como texto, que sí puede usar un índice sobre `referencia`:

  ```sql
  WHERE tiporeferencia = 'idplanigrid' AND referencia = @idTexto   -- @idTexto: sql.VarChar
  ```

- Acotar por fecha: solo filas desde la llegada del camión (`fecha >= p.fechallegada`). Así se lee solo el día en curso, no todo el histórico.

**Cómo comprobarlo.** Medir el tiempo de `start()` del watcher con 2–3 camiones atracados, antes y después.

---

## 5. Eventos del Planificador estructurados (prioridad 2, requiere modificar el Planificador)

**Situación actual.** Los eventos de camiones y bultos se deducen leyendo el texto libre de `logs.descripcion` y cruzando `planigrid`, `muellesasignados`, `expediciones` y `preavisos`. Funciona, pero es frágil: ya ha habido que corregirlo varias veces al descubrir formatos reales ("Se quita bulto" en vez de "Se elimina", sufijos `en:` y `(contenedor:)`, fechas de llegada y salida anuladas). La consulta en sí cuesta poco: una cada 2 s, que casi siempre devuelve 0 filas.

**Propuesta.** Que el Planificador, además de grabar en su base de datos, emita cada evento ya resuelto.

**Opción recomendada: envío HTTP al API.** "El API" es el propio servidor de este proyecto: la carpeta `api/`, el programa Node.js que escucha en el puerto 3001 y que ya lee el SQL y alimenta al visor (`/api/stream`, `/api/layout`…). El Planificador hace `POST /api/eventos/planificador` con el evento en JSON.
- Llega al instante, sin sondeo.
- No hay fichero compartido ni riesgo de escrituras mezcladas.
- Si el envío falla, el Planificador lo sabe y puede reintentar.
- Proteger el endpoint con un token compartido en una cabecera (`X-Api-Key`).

**Alternativa: fichero NDJSON.** Si el Planificador no puede hacer peticiones HTTP:
- Una línea por evento, solo añadiendo al final, un fichero por día (`planificador-2026-11-27.ndjson`). Nunca un único JSON con un array que se reescribe entero.
- Leerlo por tamaño, como el log de LUX (reutilizando su lector). `fs.watch` no es fiable en carpetas de red de Windows.
- Riesgo principal: **si varios puestos del Planificador escriben en el mismo fichero compartido, las escrituras pueden mezclarse y corromperlo.** Solo es seguro si hay un único escritor (un servidor central) o un fichero por puesto.
- Riesgo de doble escritura: si se graba en la base de datos pero falla el fichero, ese evento se pierde para el visor.

**Formato de evento propuesto** (igual para HTTP y NDJSON):

```json
{"id":815233,"ts":"2026-11-27T15:06:00Z","tipo":"bultoAdd","idplanigrid":199257,"inOut":"IN","muelle":11,"playa":"E207","albaran":"271126","usuario":"jperez"}
```

| Campo | Descripción |
|---|---|
| `id` | Identificador único del evento (puede ser el `id` de `logs`). Sirve para descartar duplicados si se reenvía. |
| `ts` | Fecha y hora del evento (ISO 8601, UTC). |
| `tipo` | `llegada`, `salida`, `llegadaAnulada`, `salidaAnulada`, `muelleAsignado`, `bultoAdd`, `bultoQuita`. |
| `idplanigrid` | Camión o viaje. |
| `inOut` | `IN` (preaviso / descarga) u `OUT` (expedición / carga). |
| `muelle` | Muelle vigente (número), o `null` si aún no tiene. |
| `playa` | Playa del bulto (`S201`…`S210`, `E201`…`E210`, mini-playas como `E208A`); solo en `bultoAdd`/`bultoQuita`. |
| `albaran` | Pedido o albarán; solo en eventos de bulto. |
| `usuario` | Quién hizo la acción en el Planificador. |

### 5.1 Funcionamiento diario

```
Operario ──▶ Planificador ──▶ BD Planificador
                  │
                  └──(POST evento JSON)──▶ API almacen3d :3001 ──(SSE)──▶ Visor 3D (navegador)
```

**Al arrancar el API**, antes de recibir ningún evento, hace una foto inicial por SQL (la consulta que ya existe: `fetchArrivedNow` + el progreso de bultos del punto 4): qué camiones están en el patio o atracados y cuántos bultos llevan. Así el visor empieza con el estado real aunque haya estado apagado.

**Con cada acción en el Planificador:**

1. El operario registra la acción (por ejemplo, añade un bulto al albarán).
2. El Planificador la graba en su base de datos, como siempre.
3. Justo después envía el `POST` con el evento al API.
4. El API comprueba la clave (`X-Api-Key`), valida el JSON y mira el `id`: si ya lo había recibido, lo ignora. Responde enseguida para no hacer esperar al Planificador.
5. El API pasa el evento a la lógica de camiones que ya existe (`handlePlanEvent` en `sqlSource.js`), que espera casi exactamente esos campos:

   | Evento | Qué se ve en el visor |
   |---|---|
   | `llegada` | El camión entra por la carretera y aparca en una plaza del patio |
   | `muelleAsignado` | Sale de la plaza y atraca de culo en su muelle (M5–M14) |
   | `bultoAdd` / `bultoQuita` | El operario de ese muelle lleva un palet entre camión y playa; el contador de la playa sube o baja |
   | `salida` | El camión se va del muelle |
   | `llegadaAnulada` / `salidaAnulada` | Se deshace: el camión desaparece del patio, o vuelve a su muelle |

6. El navegador lo recibe por SSE: posiciones de NPC y camiones cada 250 ms, palets con cada actualización lenta (ver punto 2).

### 5.2 Qué pasa si algo falla

- **El API está caído cuando el Planificador envía:** el envío falla por timeout, el Planificador lo ignora y sigue trabajando normal. Ese evento se pierde en el visor, pero al volver a arrancar el API la foto inicial por SQL recupera el estado correcto. Opcionalmente, el Planificador puede guardar los envíos fallidos y reintentarlos.
- **El mismo evento llega dos veces:** se ignora gracias al `id`.
- **Un bulto llega antes de que el camión esté atracado:** hoy se descarta. Con eventos por HTTP conviene guardarlo y aplicarlo cuando el camión llegue al muelle.

### 5.3 Ejemplo de envío desde el Planificador

Depende del lenguaje en que esté hecho. Si es C#/.NET, después de grabar en la base de datos:

```csharp
using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
http.DefaultRequestHeaders.Add("X-Api-Key", "<clave compartida>");

var evento = new {
    id = logId, ts = DateTime.UtcNow, tipo = "bultoAdd",
    idplanigrid = 199257, inOut = "IN", muelle = 11,
    playa = "E207", albaran = "271126", usuario = usuarioActual
};

try {
    await http.PostAsJsonAsync("http://<servidor-almacen3d>:3001/api/eventos/planificador", evento);
} catch {
    // Que nunca bloquee el Planificador: si el visor no responde, se ignora o se reintenta luego.
}
```

### 5.4 Requisitos

- **Dónde corre el API.** Para que el Planificador le pueda enviar eventos, el API tiene que estar en una máquina accesible desde la red de la empresa (por ejemplo un servidor junto a SRVFact) y con el puerto 3001 abierto en el firewall. En un portátil, los eventos solo llegarían mientras esté conectado a la red y con la misma IP.
- **El envío nunca debe frenar al Planificador:** timeout corto y errores ignorados, como en el ejemplo. Si el visor está apagado, el Planificador sigue funcionando igual.
- **Mismo `id` que la tabla `logs`.** Permite que el sondeo SQL y el envío HTTP funcionen a la vez sin animar dos veces el mismo evento (ver 5.5, paso 4).

### 5.5 Puesta en marcha

1. **Ruta en el API:** `POST /api/eventos/planificador`, con la clave y el control de duplicados. Se prueba enviando eventos a mano (con `curl` o Postman), sin tocar el Planificador.
2. **Despliegue:** decidir en qué máquina corre el API en producción, abrir el puerto 3001 y acordar la clave compartida.
3. **Planificador:** quien mantenga su código añade el envío en los puntos donde hoy graba esos 7 tipos de evento, usando como `id` el `id` de la tabla `logs`.
4. **Fase en paralelo:** el sondeo SQL actual y el envío HTTP funcionan a la vez. Gracias al `id` común, el control de duplicados evita animar dos veces. Durante unos días se compara en el log cuántos eventos llegan por cada vía y si falta alguno por HTTP.
5. **Corte:** cuando HTTP sea fiable, se desactiva el sondeo continuo y el SQL queda solo para la foto inicial al arrancar.

Hasta el paso 5 el sondeo SQL sigue de respaldo, así que el visor nunca deja de funcionar durante el cambio.

**Pendiente de decidir:** si el Planificador es una aplicación de escritorio que usan varios puestos o tiene un servidor central, y con qué lenguaje está hecho. De eso depende desde dónde se hace el envío HTTP y cómo se adapta el ejemplo de 5.3.

---

## 6. Movimientos de LUX que se descartan (prioridad 3, investigar)

**Problema.** En el log del API aparecen con frecuencia mensajes *"identificador X no apareció en p_visorMovimiento tras 90 s, se descarta"*: el movimiento se detecta en el log de LUX pero no se encuentra en `p_visorMovimiento`, y su animación se pierde. Además, cada reintento (cada ~2 s mientras haya pendientes) pide el listado completo del procedimiento.

**Qué investigar.**
- Cuántos se descartan frente a cuántos se resuelven (añadir un contador al log).
- Qué periodo cubre `p_visorMovimiento`: si solo devuelve los últimos N movimientos, en horas punta los más antiguos pueden salirse de la lista antes de que los busquemos.
- Si el emparejamiento por usuario + fecha falla por diferencias de formato o de segundos en la fecha.

---

## 7. Entorno de desarrollo (prioridad 3)

- Ahora mismo hay **6 servidores Vite** escuchando a la vez (puertos 5173–5178), restos de reinicios anteriores. Consumen memoria y hacen que el front acabe en un puerto distinto cada vez. Conviene cerrarlos y arrancar uno solo.
- Los reinicios del API con `node --watch` chocan a menudo con `EADDRINUSE` (el proceso anterior aún no ha soltado el puerto 3001). Un script de arranque único que libere el puerto antes de lanzar evitaría los bucles de reinicio.

---

## Lo que no hace falta optimizar

Revisado y descartado como cuello de botella:

- **Cálculo de KPIs** (`computeKpis`): un recorrido de unas 20.000 posiciones por segundo, menos de un milisegundo.
- **Navegación A\*** (`createNav`): rejilla de unas 12.000 celdas, se calcula una vez por tramo de recorrido, no por fotograma.
- **Evitar choques entre NPC** (`taskEngine.js`): comparación entre unos 24 NPC, insignificante.
- **Sondeo del Planificador**: una consulta cada 2 s por clave primaria, normalmente sin filas. Ver el punto 5 para el motivo real de cambiarlo, que es la fiabilidad, no el rendimiento.

---

## Orden de implementación sugerido

1. **Puntos 1 y 2** juntos: son los de más beneficio, cambios pequeños y fáciles de revertir.
2. **Punto 3, paso 1** (claves estables) y **punto 4**.
3. **Punto 5**, una vez decidido cómo puede emitir eventos el Planificador.
4. **Punto 6** como investigación aparte; **punto 7** cuando convenga.
