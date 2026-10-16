// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-016 / 017 — DIGEMID
//
// Cubre: CP-DIG-002 (el listado de alertas es liviano y el PDF sale por su
//        propio endpoint) y CP-DIG-024 (el botón «Probar» del aviso de retiros
//        responde siempre, y sin afectados lo dice en vez de inventar).
//
// NOTA de ruta (E2E-BOT-017): el «Probar» del aviso de retiros vive en la
// pantalla de Avisos por WhatsApp (clave de catálogo `retiro_digemid`), no en
// la vista Retiros del mercado (`digemid_retiros`), que no tiene botón. El
// manifest se corrigió para apuntar a `avisos_whatsapp`.
//
// Ejecutar:  cd frontend && node e2e/digemid.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, clickTexto, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const MICROAPP_WHATSAPP = { apps: [{ slug: 'whatsapp', state: 'active' }] };

async function main() {
  // ── E2E-BOT-016 · listado liviano y PDF por su endpoint ────────────────
  casoInicio('E2E-BOT-016', 'el listado llega liviano y el PDF aparte');
  {
    try {
    const ALERTA = {
      id: 1, code: 'AL-DIG-1', title: 'Retiro QA-DIG-lote 9', lot: 'L-9',
      local_affected: 0, severity: 'media', status: 'activa', pdf_url: 'https://digemid.gob.pe/alerta-1.pdf',
    };
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/digemid-alerts/1/pdf': { ok: true },
        '/api/digemid-alerts': [ALERTA],
      },
    });
    const reqs = [];
    page.on('request', (r) => { if (r.url().includes('/api/')) reqs.push(r.url()); });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'digemid');
      check('la pantalla lista la alerta', await verTexto(page, 'Retiro QA-DIG-lote 9'));
      check('el listado no trae el PDF incrustado', !reqs.some((u) => u.includes('/pdf')));

      check('la fila ofrece el botón Ver PDF', await contar(page, 'button[aria-label="Ver PDF"]') > 0);
      await page.click('button[aria-label="Ver PDF"]');
      await new Promise((r) => setTimeout(r, 800));
      check('el PDF se pidió a su propio endpoint', reqs.some((u) => /\/api\/digemid-alerts\/1\/pdf$/.test(u)));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-016 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-017 · «Probar» responde siempre y no miente sin datos ──────
  casoInicio('E2E-BOT-017', 'probar retiros responde dos veces');
  {
    try {
    const SIN_AFECTADOS = 'Prueba de aviso — Retiros DIGEMID. Hoy no hay ningún retiro sanitario que toque tu inventario: '
      + 'ningún lote retirado coincide con lo que tienes en stock.';
    let n = 0;
    const probar = () => {
      n += 1;
      return n === 1
        ? { ok: true, destino: '+51 999 888 777', texto: '[PRUEBA] 🚨 Retiro sanitario DIGEMID — tienes 12 unidades de Paracetamol en stock.', message: '' }
        : { ok: true, destino: '+51 999 888 777', texto: SIN_AFECTADOS, message: '' };
    };
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/installed': MICROAPP_WHATSAPP,
        '/api/avisos/probar': probar,
        '/api/avisos': {
          canal: { configurado: true, habilitado: true, sesion: 'open' },
          avisos: [{ clave: 'retiro_digemid', titulo: 'Retiro sanitario DIGEMID', descripcion: 'Avisa si DIGEMID retira un lote que tienes en stock.', publico: 'dueno', frecuencia: 'evento', activo: true }],
          nota_cliente: '',
        },
      },
    });
    const reqs = [];
    page.on('request', (r) => { if (r.url().includes('/api/avisos/probar')) reqs.push(r.url()); });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'avisos_whatsapp');
      check('la pantalla de avisos abre con el canal conectado', await verTexto(page, 'CONECTADO'));

      await clickTexto(page, 'Catálogo de avisos');
      await page.waitForSelector('.wav-row', { timeout: 6000 });
      check('el aviso de retiros está en el catálogo', await verTexto(page, 'Retiro sanitario DIGEMID'));
      check('existe el botón Probar', await contar(page, 'button.wav-btn') > 0);
      const pulsar = () => page.evaluate(() => {
        const fila = Array.from(document.querySelectorAll('.wav-row'))
          .find((r) => r.innerText.includes('Retiro sanitario DIGEMID'));
        const b = fila && fila.querySelector('button.wav-btn');
        if (!b) return { ok: false };
        b.scrollIntoView({ block: 'center' });
        b.click();
        return { ok: true, disabled: b.disabled, texto: b.innerText.trim() };
      });

      const pulsado1 = await pulsar();
      check('el botón Probar es accionable', pulsado1.ok && !pulsado1.disabled, JSON.stringify(pulsado1));
      await page.waitForSelector('.wav-msg', { timeout: 6000 });
      const primerTexto = await page.$eval('.wav-msg', (e) => e.innerText);
      check('la primera respuesta trae el prefijo [PRUEBA]', primerTexto.includes('[PRUEBA]'), primerTexto.slice(0, 80));

      await clickTexto(page, 'Entendido');
      await new Promise((r) => setTimeout(r, 300));

      const pulsado2 = await pulsar();
      check('el botón Probar sigue accionable', pulsado2.ok && !pulsado2.disabled, JSON.stringify(pulsado2));
      await page.waitForFunction(
        (prev) => { const el = document.querySelector('.wav-msg'); return el && el.innerText !== prev; },
        { timeout: 6000 }, primerTexto,
      );
      const segundoTexto = await page.$eval('.wav-msg', (e) => e.innerText);
      check('sin afectados lo dice en vez de inventar', segundoTexto.includes('ningún lote retirado coincide con lo que tienes en stock'), segundoTexto.slice(0, 80));

      check('el botón respondió las dos veces', reqs.length === 2, `${reqs.length} petición(es)`);
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-017 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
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
