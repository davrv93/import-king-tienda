// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-044 — Tope de comprobantes del plan (SUNAT)
//
// Cubre: CP-PLA-014 (con el cupo del mes agotado el envío a SUNAT queda
//        bloqueado y el comprobante sigue emitido localmente).
//
// El bloqueo lo aplica el servidor (`limite_plan_alcanzado`); la pantalla lo
// declara con el contador del plan en rojo y el comprobante en «Pendiente de
// envío».
//
// Ejecutar:  cd frontend && node e2e/billing.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const DOC = {
  id: 1, source: 'sale', document_number: 'B001-0001', document_type: 'boleta',
  status: 'pendiente', sunat_pendiente: true, total: 120, fecha: '2026-09-16',
  customer_name: 'Cliente QA', ruc: '-',
};

async function main() {
  casoInicio('E2E-BOT-044', 'el tope del plan bloquea el envío');
  {
    try {
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/billing/documents': {
          ok: true,
          documents: [DOC],
          kpis: { total: 1, aceptado: 0, pendiente: 1, error_envio: 0 },
          pagination: { page: 1, per_page: 20, total: 1, last_page: 1, from: 1, to: 1 },
          sunat_send_counter: { count: 300, limit: 300, remaining: 0, period: '2026-09' },
          company: { id: 147, ruc: '20111111111', name: 'Botica QA' },
        },
        '/api/sunat/documents/send-bulk': { ok: true, total: 1, sent: 0, blocked: 1, results: [] },
      },
    });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'billing');
      await page.waitForFunction(() => document.body.innerText.includes('SUNAT') || document.body.innerText.includes('Enviados'), { timeout: 8000 });
      check('declara el cupo del plan', await verTexto(page, 'Enviados a SUNAT (plan)'));
      check('el cupo está agotado (300/300)', await verTexto(page, '300/300'));
      check('el contador del cupo se pinta en rojo', await contar(page, '.bv-kpi.error') > 0);
      check('el comprobante sigue emitido localmente', await verTexto(page, 'B001-0001') && await verTexto(page, 'Pendiente'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-044 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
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
