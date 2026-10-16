// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-011 / 012 — Stock y vencimientos (Guardián de Vencimientos)
//
// Cubre: CP-STK-001/004 (un lote a 5 días sale con severidad alta y su acción)
//        y CP-STK-011 (sin lotes en riesgo lo dice y los KPI van en cero).
//
// La pantalla es la microapp `expiry-guardian` (ruta `expiry_guardian`), no la
// tabla de Inventario: ahí es donde vive el veredicto FEFO y la acción sugerida.
//
// Ejecutar:  cd frontend && node e2e/stock.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const APP_ACTIVA = { apps: [{ slug: 'expiry-guardian', state: 'active' }] };

async function main() {
  // ── E2E-BOT-011 · lote a 5 días con severidad y acción ─────────────────
  casoInicio('E2E-BOT-011', 'lote por vencer con acción sugerida');
  {
    try {
    const overview = {
      period: '90d',
      kpis: { lotes_riesgo: 1, criticos: 1, valor_en_riesgo: 150, perdida_estimada: 45, recuperable: 30 },
      impact: { total: 45, detail: '1 lote en riesgo' },
      actions: [],
      verdict: 'Hay 1 lote en riesgo.',
      ai: false,
      lots: [{
        name: 'Ibuprofeno QA-LOTE-7D', lot: 'L-77', expiry: '2026-09-21', days_to_expiry: 5,
        qty: 50, severity: 'alta', units_at_risk: 30, estimated_loss: 45,
        suggest_discount: 25, suggest_price: 3.75, action: 'Rematar hoy o devolver al proveedor.',
      }],
    };
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/apps/expiry-guardian/overview': overview,
        '/api/apphub/installed': APP_ACTIVA,
      },
    });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'expiry_guardian');
      check('el lote aparece en la tabla', await verTexto(page, 'Ibuprofeno QA-LOTE-7D'));
      check('sale con severidad ALTA', await verTexto(page, 'ALTA'));
      check('muestra los días que le quedan', await verTexto(page, '5d'));
      check('trae la acción sugerida', await verTexto(page, 'Rematar hoy o devolver al proveedor.'));
      check('la fila ofrece la sugerencia de remate', await verTexto(page, 'S/ 3.75') || await verTexto(page, '25'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-011 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-012 · sin pérdidas el mensaje es honesto ───────────────────
  casoInicio('E2E-BOT-012', 'sin lotes en riesgo no hay drama');
  {
    try {
    const overview = {
      period: '90d',
      kpis: { lotes_riesgo: 0, criticos: 0, valor_en_riesgo: 0, perdida_estimada: 0, recuperable: 0 },
      impact: { total: 0, detail: 'Sin pérdidas' },
      actions: [],
      verdict: 'Sin pérdidas relevantes por vencimiento en el horizonte: tu rotación FEFO está funcionando.',
      ai: false,
      lots: [],
    };
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/apps/expiry-guardian/overview': overview,
        '/api/apphub/installed': APP_ACTIVA,
      },
    });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
      await ir(page, 'expiry_guardian');
      check('dice que la rotación FEFO funciona', await verTexto(page, 'tu rotación FEFO está funcionando'));
      check('los KPIs de pérdida van en cero', await verTexto(page, 'S/ 0.00'));
      check('todavía se ven las métricas', await verTexto(page, 'LOTES EN RIESGO'));
      check('no lista lotes de relleno', await contar(page, 'table tbody tr') === 0);
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-012 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  resumen();
}

// `cerrarTodo()` cierra las sesiones que QA_REUSO mantiene vivas entre casos.
// Sin esta línea el proceso de node NO termina cuando el reúso está encendido:
// el navegador conserva su conexión abierta y el spec se queda colgado para
// siempre. Va en `.finally()` para que también cierre si la corrida aborta.
main()
  .catch((e) => { console.error('E2E abortado:', e); process.exitCode = 1; })
  .finally(cerrarTodo);
