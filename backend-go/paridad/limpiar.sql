-- Borra TODO lo que crea fixture.sql (y los tokens de prueba). Idempotente.
-- Se reconoce por el slug «ik-paridad*», el correo «@paridad.test» y el
-- client_id «paridad-go» de los tokens.
BEGIN;
CREATE TEMP TABLE IF NOT EXISTS paridad_emp AS SELECT id FROM companies WHERE slug LIKE 'ik-paridad%';
DELETE FROM oauth_access_tokens
 WHERE client_id = 'paridad-go'
    OR user_id IN (SELECT id FROM users WHERE email LIKE '%@paridad.test');
DELETE FROM wa_pedidos         WHERE company_id IN (SELECT id FROM paridad_emp);
DELETE FROM pedido_secuencias  WHERE company_id IN (SELECT id FROM paridad_emp);
DELETE FROM sales              WHERE company_id IN (SELECT id FROM paridad_emp);
DELETE FROM product_lots       WHERE product_id IN (SELECT id FROM products WHERE company_id IN (SELECT id FROM paridad_emp));
DELETE FROM products           WHERE company_id IN (SELECT id FROM paridad_emp);
DELETE FROM categories         WHERE company_id IN (SELECT id FROM paridad_emp);
DELETE FROM branches           WHERE company_id IN (SELECT id FROM paridad_emp);
DELETE FROM core_app_installations WHERE company_id IN (SELECT id FROM paridad_emp);
DELETE FROM system_settings    WHERE key IN (SELECT 'vitrina.c' || id || '.json' FROM paridad_emp);
DELETE FROM users              WHERE email LIKE '%@paridad.test';
DELETE FROM companies          WHERE id IN (SELECT id FROM paridad_emp);
DROP TABLE paridad_emp;
COMMIT;
