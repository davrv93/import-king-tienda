# Import King — perfumería y tienda web

Instancia de pjgfarma convertida en perfumería para **Import King**, servida en
`https://jmd-learn.online/import-king/`.

| Carpeta | Qué es |
|---|---|
| `backend-go/` | Backend Go (rama `feat/backend-go`): lee el mismo Postgres, sirve las lecturas portadas y deja el resto a PHP. Ver `docs/BACKEND_GO.md`. |
| `laravel/` | Backend (Laravel 12). Rubro `perfumeria`, API pública de la tienda (`TiendaController`), número de orden por empresa (`Support/Botica/PedidoCodigo.php`). |
| `frontend/` | Sistema interno (React + Vite): POS, caja, pedidos web, perfumes, comprobantes SUNAT, reportes. |
| `tienda/` | Tienda web pública (Vite, JS sin framework). |
| `despliegue-ik/` | Despliegue al servidor e importador del catálogo de Tumisoft. |
| `local-ik/` | Entorno local con Docker (Postgres, backend, Garage). |
| `docs/PLAN_TRABAJO.md` | Plan, decisiones y estado. |

## Local

```bash
docker compose -p ik-tienda -f local-ik/compose.yaml --env-file local-ik/.env up -d
local-ik/garage-init.sh                       # la primera vez
cd tienda && npx vite                         # http://127.0.0.1:5620/import-king/
cd frontend && VITE_BUSINESS_MODE=perfumeria VITE_TENANT_SLUG=import-king \
  VITE_PROXY_API=http://127.0.0.1:18521 npx vite --port 5621
```

`local-ik/.env` lleva `APP_KEY`, `POSTGRES_PASSWORD`, `GARAGE_RPC_SECRET` y las claves S3; no se versiona.

## Producción

`despliegue-ik/desplegar.sh` (construye en la Mac, sube por rsync, recrea solo lo que cambió).
Los secretos viven en `~/import-king/.env` del servidor (600) y nunca en este repo.

Secretos y certificados: este repo no lleva ningún `.env` real, `.pfx` ni llave privada de cliente.
Los dos `.pem` de `laravel/storage/app` son certificados de prueba de SUNAT beta.
