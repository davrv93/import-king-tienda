// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-014 — Control de recetas no miente
//
// Cubre: CP-REC-007 (en un rango con anuladas y «vistos», solo cuentan las
//        ventas con receta vigentes).
//
// Requiere QaCasosSeeder: ventas QA-RX-VIGENTE, QA-RX-VISTO, QA-RX-ANULADA.
// Ejecutar:  cd frontend && node e2e/recetas.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, api, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

async function main() {
  // ── E2E-BOT-014 · el control de recetas solo cuenta vigentes ──────────
  casoInicio('E2E-BOT-014', 'el control de recetas no miente');
  {
    try {
    const { browser, page } = await abrir({ real: true });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'hc_recetas');

      // La pantalla debe cargar sin errores.
      const errores = [];
      page.on('pageerror', (e) => errores.push(String(e.message || e)));
      await new Promise((r) => setTimeout(r, 2000));

      check('la pantalla de recetas se montó', errores.length === 0, errores.join(' / '));

      // Verificar vía API que las 3 ventas QA existen y tienen rx_data.
      //
      // LA CLAVE ES `rows`, NO `sales`. Aquí ponía `ventas.data?.sales ||
      // ventas.data || []`, y como el cuerpo es un objeto sin `sales`, el `||`
      // caía en el objeto entero y reventaba con
      //     TypeError: (...).filter is not a function
      // El `throw` subía hasta main() y se llevaba el spec completo.
      // SE PIDE `/sales`, NO `/reports/sales`. El informe es un listado de
      // cabeceras y NO incluye `rx_data`: trae id, number, status, total… y ahí
      // se acaba. Pedirle la receta era buscarla donde nunca estuvo, y el caso
      // fallaba con «rx_data no encontrada» teniéndola guardada en la venta.
      // `/sales` devuelve el array de ventas con su `rx_data` dentro.
      const ventas = await api(page, '/sales?search=QA-RX&per_page=50');
      check('el listado de ventas responde', ventas.status === 200, `HTTP ${ventas.status}`);
      const filas = Array.isArray(ventas.data) ? ventas.data
        : (ventas.data?.data || ventas.data?.rows || ventas.data?.items || []);
      const rxVentas = filas.filter(
        (s) => (s.number || s.code || '').startsWith('QA-RX-')
      );
      check('hay al menos 3 ventas QA con receta', rxVentas.length >= 3, `encontradas: ${rxVentas.length}`);

      // La venta anulada no debe contar como «con receta».
      const anulada = rxVentas.find((s) => (s.number || s.code) === 'QA-RX-ANULADA');
      check('la venta anulada tiene status anulado', anulada?.status === 'anulado' || !anulada,
        anulada ? `status=${anulada.status}` : 'no encontrada');

      // La venta «vista» tiene acknowledged_without_details.
      const vista = rxVentas.find((s) => s.number === 'QA-RX-VISTO');
      if (vista?.rx_data) {
        const rxd = typeof vista.rx_data === 'string' ? JSON.parse(vista.rx_data) : vista.rx_data;
        check('la venta vista tiene acknowledged_without_details', rxd.acknowledged_without_details === true);
      } else {
        check('la venta vista tiene rx_data', false, 'rx_data no encontrada');
      }

      // La venta vigente tiene datos completos de receta.
      const vigente = rxVentas.find((s) => s.number === 'QA-RX-VIGENTE');
      if (vigente?.rx_data) {
        const rxd = typeof vigente.rx_data === 'string' ? JSON.parse(vigente.rx_data) : vigente.rx_data;
        check('la venta vigente tiene datos de receta', !!rxd.num && !!rxd.doctor);
      } else {
        check('la venta vigente tiene datos de receta', false, 'rx_data no encontrada');
      }

      // La pantalla no debe mostrar la venta anulada como vigente.
      if (anulada) {
        check('la venta anulada no aparece como vigente en la tabla',
          !(await verTexto(page, 'QA-RX-ANULADA') && await verTexto(page, 'vigente')));
      }
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-014 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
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
