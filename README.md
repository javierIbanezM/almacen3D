# WMS 3D · Almacén 3D

Visor 3D de bodega en tiempo real con arquitectura MVC: racks, muelles, patio de maniobras con camiones, playas de recepción/despacho, grúas y operarios que se mueven por rutas reales (sin atravesar racks, paredes ni vallado), mapa de calor por rotación y propuesta de reorganización ABC. Versión genérica con datos simulados; el adaptador SQL Server está listo.

## Arrancar

```bash
npm run install:all           # una vez
npm run dev:api               # http://localhost:3001  (copia api/.env.example a api/.env)
npm run dev:web               # http://localhost:5173
```

Si el puerto 3001 o 5173 está ocupado por una ejecución anterior, ciérrala primero.

## Qué incluye

- **Modos:** Ocupación (estados), Mapa de calor (rotación mov/mes) y Propuesta de orden (reorganización por rotación ABC con ahorro de recorrido, plan por etapas y movimientos de mayor impacto).
- **Estanterías:** 20 pasillos rotulados **A a T** (A junto a la playa 201; la letra va al revés del índice interno, ver `aisleLetter` en `domain.js`/`geometry.ts`), cada uno con dos lados (D derecha, I izquierda según entra la trilateral). Cada lado tiene posiciones **1 a 131 en módulos de 3 palés de punta** (un bastidor cada 3 palés) y **hasta 11 alturas**. Código de ubicación: `PASILLO-LADO-POSICIÓN-ALTURA`, p. ej. `C-D-045-03`. Cada hueco muestra su palet de madera con la carga encima.
- **Muelles y playas reales:** **10 puertas fijas M5 a M14** (nunca más), cada una con su **playa 201 a 210** delante, en el mismo orden (M5/201 junto al pasillo A, M14/210 en el extremo opuesto). Hay un **pilar** de la marquesina cada 2 puertas (entre 202-203, 204-205, 206-207 y 208-209): son obstáculos reales, nadie los atraviesa.
- **Operativa (todo con rutas reales, nada atraviesa racks, paredes, pilares ni vallado):**
  - **Camiones:** entran por la carretera, maniobran en el patio, **aparcan de culo** en su muelle (descarga en M5-M9, carga en M10-M14) y **salen de cara**. Esperan en plazas del patio si no hay muelle libre.
  - **Playas:** una por muelle, **en vertical, alineada con su camión** (misma dirección), de **33 palés europeos** (11 filas x 3). Entre el culo del camión y la playa hay un apron de maniobra, y entre la playa y las entradas de pasillo queda la calle frontal.
  - **Pedidos de tamaño variable:** cada camión trae o se lleva entre 8 y 33 palés. **Cada palé que entra o sale se ve dentro del remolque** (13,6 m, 11 filas de 3). Un camión de carga solo se va con su pedido completo; uno de descarga, cuando queda vacío.
  - **Entrada de cada pasillo:** a la derecha de la trilateral, zona de **6 palés** de entrada; a la izquierda, zona de **6 palés** de salida de pedidos. Funcionan como cola.
  - **Trilaterales (naranja):** solo hay **9 máquinas reales** para los 20 pasillos; el pool se reparte entre los pasillos con trabajo pendiente (una trilateral se queda en el suyo mientras tenga algo que hacer, y si se queda sin nada viaja por la calle segura a otro pasillo libre que sí tenga). Dentro de un pasillo no sale de él, siempre mira hacia el fondo y retrocede. Sube las horquillas al nivel, las gira hacia el rack y mete o saca el palé.
  - **Transpaletas eléctricas con persona encima:** azul carga el camión desde la playa de su muelle · verde coge un palé real de la salida del pasillo y lo deja en la playa del camión que se está cargando · rojo lleva palés de la playa de recepción a la entrada del pasillo · violeta descarga el camión a la playa. Entran de frente en el camión y salen marcha atrás mirando al interior; tras dejar o coger un palé **retroceden y se van**.
  - **Amarillo (a pie, una persona):** va de playa en playa dando de alta la mercancía (una fila de hasta 3 palés por parada).
- **Movimiento fluido:** la simulación avanza 4 veces por segundo y el visor interpola de forma continua entre muestras, así que no va a trompicones.
- **Interfaz:** cabecera con modos, "Iluminar vacías" y "Grúas" (trilaterales), panel izquierdo por modo con leyenda de colores y actividad en vivo, ficha de la ubicación con módulo y mapas de posiciones, y barra de vistas (Planta, 3D, Isométrico, Andenes, Pasillo, zoom). Vista inicial por URL: `?cam=x,y,z,tx,ty,tz`.

## Estructura MVC

```
api/src
  models/        warehouseModel.js (acceso a datos), domain.js (ABC, KPIs, ids, parseo de codigos),
                 world.js (geometria + navegacion A*), taskEngine.js (motor de tareas, compartido),
                 catalog.js (SKUs y rotacion), optimizer.js (propuesta),
                 sources/demoSource.js (simulacion al azar), sources/eventSource.js (eventos reales desde JSON)
                 y sources/sqlSource.js (SQL Server)
  controllers/   warehouseController.js (REST), streamController.js (SSE en vivo)
  views/         warehouseView.js (serializa JSON/SSE)
  routes.js, server.js
web/src
  models/        types.ts, geometry.ts, colors.ts, views.ts
  controllers/   useWarehouse.ts (datos en vivo), useOptimizer.ts, useWarehouseController.ts (modo, filtros, seleccion, camara)
  views/         App, Header, LeftPanel, RightPanel, CameraBar, Scene, Entities, Environment, Vehicles, Tag, motion.ts, styles.css
```

Endpoints: `/api/state`, `/api/stream` (SSE), `/api/optimizer`, `/api/kpis`, `/api/layout`, `/api/buscar?q=`, `/api/health`.

## Modo eventos reales (`SOURCE=events`)

En vez de una simulación al azar, el almacén se mueve a partir de eventos de verdad: un fichero JSON con los
movimientos (`{"from": "...", "to": "..."}`), que el API relee cada vez que cambia. Por cada evento aparece un NPC
real haciendo ese movimiento exacto, con la física del resto del visor (rutas A*, trilaterales que no salen de su
pasillo, relevo automático por la entrada/salida del pasillo cuando un extremo es un rack de otro pasillo).

```bash
# api/.env
SOURCE=events
EVENTS_FILE=./data/events.json
```

**Formato de un evento** (array JSON, se puede ir ampliando mientras el API está corriendo):

```json
{ "id": "evt-1", "from": "C-D-045-03", "to": "201", "sku": "SKU-123", "desc": "Toallas", "qty": 24, "role": "putaway" }
```

- `from` / `to` admiten tres tipos de código: una **ubicación de rack** (`PASILLO-LADO-POSICIÓN-ALTURA`, igual que en el visor), un **número de playa** (`"201"`) o un **muelle** (`"M7"`, junto a su boca; esta versión no simula el camión en ese muelle).
- `id` es opcional, pero evita reprocesar el mismo evento si el fichero se reescribe entero; sin `id` basta con **añadir** eventos al final del array, nunca reordenar ni borrar los anteriores.
- `sku`, `desc`, `client`, `qty`, `lot`, `role` son opcionales (si falta `sku`, se usa un producto del catálogo de ejemplo).
- Eventos que no se pueden resolver (código inválido, origen vacío, destino ya ocupado) se registran y se saltan; no bloquean los siguientes. Se ven en el log del API (`[events] ...`).

Para probarlo a mano sin esperar al sistema real: `node scripts/append-event.mjs <desde> <hasta>` (ver `api/data/events.sample.json` para más ejemplos).

## Conectar tu base de datos (`SOURCE=sql`)

Lee **tres vistas** de SQL Server (redefínelas con tus tablas reales; la API y el visor no cambian) — ver `api/db/schema.sql` para el esquema de ejemplo completo y comentado:

| Vista | Qué representa | Columnas |
|---|---|---|
| `dbo.vw_bodega_posiciones` | Ubicaciones de estantería | `id, zona, pasillo, lado, bahia, nivel, estado, sku, descripcion, cantidad, lote, cliente, rotacion, ultima_mod` |
| `dbo.vw_bodega_cabeceras` | Palets en las zonas de 6 huecos de entrada/salida de cada pasillo | `pasillo, lado ('E' entrada/derecha, 'S' salida/izquierda), posicion (1-6), sku, descripcion, cantidad, lote, cliente, ultima_mod` |
| `dbo.vw_bodega_playas` | Palets en las playas de muelle (201-210, 33 huecos = 11×3 cada una) | `playa ("201".."210"), fila (1-11), columna (1-3), sku, descripcion, cantidad, lote, cliente, ultima_mod` |

**Convención de `pasillo`**: es un número 1-based donde **1 = pasillo "A"** (el más cercano al muelle M5 y a la playa 201), igual que en el resto del visor (ver `aisleLetter` en `api/src/models/domain.js`). `lado`: 0 = derecha (D), 1 = izquierda (I).

**Pasos:**
1. Adapta `api/db/schema.sql` a tus tablas reales (las tres vistas).
2. `cp api/.env.example api/.env` y rellena `DB_SERVER`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` con un usuario de **solo SELECT**. Pon `AISLES`/`BAYS`/`LEVELS` al tamaño real de tu almacén.
3. `SOURCE=sql` y arranca el API; si falla la conexión, el mensaje de error te dice qué revisar.
4. `mssql` requiere Node 20.19+ o 22+ en versiones recientes del paquete; este proyecto fija `mssql@9.3.2`, que sí funciona en Node 20.12 (versión ya comprobada).

**Qué se ve y qué no:** las ubicaciones de estantería, las cabeceras de pasillo y las playas reflejan los datos reales de tu BD, igual que en el modo demo. Los **camiones y los operarios/trilaterales no se simulan** en este modo (no hay de dónde sacar su posición en vivo); si además quieres ver el movimiento de NPCs reales, usa `SOURCE=events` con un fichero de eventos que registre los movimientos de tu WMS (ver arriba) — son modos independientes por ahora, pensados para combinarse más adelante si hace falta.

## Pruebas

```bash
cd api && npm test    # 38 pruebas: navegación sin colisiones, simulación, eventos reales, optimizador, dominio
cd web && npm run build
```
