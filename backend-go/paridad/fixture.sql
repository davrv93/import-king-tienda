-- Fixture de la prueba de paridad PHP ↔ Go (solo LOCAL).
--
-- Crea tres empresas de prueba con slug «ik-paridad*», con datos raros a
-- propósito (marcas con espacios, géneros vacíos, «destacado» como cadena,
-- atributos que son listas, ofertas, pedidos con items `{}`…), más usuarios de
-- prueba y sus sucursales. Lo borra limpiar.sql. NUNCA se corre en producción:
-- paridad.py se niega si el puerto de PHP no es local.
--
-- Todo lo creado lleva «paridad» en el slug, el correo o el código, para que
-- limpiar.sql lo encuentre sin ambigüedad.

BEGIN;

-- (paridad.py corre limpiar.sql antes, por si quedó algo de una corrida anterior.)

INSERT INTO companies (slug, nombre_comercial, razon_social, ruc, sunat_mode, direccion, distrito,
                       telefono, logo_data, business_type, is_active, config_json)
VALUES
  ('ik-paridad', 'Paridad Perfumes', 'PARIDAD PERFUMES S.A.C.', '20999999991', 'produccion',
   'Av. Prueba 123', 'Miraflores', '(01) 925-111-222', 'logo-de-prueba', 'perfumeria', true,
   '{"motorGlobal": " Hibrido "}'),
  ('ik-paridad-cerrada', 'Paridad Cerrada', 'PARIDAD CERRADA S.A.C.', '20999999992', 'beta',
   NULL, NULL, NULL, NULL, 'perfumeria', true, NULL),
  ('ik-paridad-inactiva', 'Paridad Inactiva', 'PARIDAD INACTIVA S.A.C.', '20999999993', 'beta',
   NULL, NULL, NULL, NULL, 'perfumeria', false, NULL);

-- Atajos.
CREATE TEMP TABLE pp AS SELECT
  (SELECT id FROM companies WHERE slug = 'ik-paridad') AS p,
  (SELECT id FROM companies WHERE slug = 'ik-paridad-cerrada') AS c,
  (SELECT id FROM companies WHERE slug = 'ik-paridad-inactiva') AS i,
  (SELECT id FROM companies WHERE slug = 'import-king') AS ik;

INSERT INTO categories (name, company_id, created_at, updated_at)
SELECT n, (SELECT p FROM pp), now(), now() FROM unnest(ARRAY['Árabe', 'Zeta', 'alfa', 'Sin usar']) AS n;

-- La tienda está encendida en «ik-paridad» y apagada en «ik-paridad-cerrada».
INSERT INTO core_app_installations (company_id, app_id, app_slug, status, created_at, updated_at)
SELECT (SELECT p FROM pp), id, 'vitrina-web', 'active', now(), now() FROM core_apps WHERE slug = 'vitrina-web';
INSERT INTO core_app_installations (company_id, app_id, app_slug, status, created_at, updated_at)
SELECT (SELECT c FROM pp), id, 'vitrina-web', 'paused', now(), now() FROM core_apps WHERE slug = 'vitrina-web';

-- Productos: 30 publicables (más de una página de 24) y varios que NO deben salir.
INSERT INTO products (company_id, name, price, cost, stock, status, manufacturer, concentration,
                      category_id, image_path, atributos, code, created_at, updated_at)
SELECT (SELECT p FROM pp), v.name, v.price, v.cost, v.stock, v.status, v.manufacturer, v.conc,
       (SELECT id FROM categories WHERE company_id = (SELECT p FROM pp) AND name = v.cat),
       v.img, v.atrib::jsonb, 'PARIDAD-' || v.ord, now() - (v.ord || ' minutes')::interval, now()
FROM (VALUES
  (1,  'Aurora Rosa',        120.00, 40.00, 5,    'ok',   'Lattafa',    'EDP', 'Árabe', 'product-images/paridad/1.webp', '{"genero":"mujer","familia":"Floral","ml":100,"destacado":true,"notas":{"salida":"Bergamota","corazon":"Rosa","fondo":"Ámbar"},"descripcion":"Descripción con ñ, \"comillas\" y </script>"}'),
  (2,  'Bruma Azul',          89.90, 30.00, 3,    'ok',   ' Lattafa ',  'EDT', 'Árabe', NULL, '{"genero":"hombre","ml":"50ml","familia":"Acuática"}'),
  (3,  'Cedro Noble',         75.50, 25.00, 0,    'ok',   'lattafa',    'EDP', 'Zeta',  NULL, '{"genero":"","familia":"Amaderada","ml":75.9}'),
  (4,  'Duna Dorada',        150.00, 60.00, 8,    'ok',   'Armaf',      'Parfum','alfa', NULL, '{"genero":"unisex","destacado":"0","familia":"Oriental"}'),
  (5,  'Eclipse',             99.00, 33.00, 2.5,  'ok',   'Armaf',      'EDP', 'alfa',  NULL, '{"destacado":"false"}'),
  (6,  'Flor de Azahar',      65.00, 20.00, -2,   'ok',   '0',          'EDC', NULL,    NULL, '{"genero":"mujer","familia":"12"}'),
  (7,  'Gema Oculta',         70.00, 20.00, 4,    'ok',   NULL,         NULL,  NULL,    NULL, '[]'),
  (8,  'Horizonte',           80.00, 20.00, 6,    'ok',   '10',         'EDP', 'Zeta',  NULL, '{}'),
  (9,  'Ícaro',               81.00, 20.00, 7,    'ok',   '9',          'EDP', 'Zeta',  NULL, NULL),
  (10, 'Jazmín Nocturno',     82.00, 20.00, 1,    'ok',   'B',          'EDP', NULL,    NULL, '{"genero":"MUJER","familia":"Floral"}'),
  (11, 'Kalima',              83.00, 20.00, 9,    'ok',   'a',          'EDP', NULL,    NULL, '{"genero":"hombre","familia":"floral","ml":"0"}'),
  (12, 'Luna Plateada',       84.00, 20.00, 10,   'ok',   'Afnan',      'EDP', 'Árabe', NULL, '{"genero":"mujer","destacado":1}'),
  (13, 'Marea',               85.00, 20.00, 11,   'ok',   'Afnan',      'EDP', 'Árabe', NULL, '{"genero":"hombre"}'),
  (14, 'Nácar',               86.00, 20.00, 12,   'ok',   'Afnan',      'EDP', 'Árabe', NULL, '{"genero":"unisex"}'),
  (15, 'Ópalo',               87.00, 20.00, 13,   'ok',   'Rasasi',     'EDP', 'Árabe', NULL, '{"genero":"mujer","ml":30}'),
  (16, 'Perla Negra',         88.00, 20.00, 14,   'ok',   'Rasasi',     'EDP', 'Árabe', NULL, '{"genero":"hombre","ml":200}'),
  (17, 'Quimera',             89.00, 20.00, 15,   'OK',   'Rasasi',     'EDP', 'Árabe', NULL, '{"genero":"unisex","publicado":true}'),
  (18, 'Rubí',                90.00, 20.00, 16,   'Activo','Rasasi',     'EDP', 'Árabe', NULL, '{"genero":"mujer"}'),
  (19, 'Safiro',              91.00, 20.00, 17,   'ok',   'Swiss Arabian','EDP','Árabe', NULL, '{"genero":"hombre"}'),
  (20, 'Tabaco Real',         92.00, 20.00, 18,   'ok',   'Swiss Arabian','EDP','Árabe', NULL, '{"genero":"hombre","familia":"Especiada"}'),
  (21, 'Uva Silvestre',       93.00, 20.00, 19,   'ok',   'Swiss Arabian','EDP','Árabe', NULL, '{"genero":"mujer","familia":"Frutal"}'),
  (22, 'Vainilla Suave',      94.00, 20.00, 20,   'ok',   'Al Haramain','EDP', 'Árabe', NULL, '{"genero":"mujer","familia":"Gourmand"}'),
  (23, 'Wadi',                95.00, 20.00, 21,   'ok',   'Al Haramain','EDP', 'Árabe', NULL, '{"genero":"unisex"}'),
  (24, 'Xanadú',              96.00, 20.00, 22,   'ok',   'Al Haramain','EDP', 'Árabe', NULL, '{"genero":"hombre"}'),
  (25, 'Yute',                97.00, 20.00, 0,    'ok',   'Al Haramain','EDP', 'Árabe', NULL, '{"genero":"mujer"}'),
  (26, 'Zafra',               98.00, 20.00, 24,   'ok',   'Ajmal',      'EDP', 'Zeta',  NULL, '{"genero":"hombre"}'),
  (27, 'Ámbar Antiguo',       99.00, 20.00, 25,   'ok',   'Ajmal',      'EDP', 'Zeta',  'product-images/paridad/no-existe.webp', '{"genero":"unisex"}'),
  (28, 'Brisa Marina',       100.00, 20.00, 26,   'ok',   'Ajmal',      'EDP', 'Zeta',  'sunat-certs/9/certificado.pfx', '{"genero":"mujer"}'),
  (29, 'Canela',             101.00, 20.00, 27,   'ok',   'Ajmal',      'EDP', 'Zeta',  NULL, '{"genero":"hombre","destacado":true}'),
  (30, 'Dátil',              102.00, 20.00, 28,   'ok',   'Ajmal',      'EDP', 'Zeta',  NULL, '{"genero":"mujer","destacado":true}'),
  -- Los que NO deben salir en la tienda:
  (31, 'Baja Total',          50.00, 10.00, 5,    'baja', 'Ajmal',      'EDP', 'Zeta',  NULL, '{"genero":"mujer"}'),
  (32, 'Baja Mayúsculas',     50.00, 10.00, 5,    'BAJA', 'Ajmal',      'EDP', 'Zeta',  NULL, '{"genero":"mujer"}'),
  (33, 'Sin Precio',           0.00, 10.00, 5,    'ok',   'Ajmal',      'EDP', 'Zeta',  NULL, '{"genero":"mujer"}'),
  (34, 'Oculto',              50.00, 10.00, 5,    'ok',   'Oculta',     'EDP', 'Zeta',  NULL, '{"genero":"mujer","publicado":false}'),
  (35, 'Fusionado',           50.00, 10.00, 5,    'fusionado','Ajmal',  'EDP', 'Zeta',  NULL, NULL)
) AS v(ord, name, price, cost, stock, status, manufacturer, conc, cat, img, atrib);

-- Un producto de la empresa con la tienda cerrada (no debe verse nunca desde otra).
INSERT INTO products (company_id, name, price, cost, stock, status, manufacturer, code, created_at, updated_at)
SELECT (SELECT c FROM pp), 'Secreto de Cerrada', 77.00, 7.00, 3, 'ok', 'Cerrada', 'PARIDAD-C1', now(), now();

-- Lotes de «ik-paridad» para GET /api/products: precio FEFO, lote observado
-- (bloqueado), ubicaciones y un lote agotado.
INSERT INTO product_lots (product_id, lot, stock, qty, qty_available, price, cost, quality_status, status,
                          expiry_date, location, company_id, created_at, updated_at)
SELECT pr.id, v.lot, v.qty, v.qty, v.qty, v.price, 10, v.qs, v.st, v.vence::date, v.loc, (SELECT p FROM pp), now(), now()
FROM (VALUES
  ('PARIDAD-1', 'L-A1', 3.000, 0.00,  'aprobado',  'ok',        '2027-01-01', 'Vitrina 1'),
  ('PARIDAD-1', 'L-A2', 2.500, 110.00,'aprobado',  'ok',        '2026-12-01', 'Almacén'),
  ('PARIDAD-1', 'L-A3', 1.000, 0.00,  'observado', 'ok',        '2026-11-01', NULL),
  ('PARIDAD-2', 'L-B1', 0.000, 95.00, 'aprobado',  'ok',        '2026-11-15', 'Vitrina 2'),
  ('PARIDAD-2', 'L-B2', 4.000, 0.00,  'cuarentena', 'bloqueado', NULL,         ''),
  ('PARIDAD-3', 'L-C1', 1.250, 70.00, 'aprobado',  'ok',        NULL,         'Vitrina 3')
) AS v(code, lot, qty, price, qs, st, vence, loc)
JOIN products pr ON pr.code = v.code AND pr.company_id = (SELECT p FROM pp);

-- Configuración de la tienda: diseño con valores fuera de rango, ofertas, pagos con claves de más.
INSERT INTO system_settings (key, value, created_at, updated_at)
SELECT 'vitrina.c' || (SELECT p FROM pp) || '.json', json_build_object(
  'titulo', '  Título con espacios  ',
  'bajada', 'Perfumería árabe',
  'horario', 'L-V 10 a 7',
  'delivery_texto', 'Gratis en Lima',
  'whatsapp', '925 064 242',
  'comprobantes', json_build_array('nota', 'boleta', 'factura'),
  'pagos', json_build_object(
     'yape', json_build_object('titular', 'Ana', 'numero', '999888777', 'extra', 'no-sale'),
     'transferencia', json_build_object('banco', 'BCP', 'cuenta', '123', 'swift', 'no-sale')),
  'diseno', json_build_object(
     'inicio_estilo', 'esencial', 'carrusel_limite', '6', 'catalogo_columnas', 3,
     'catalogo_por_pagina', 24, 'ciudad_activa', 'no', 'ciudad_animada', 'quizas',
     'ciudad_ficha', 0, 'ciudad_titulo', repeat('Título largo ', 12), 'ciudad_resena', 5,
     'catalogo_densidad', 'amplia', 'catalogo_detalles', ' on ', 'animaciones', 'off'),
  'destacados', json_build_array(
     json_build_object('id', (SELECT id FROM products WHERE code = 'PARIDAD-1'), 'oferta', '99.90'),
     json_build_object('id', (SELECT id FROM products WHERE code = 'PARIDAD-2'), 'oferta', NULL),
     json_build_object('id', (SELECT id FROM products WHERE code = 'PARIDAD-3')),
     json_build_object('id', (SELECT id FROM products WHERE code = 'PARIDAD-4'), 'oferta', 70)),
  'ofertas_desde', '2026-01-01',
  'ofertas_hasta', '2099-12-31'
)::text, now(), now();

-- Sucursales de «ik-paridad»: A (por defecto), B y C (inactiva).
INSERT INTO branches (company_id, code, name, is_active, is_default, created_at, updated_at)
SELECT (SELECT p FROM pp), v.code, v.name, v.act, v.def, now(), now()
FROM (VALUES ('PARIDAD-A', 'Paridad A', true, true),
             ('PARIDAD-B', 'Paridad B', true, false),
             ('PARIDAD-C', 'Paridad C', false, false)) AS v(code, name, act, def);

-- Usuarios de prueba (la contraseña es un hash inservible: nadie entra con ellos).
INSERT INTO users (name, email, password, role, is_active, company_id, branch_ids, created_at, updated_at)
VALUES
  ('Paridad Admin',     'admin@paridad.test',     '!', 'admin',    true,  (SELECT p FROM pp), NULL, now(), now()),
  ('Paridad Cajera',    'cajera@paridad.test',    '!', 'vendedor', true,  (SELECT p FROM pp),
     json_build_array((SELECT id FROM branches WHERE code = 'PARIDAD-A')), now(), now()),
  ('Paridad Contador',  'contador@paridad.test',  '!', 'contador', true,  (SELECT p FROM pp), '[]', now(), now()),
  ('IK Cajero Paridad', 'cajero-ik@paridad.test', '!', 'vendedor', true,  (SELECT ik FROM pp), NULL, now(), now()),
  ('Paridad Inactivo',  'inactivo@paridad.test',  '!', 'admin',    false, (SELECT p FROM pp), NULL, now(), now()),
  ('Paridad Huérfano',  'huerfano@paridad.test',  '!', 'admin',    true,  (SELECT i FROM pp), NULL, now(), now());

-- Ventas para el número de comprobante de los pedidos.
INSERT INTO sales (company_id, number, document_type, total, created_at, updated_at)
SELECT (SELECT p FROM pp), v.n, 'nota', 100, now(), now()
FROM (VALUES ('NV01-PARIDAD1'), ('NV01-PARIDAD2')) AS v(n);

INSERT INTO pedido_secuencias (company_id, prefijo, ultimo, created_at, updated_at)
SELECT (SELECT p FROM pp), 'PX07', 30, now(), now();

-- 30 pedidos de «ik-paridad» con estados, items y vouchers variados.
INSERT INTO wa_pedidos (company_id, numero, nombre, estado, origen, items, no_encontrados, total, modalidad,
                        direccion_texto, lat, lng, comprobante_tipo, doc_cliente, yape_ruta, yape_monto,
                        yape_nombre, sale_id, delivery_actualizado_at, rechazo_motivo, nota, codigo, email,
                        pago_metodo, voucher_valido, voucher_nota, created_at, updated_at)
SELECT (SELECT p FROM pp),
       '51925111' || lpad(g::text, 3, '0'),
       CASE WHEN g = 3 THEN 'MARÍA Pérez' WHEN g = 4 THEN NULL ELSE 'Cliente ' || g END,
       (ARRAY['web','por_validar','pagado','entregado','rechazado','vencido','armando','en_camino','por_recoger','cancelado'])[1 + g % 10],
       CASE WHEN g % 2 = 0 THEN 'web' ELSE NULL END,
       (CASE g % 6
          WHEN 0 THEN '[{"product_id":1,"nombre":"Aurora Rosa","qty":2,"precio":88.0,"subtotal":176.0,"sin_stock":false}]'
          WHEN 1 THEN '{}'
          WHEN 2 THEN NULL
          WHEN 3 THEN '[]'
          WHEN 4 THEN '{"0":"a","1":"b"}'
          ELSE '{"x":{"y":[]}, "z": 1.50}' END)::json,
       (CASE WHEN g % 5 = 0 THEN '["Perfume X"]' ELSE NULL END)::json,
       CASE WHEN g % 7 = 0 THEN NULL ELSE 100 + g * 1.5 END,
       CASE WHEN g % 3 = 0 THEN 'delivery' ELSE 'recojo' END,
       CASE WHEN g % 3 = 0 THEN 'Calle ' || g ELSE NULL END,
       CASE WHEN g % 4 = 0 THEN -12.1234567 ELSE NULL END,
       CASE WHEN g % 4 = 0 THEN -77.0300000 ELSE NULL END,
       (ARRAY['nota','boleta','factura'])[1 + g % 3],
       CASE WHEN g % 3 = 1 THEN '20999999' || lpad(g::text, 3, '0') ELSE NULL END,
       CASE WHEN g % 4 = 1 THEN 'vouchers/x/' || g || '.jpg' WHEN g % 4 = 2 THEN '0' ELSE NULL END,
       CASE WHEN g % 4 = 1 THEN 50.25 ELSE NULL END,
       CASE WHEN g % 4 = 1 THEN 'Titular ' || g ELSE NULL END,
       CASE WHEN g = 5 THEN (SELECT id FROM sales WHERE number = 'NV01-PARIDAD1')
            WHEN g = 6 THEN 999999999 ELSE NULL END,
       CASE WHEN g % 8 = 0 THEN (now() AT TIME ZONE 'America/Lima') - interval '90 seconds' ELSE NULL END,
       CASE WHEN g % 10 = 4 THEN 'Pago incompleto' ELSE NULL END,
       CASE WHEN g = 7 THEN 'migrado de Tumisoft · convertido allí en NV01-77' WHEN g = 8 THEN 'Tienda web · regalo' ELSE NULL END,
       'PX07-' || lpad(g::text, 6, '0'),
       CASE WHEN g % 2 = 1 THEN 'c' || g || '@paridad.test' ELSE NULL END,
       (ARRAY['yape','plin','transferencia','efectivo'])[1 + g % 4],
       CASE g % 3 WHEN 0 THEN NULL WHEN 1 THEN true ELSE false END,
       CASE WHEN g % 3 = 2 THEN 'Monto no coincide' ELSE NULL END,
       (now() AT TIME ZONE 'America/Lima') - (g || ' hours')::interval,
       (now() AT TIME ZONE 'America/Lima') - (g || ' minutes')::interval
FROM generate_series(1, 30) AS g;

COMMIT;
