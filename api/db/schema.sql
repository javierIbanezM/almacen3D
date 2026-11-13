/*
  Esquema generico de ejemplo para almacen3d.
  Cuando pases tus tablas reales, solo hay que redefinir la vista vw_bodega_posiciones;
  la API y el visor no cambian.
  Usuario de la API: solo SELECT sobre la vista.
*/

CREATE TABLE dbo.bodega_ubicacion (
    id          VARCHAR(20)  NOT NULL PRIMARY KEY,   -- ej. A-02-D05-3
    zona        VARCHAR(10)  NOT NULL,
    pasillo     INT          NOT NULL,               -- base 1
    lado        BIT          NOT NULL,               -- 0 izquierda, 1 derecha
    bahia       INT          NOT NULL,               -- base 1
    nivel       INT          NOT NULL,               -- base 1
    bloqueada   BIT          NOT NULL DEFAULT 0
);

CREATE TABLE dbo.bodega_stock (
    ubicacion_id VARCHAR(20)  NOT NULL REFERENCES dbo.bodega_ubicacion(id),
    sku          VARCHAR(40)  NOT NULL,
    descripcion  VARCHAR(120) NULL,
    cantidad     DECIMAL(18,2) NOT NULL,
    lote         VARCHAR(30)  NULL,
    cliente      VARCHAR(80)  NULL,
    rotacion     DECIMAL(12,2) NOT NULL DEFAULT 0,   -- movimientos/mes del SKU
    reservado    BIT          NOT NULL DEFAULT 0,
    alerta       BIT          NOT NULL DEFAULT 0,     -- vencimiento, daño, etc.
    ultima_mod   DATETIME2    NOT NULL DEFAULT SYSUTCDATETIME(),
    PRIMARY KEY (ubicacion_id, sku)
);
GO

CREATE INDEX IX_bodega_stock_ultima_mod ON dbo.bodega_stock (ultima_mod) INCLUDE (ubicacion_id);
GO

CREATE OR ALTER VIEW dbo.vw_bodega_posiciones AS
SELECT  u.id, u.zona, u.pasillo, u.lado, u.bahia, u.nivel,
        CASE WHEN u.bloqueada = 1 THEN 'blocked'
             WHEN s.ubicacion_id IS NULL THEN 'free'
             WHEN s.alerta = 1 THEN 'alert'
             WHEN s.reservado = 1 THEN 'reserved'
             ELSE 'occupied' END AS estado,
        s.sku, s.descripcion, s.cantidad, s.lote, s.cliente, COALESCE(s.rotacion, 0) AS rotacion,
        COALESCE(s.ultima_mod, CAST('2000-01-01' AS DATETIME2)) AS ultima_mod
FROM dbo.bodega_ubicacion u
LEFT JOIN dbo.bodega_stock s ON s.ubicacion_id = u.id;
GO
