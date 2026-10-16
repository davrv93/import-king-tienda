// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-040..042 — Flujos conversacionales (pestaña «Flujos» de avisos)
//
// Cubre: la pestaña lista vacía + maqueta + tipos de paso (040), el builder
// abre y la validación local frena el guardado incompleto (041), y el
// «Probar» dry-run muestra los pasos sin enviar nada (042).
//
// Ejecutar:  cd frontend && node e2e/flujos.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, clickTexto, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const MOCKS = {
  // Las claves específicas van PRIMERO: el mock gana por la primera que encaje.
  '/api/avisos/flujos/probar': { data: [
    { clave: 'hola', tipo: 'mensaje', resumen: '🏪 ¡Hola! ¿En qué te ayudo?' },
    { clave: 'pregunta', tipo: 'botones', resumen: 'Elige: [Ver stock | Horario]' },
  ] },
  '/api/avisos/flujos': [],
  '/api/apphub/installed': { apps: [
    { slug: 'whatsapp', state: 'active' },
    { slug: 'avisos-whatsapp-v2', state: 'active' },
  ] },
  '/api/avisos/v2/estado': { resumen: {}, reglas: {} },
  '/api/avisos': { canal: { configurado: true, habilitado: true, instancia: 'botica-qa', destino: '51999888777' }, avisos: [] },
};

async function abrirFlujos(page) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
  await ir(page, 'avisos_whatsapp');
  await page.waitForSelector('[role=tab]', { timeout: 12000 });
  await clickTexto(page, 'Flujos');
  await page.waitForSelector('.wfl-grid', { timeout: 8000 });
}

const FLUJO_ACTIVO = {
  id: 'f1', nombre: 'Encuesta', descripcion: '', entrada: 'hola', estado: 'activo',
  steps: JSON.stringify({
    inicio: 'hola',
    pasos: [
      { clave: 'hola', tipo: 'mensaje', texto: '¡Hola!' },
      { clave: 'pregunta', tipo: 'botones', texto: 'Elige:', respaldo: 'Responde stock u horario',
        botones: [
          { id: 'stock', etiqueta: 'Ver stock', ir_a: 'fin' },
          { id: 'horario', etiqueta: 'Horario', ir_a: 'fin' },
        ] },
      { clave: 'fin', tipo: 'mensaje', texto: 'Gracias.' },
    ],
  }),
};

const MOCKS_CON_FLUJO = {
  '/api/avisos/flujos/f1/runs': [
    { id: 'r1', remitente: '51999111', estado: 'completado', stepActual: 'fin', contexto: { opcion_pregunta: 'stock' }, createdAt: '2026-09-27', updatedAt: '2026-09-27' },
    { id: 'r2', remitente: '51999222', estado: 'completado', stepActual: 'fin', contexto: { opcion_pregunta: 'horario' }, createdAt: '2026-09-27', updatedAt: '2026-09-27' },
    { id: 'r3', remitente: '51999333', estado: 'en_curso', stepActual: 'pregunta', contexto: {}, createdAt: '2026-09-27', updatedAt: '2026-09-27' },
  ],
  '/api/avisos/flujos/f1': FLUJO_ACTIVO,
  '/api/avisos/flujos': [FLUJO_ACTIVO],
  '/api/apphub/installed': { apps: [
    { slug: 'whatsapp', state: 'active' },
    { slug: 'avisos-whatsapp-v2', state: 'active' },
  ] },
  '/api/avisos/v2/estado': { resumen: {}, reglas: {} },
  '/api/avisos': { canal: { configurado: true, habilitado: true, instancia: 'botica-qa', destino: '51999888777' }, avisos: [] },
};

async function main() {
  // ── E2E-BOT-040 · la pestaña lista vacía honesta y maqueta ─────────────
  casoInicio('E2E-BOT-040', 'la pestaña Flujos explica y previsualiza sin fingir');
  {
    try {
      const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS });
      try {
        await abrirFlujos(page);
        check('dice que aún no hay flujos', await verTexto(page, 'Aún no hay flujos'));
        check('muestra tipos de paso', await verTexto(page, 'Botones (máx. 3 por paso)'));
        check('maqueta con botones', await verTexto(page, '¿Qué quieres consultar?'));
        check('respaldo visible', await verTexto(page, 'Respaldo en texto'));
        check('ofrece crear', await verTexto(page, 'Nuevo flujo'));
      } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-040 llegó hasta el final', false, String(e?.message || e).slice(0, 200));
    }
  }

  // ── E2E-BOT-041 · el builder frena el guardado incompleto ──────────────
  casoInicio('E2E-BOT-041', 'el builder abre y valida antes de guardar');
  {
    try {
      const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS });
      try {
        await abrirFlujos(page);
        await clickTexto(page, 'Nuevo flujo');
        await page.waitForSelector('.wfl-lienzo', { timeout: 10000 });
        check('lienzo presente', true);
        check('paso inicial en el lienzo', await verTexto(page, 'bienvenida'));
        // Guardar sin nombre: avisa y no llama al backend.
        await clickTexto(page, 'Guardar');
        check('pide el nombre', await verTexto(page, 'Ponle un nombre al flujo'));
      } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-041 llegó hasta el final', false, String(e?.message || e).slice(0, 200));
    }
  }

  // ── E2E-BOT-042 · probar dry-run no envía nada ─────────────────────────
  casoInicio('E2E-BOT-042', 'probar muestra los pasos sin enviar');
  {
    try {
      const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS });
      try {
        await abrirFlujos(page);
        await clickTexto(page, 'Nuevo flujo');
        await page.waitForSelector('.wfl-lienzo', { timeout: 10000 });
        await clickTexto(page, 'Probar');
        await page.waitForSelector('.wfl-vista', { timeout: 8000 });
        check('vista previa con pasos', await verTexto(page, 'Ver stock | Horario'));
        check('aclara que no envía', await verTexto(page, 'sin enviar nada'));
      } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-042 llegó hasta el final', false, String(e?.message || e).slice(0, 200));
    }
  }

  // ── E2E-BOT-043 · enviar encuesta y ver resultados ────────────────────
  casoInicio('E2E-BOT-043', 'enviar encuesta y ver resultados agregados');
  {
    try {
      const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS_CON_FLUJO });
      try {
        await abrirFlujos(page);
        check('el flujo activo ofrece Enviar', await verTexto(page, 'Enviar'));
        await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('.wfl-acciones button'))
            .find(x => x.innerText.trim() === 'Reporte');
          if (!b) throw new Error('sin botón Reporte en la fila');
          b.click();
        });
        await new Promise(r => setTimeout(r, 1500));
        check('agrega respuestas por opción', await verTexto(page, 'Resultados'));
        check('lista remitentes reales del reporte', await verTexto(page, '51999111'));
        await clickTexto(page, 'Volver');
        await clickTexto(page, 'Enviar');
        check('modal pide los números', await verTexto(page, 'uno por línea'));
      } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-043 llegó hasta el final', false, String(e?.message || e).slice(0, 200));
    }
  }

  resumen();
}

// `cerrarTodo()` cierra las sesiones que QA_REUSO mantiene vivas entre casos.
// Sin esta línea el proceso NO termina: el navegador conserva su conexión
// abierta y el spec se queda colgado para siempre.
main()
  .catch((e) => { console.error('E2E abortado:', e); process.exitCode = 1; })
  .finally(cerrarTodo);
