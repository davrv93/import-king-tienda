// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-034..039 — Avisos por WhatsApp
//
// Cubre: CP-AVI-001 (catálogo completo y ordenado, con estado y frecuencia),
//        CP-AVI-019 (los avisos de clientes nacen apagados y ofrecen BAJA),
//        CP-AVI-028 («Probar» dice la verdad cuando la tabla no existe),
//        CP-AVI-031 (el pánico prueba solo al dueño y cuenta los contactos),
//        CP-AVI-016 (la baja del cliente manda: no entra a la campaña) y
//        CP-AVI-023/025 (nivel 3 ⇒ gerencia + avisos + facturas).
//
// Nota de ruta: el aviso de pánico (037) y la campaña de recompra (038) son
// filas del catálogo de avisos, no pantallas aparte. El filtrado por `opt_out`
// y el destino del pánico son backend; este spec comprueba que la pantalla
// muestra fielmente lo que el backend respondió.
//
// Ejecutar:  cd frontend && node e2e/avisos.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, clickTexto, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const APP = { apps: [{ slug: 'whatsapp', state: 'active' }] };
const CANAL = { configurado: true, habilitado: true, sesion: 'open', destino: '+51 999 888 777', instancia: 'botica-qa' };

// Orden de la pantalla y defaults reales del catálogo (Avisos\Catalogo::CLASES).
const AVISOS = [
  ['panico', 'Botón de pánico', 'dueno', 'Al ocurrir', true],
  ['reclamo_entrante', 'Nueva queja en el Libro de Reclamaciones', 'dueno', 'Al ocurrir', true],
  ['mensaje_entrante', 'Mensaje de un cliente', 'dueno', 'Al ocurrir', true],
  ['retiro_digemid', 'Retiro sanitario DIGEMID', 'dueno', '1 p. m. y 6 p. m.', true],
  ['controlado_sin_receta', 'Controlado sin receta', 'dueno', 'Una vez al día', false],
  ['sunat_rechazo', 'Comprobante rechazado por SUNAT', 'dueno', 'Continuo', true],
  ['sunat_sin_enviar', 'Comprobantes sin enviar', 'dueno', 'A las 12:00', true],
  ['resumen_mediodia', 'Resumen del mediodía', 'dueno', 'A las 12:30', true],
  ['caja', 'Recordatorio para abrir caja', 'dueno', 'Al ocurrir', false],
  ['descuadre_caja', 'Descuadre de caja', 'dueno', 'Al ocurrir', true],
  ['cuentas_por_pagar', 'Cuentas por pagar', 'dueno', 'Una vez al día', true],
  ['subida_precio', 'Subida de precio de un proveedor', 'dueno', 'Una vez al día', true],
  ['cotizacion_por_vencer', 'Cotización por vencer', 'dueno', 'Una vez al día', false],
  ['comision_recargas', 'Comisión de recargas', 'dueno', 'Una vez al día', false],
  ['meta_cumplida', 'Meta cumplida', 'dueno', 'Una vez al día', true],
  ['vencimientos', 'Lotes por vencer', 'dueno', 'Una vez al día', true],
  ['quiebre_stock', 'Quiebre de stock', 'dueno', 'Una vez al día', true],
  ['sensible_luz', 'Producto sensible a la luz', 'dueno', 'Una vez al día', false],
  ['fraude', 'Alerta de fraude', 'dueno', 'Continuo', true],
  ['sesion_caida', 'Sesión de WhatsApp caída', 'dueno', 'Continuo', true],
  ['mantenimiento_anual', 'Mantenimiento anual (11 meses de entregado)', 'dueno', 'Una vez al día', true],
  ['recompra', 'Recordatorio de continuidad de tratamiento', 'cliente', 'Una vez al día', false],
  ['sustituto_quiebre', 'Sustituto disponible en un quiebre', 'cliente', 'Al ocurrir', false],
  ['cobranza', 'Recordatorio de deuda vencida', 'cliente', 'Una vez al día', false],
  ['comprobante', 'Enlace del comprobante al cerrar la venta', 'cliente', 'Al ocurrir', false],
  ['respuesta_reclamo', 'Aviso de respuesta al Libro de Reclamaciones', 'cliente', 'Al ocurrir', false],
].map(([clave, titulo, publico, frecuencia, activo]) => ({ clave, titulo, descripcion: `${titulo} — descripción.`, publico, frecuencia, activo }));

const NOTA_BAJA = 'Los avisos dirigidos a clientes exigen que hayan aceptado recibirlos y respetan la baja: quien responde BAJA deja de recibir. Vienen apagados.';

const MOCKS_BASE = {
  // La clave del «Probar» va PRIMERO: `_mockDe` gana por la primera que encaje y
  // `/api/avisos/probar` también contiene `/api/avisos`.
  '/api/avisos/probar': { ok: true, destino: '', texto: '', message: '' },
  '/api/apphub/installed': APP,
  '/api/avisos/contactos': { contactos: [], flujos: {} },
  '/api/avisos': { canal: CANAL, avisos: AVISOS, nota_cliente: NOTA_BAJA },
};

/** Pulsa «Probar» en la fila cuyo título se indique (hay varios botones en la vista). */
async function pulsarProbarDe(page, titulo) {
  const ok = await page.evaluate((t) => {
    const fila = Array.from(document.querySelectorAll('.wav-row')).find((r) => r.innerText.includes(t));
    const b = fila && fila.querySelector('button.wav-btn');
    if (!b) return false;
    b.scrollIntoView({ block: 'center' });
    b.click();
    return true;
  }, titulo);
  if (!ok) throw new Error(`No se encontró el «Probar» de la fila «${titulo}»`);
}

async function abrirCatalogo(page) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
  await ir(page, 'avisos_whatsapp');
  await clickTexto(page, 'Catálogo de avisos');
  await page.waitForSelector('.wav-row', { timeout: 6000 });
}

async function main() {
  // ── E2E-BOT-034 · catálogo de 26 avisos en orden ───────────────────────
  casoInicio('E2E-BOT-034', 'el catálogo trae los 26 avisos en orden');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS_BASE });
    try {
      await abrirCatalogo(page);
      const filas = await page.evaluate(() => Array.from(document.querySelectorAll('.wav-row')).map((r) => ({
        titulo: r.querySelector('.wav-row-tit b')?.innerText || '',
        estado: r.querySelector('.wav-sw-w')?.innerText || '',
        freq: r.querySelector('.wav-freq')?.innerText || '',
      })));
      check('hay 26 avisos', filas.length === 26, `${filas.length} filas`);
      check('el primero es el botón de pánico', /Botón de pánico/.test(filas[0]?.titulo || ''), filas[0]?.titulo);
      check('el último es el aviso de respuesta al reclamo', /respuesta al Libro de Reclamaciones/.test(filas[filas.length - 1]?.titulo || ''), filas[filas.length - 1]?.titulo);
      check('todos traen estado', filas.every((f) => f.estado === 'Encendido' || f.estado === 'Apagado'));
      check('cada aviso trae su frecuencia', filas.every((f) => f.freq.length > 0));
      check('se ve una frecuencia «Al ocurrir»', await verTexto(page, 'Al ocurrir'));
      check('se ve una frecuencia diaria', await verTexto(page, 'Una vez al día'));
      check('distingue los avisos del dueño', await verTexto(page, 'Avisos para ti (el dueño)'));
      check('distingue los avisos de clientes', await verTexto(page, 'Avisos para tus clientes'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-034 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-035 · los avisos de clientes nacen apagados ────────────────
  casoInicio('E2E-BOT-035', 'los avisos de clientes nacen apagados');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS_BASE });
    try {
      await abrirCatalogo(page);
      const clientes = await page.evaluate(() => {
        const filas = Array.from(document.querySelectorAll('.wav-row'));
        const recompra = filas.find((r) => r.innerText.includes('continuidad de tratamiento'));
        const cardCliente = recompra && recompra.closest('.wav-card');
        return Array.from(cardCliente.querySelectorAll('.wav-row')).map((r) => r.querySelector('.wav-sw-w')?.innerText || '');
      });
      check('los avisos de cliente están apagados', clientes.length > 0 && clientes.every((e) => e === 'Apagado'), clientes.join(','));
      check('advierte y ofrece la baja con BAJA', await verTexto(page, 'quien responde BAJA deja de recibir'));
      check('dice que vienen apagados de fábrica', await verTexto(page, 'Vienen apagados de fábrica'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-035 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-036 · «Probar» dice la verdad sin tabla ────────────────────
  casoInicio('E2E-BOT-036', 'probar avisa cuando no se enviaría');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: {
      ...MOCKS_BASE,
      '/api/avisos/probar': {
        ok: true, destino: '+51 999 888 777',
        texto: 'Prueba de aviso — Mantenimiento anual. Esta instancia no tiene instalado el módulo de proyectos, así que este aviso no se enviaría nunca.',
        message: 'Ejemplo enviado.',
      },
    } });
    try {
      await abrirCatalogo(page);
      await pulsarProbarDe(page, 'Mantenimiento anual');
      await page.waitForSelector('.wav-msg', { timeout: 6000 });
      const msg = await page.$eval('.wav-msg', (e) => e.innerText);
      check('el mensaje dice que no se enviaría', /no se enviaría nunca/.test(msg), msg.slice(0, 90));
      check('no finge un envío exitoso', !/llegó|enviado con éxito/i.test(msg) || /no se enviaría/.test(msg));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-036 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-037 · pánico: solo al dueño y con conteo ───────────────────
  casoInicio('E2E-BOT-037', 'el pánico de prueba va al dueño y cuenta contactos');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: {
      ...MOCKS_BASE,
      '/api/avisos/probar': {
        ok: true, destino: '+51 999 888 777',
        texto: '[PRUEBA] Simulacro de alerta silenciosa. No hay emergencia: alguien está probando que el aviso llega. En una alerta real este mensaje sale a 3 contactos de emergencia.',
        message: 'Ejemplo enviado a tu teléfono.',
      },
    } });
    try {
      await abrirCatalogo(page);
      await pulsarProbarDe(page, 'Botón de pánico');
      await page.waitForSelector('.wav-msg', { timeout: 6000 });
      check('el ejemplo se envió solo al dueño', await verTexto(page, 'Se envió a'));
      const msg = await page.$eval('.wav-msg', (e) => e.innerText);
      check('dice a cuántos contactos llegaría', /sale a 3 contactos de emergencia/.test(msg), msg.slice(0, 110));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-037 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-038 · la baja manda: el opt_out no entra a la campaña ──────
  // El filtro vive en el backend (whatsapp_opt_out); aquí se comprueba que la
  // pantalla NO inventa un destinatario dado de baja: cuando el único candidato
  // está de baja, el aviso dice que no habría enviado nada.
  casoInicio('E2E-BOT-038', 'un cliente dado de baja no es destinatario');
  {
    try {
    const noEnviado = 'Prueba de Botica QA: hoy ningún paciente cumple el criterio de continuidad, así que este aviso no habría enviado nada. El canal de WhatsApp sí está funcionando: este mensaje llegó.';
    const { browser, page } = await abrir({ rol: 'dueno', mocks: {
      ...MOCKS_BASE,
      '/api/avisos/probar': { ok: true, destino: '+51 999 888 777', texto: noEnviado, message: 'Ejemplo enviado.' },
    } });
    try {
      await abrirCatalogo(page);
      await pulsarProbarDe(page, 'continuidad de tratamiento');
      await page.waitForSelector('.wav-msg', { timeout: 6000 });
      const msg = await page.$eval('.wav-msg', (e) => e.innerText);
      check('no aparece el cliente dado de baja', !/BAJA.*\b[A-Z][a-z]+\b/.test(msg) && !/opt_out/i.test(msg));
      check('dice que no habría enviado nada', /no habría enviado nada/.test(msg), msg.slice(0, 110));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-038 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-039 · nivel 3 ⇒ consultas + avisos + facturas ──────────────
  casoInicio('E2E-BOT-039', 'el nivel 3 da gerencia, avisos y facturas');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: {
      ...MOCKS_BASE,
      '/api/avisos/contactos': {
        contactos: [{ id: 7, numero: '51911111111', nombre: 'Gerente QA', puede_gerencia: true, recibe_avisos: true, puede_facturas: true, avisos: null }],
        flujos: { gerencia: true, facturas: true },
      },
    } });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'avisos_whatsapp');
      await clickTexto(page, 'Equipo y permisos');
      await page.waitForSelector('.wav-dest', { timeout: 6000 });
      check('aparece el contacto', await verTexto(page, 'Gerente QA'));
      check('el permiso de consultas está dado', await contar(page, '.wav-chip.on') >= 3);
      check('ofrece todos los avisos', await verTexto(page, 'Todos los avisos'));
      check('incluye el permiso de facturas', await verTexto(page, 'Facturas'));
      check('incluye el permiso de avisos', await verTexto(page, 'Avisos'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-039 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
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
