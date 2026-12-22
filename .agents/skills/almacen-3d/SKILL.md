---
name: almacen-3d
description: Usa esta guía para cambios en los paneles React, selección, filtros, cámara, navegación, animación y rendimiento de la escena Three.js de Almacén 3D.
---

# Verificar la vista del almacén

Reproduce el problema con una ubicación identificable y conserva su código para comparar panel y escena. Las rutas del cliente parten de web/src.

Consulta ESTADO_PROYECTO.md, sección 2, para identificar el recorrido físico esperado. Para palés en playas y cabeceras revisa los apartados 2 y 3 de OPTIMIZACIONES.md junto con PalletsView en Entities.tsx. Comprueba que un evento de movimiento de operarios conserve los palés y que al mover una HU se pueda seleccionar en su nuevo destino sin duplicarla en el origen.

- Para filtros o selección, sigue el evento desde views/LeftPanel.tsx o RightPanel.tsx por views/App.tsx y controllers/useWarehouseController.ts. Revisa models/search.ts y comprueba qué sucede al quitar el filtro con una selección activa.
- Para cámara o posiciones, contrasta models/geometry.ts con api/src/models/world.js y plantLayout.js. Comprueba ambos lados de un pasillo y las alturas extremas. Si cambias navegación, ejecuta también las pruebas nav.test.js y paso.test.js desde api con node --test.
- Para saltos de movimiento, compara las posiciones recibidas en controllers/useWarehouse.ts con views/motion.ts y el dibujo en Entities.tsx o Vehicles.tsx. Si el salto ya aparece en el evento, sigue la guía almacen-datos.
- Para rendimiento, revisa views/Scene.tsx e Instanced.tsx. Compara la misma cámara y carga antes y después. Conserva el vínculo entre instancia y ubicación al filtrar o recolorear.

Ejecuta el build de web desde la raíz según AGENTS.md. En modo demo, busca una ubicación, selecciónala, mueve la cámara y verifica que el resaltado y el panel concuerdan tras varias actualizaciones. Si cambia un panel, comprueba también el ancho estrecho.
