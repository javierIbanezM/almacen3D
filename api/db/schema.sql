/*
  Referencia de la tabla real usada por almacen3d (SOURCE=sql). No hay que ejecutar esto: la tabla ya existe
  en tu base de datos; esto documenta las columnas que lee la API (ver api/src/models/sources/sqlSource.js)
  y el formato de la columna `ubicacion`. Usuario de la API: solo SELECT sobre dbo.stockSGADet.

  dbo.stockSGADet - una fila por palet/handling-unit con stock (no hay fila = hueco libre):
    referencia   codigo de producto real; se repite en todos los palets de ese mismo articulo.
    propietario  cliente al que pertenece la mercancia.
    hu           identificador unico del palet/handling-unit (NO es el producto, no se usa para agrupar).
    cantidad     cantidad del palet.
    lote         lote (puede ser NULL).
    ubicacion    donde esta el palet. Tres formatos posibles:

  1) Estanteria: "602" + letra de cara (A-T) + bahia (3 digitos, empieza en 12, no en 1) + nivel (2 digitos)
     + 2 digitos que se ignoran. Ej. "602A0980101" = cara A, bahia 098 (bay interno 098-12=86), nivel 01.

     Cada CALLE real (por donde circula la trilateral) tiene DOS caras de estanteria enfrentadas, cada una
     con su propia letra: la calle mas cercana al muelle M5 / playa 201 es A (cara izquierda, entrada/verde)
     y B (cara derecha, salida/roja); la siguiente calle es C/D, espalda con espalda con la cara B de la
     anterior (sin pasillo de por medio); y asi hasta S/T, la calle mas alejada. Con AISLES=10 (10 calles)
     esto cubre exactamente las letras A a T. Ver decodeFaceLetter() en sqlSource.js.

  2) Cabecera de pasillo: "CAB2" + letra de cara (A-T, misma letra que en estanteria) + hueco (1 digito,
     1-6). Ej. "CAB2A1" = cara A (verde, entrada), hueco 1. "CAB2D1" = cara D (roja, salida), hueco 1.

  3) Playa de muelle: "S" (salida/expediciones) o "E" (entrada/descarga) + numero de playa (201 a 210).
     Ej. "S201", "E201". No trae hueco dentro de la playa (no hay fila/columna en el dato); los palets de
     una misma playa se reparten por orden entre sus 33 huecos (11x3).

  AISLES=10, BAYS y LEVELS (api/.env) deben coincidir con el tamano real de bahias/alturas de tu almacen.
*/
