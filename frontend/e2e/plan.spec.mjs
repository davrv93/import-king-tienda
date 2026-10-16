// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-043 / 045 — Plan y alta de usuarios
//
// Cubre: CP-PLA-010 (el tope de usuarios del plan bloquea el alta y lo explica)
//        y CP-PLA-026/027 (un rol propio se acepta; uno no habilitado se
//        rechaza apuntando a «Accesos y roles»).
//
// El tope del plan y la validez del rol los aplica el SERVIDOR (422); la
// pantalla no los pre-calcula, así que aquí se comprueba que muestra el motivo
// tal cual y no lo maquilla.
//
// Ejecutar:  cd frontend && node e2e/plan.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, clickTexto, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const USUARIOS = [
  { id: 1, name: 'Dueño QA', email: 'admin@qa.local', dni: '11111111', role: 'admin', is_active: true, created_at: '2026-01-01' },
  { id: 2, name: 'Cajera QA', email: 'caja@qa.local', dni: '22222222', role: 'vendedor', is_active: true, created_at: '2026-02-01' },
  { id: 3, name: 'Químico QA', email: 'quimico@qa.local', dni: '33333333', role: 'farmaceutico', is_active: true, created_at: '2026-03-01' },
];

async function llenarAlta(page, correo, password = 'PjgFact2026*') {
  await page.type('input[placeholder="Ej. Ana García"]', 'QA Usuario');
  await page.type('input[placeholder^="paul"]', correo);
  await page.type('input[placeholder="Mínimo 6 caracteres"]', password);
}

async function leerToast(page, clase) {
  await page.waitForSelector(clase, { timeout: 6000 });
  return page.$eval(clase, (e) => e.innerText);
}

async function main() {
  // ── E2E-BOT-043 · tope de usuarios del plan ────────────────────────────
  casoInicio('E2E-BOT-043', 'el tope del plan bloquea el alta');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: {
      '/api/role-permissions': { roles_activos: ['admin', 'vendedor', 'farmaceutico', 'dr'], roles_custom: [] },
      '/api/company/users': ({ method }) => (method === 'POST'
        ? { __status: 422, __body: { error: 'Tu plan permite hasta 3 usuarios (3/3 en uso). Escríbenos para ampliarlo.' } }
        : USUARIOS),
    } });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'users_roles');
      check('la pantalla lista los 3 usuarios del plan', await contar(page, '.users-roles-table tbody tr') >= 3);

      await clickTexto(page, '+ Nuevo usuario');
      check('abre el alta de usuario', await verTexto(page, 'Nuevo usuario'));
      await llenarAlta(page, 'cuarto@qa.local');
      await clickTexto(page, 'Crear usuario');

      const aviso = await leerToast(page, '.toast.toast-error');
      check('bloquea y explica el tope del plan', /plan permite hasta 3 usuarios \(3\/3 en uso\)/.test(aviso), aviso.slice(0, 90));
      check('dice cómo ampliarlo', /Escríbenos para ampliarlo/.test(aviso));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-043 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-045 · rol propio aceptado / rol no habilitado rechazado ────
  casoInicio('E2E-BOT-045', 'rol propio sí, rol no habilitado no');
  {
    try {
    const permisos = {
      roles_activos: ['admin', 'vendedor', 'regente'],
      roles_custom: [{ slug: 'regente', label: 'Regente', base_role: 'farmaceutico' }],
    };
    // (a) rol propio → se acepta
    {
      const { browser, page } = await abrir({ rol: 'dueno', mocks: {
        '/api/role-permissions': permisos,
        '/api/company/users': ({ method }) => (method === 'POST' ? { ok: true } : USUARIOS),
      } });
      try {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
        await ir(page, 'users_roles');
        await clickTexto(page, '+ Nuevo usuario');
        await llenarAlta(page, 'regente@qa.local');
        const opciones = await page.$$eval('.modal-card select option', (os) => os.map((o) => o.value));
        check('el rol propio aparece en la lista', opciones.includes('regente'), opciones.join(','));
        await page.select('.modal-card select', 'regente');
        await clickTexto(page, 'Crear usuario');
        const ok = await leerToast(page, '.toast.toast-success');
        check('el alta con rol propio se acepta', /Usuario creado/.test(ok), ok.slice(0, 60));
      } finally { await cerrar(browser); }
    }
    // (b) rol no habilitado → el servidor lo rechaza apuntando a Accesos y roles
    {
      const rechazo = 'El rol elegido no existe en esta empresa. Revísalo en «Accesos y roles».';
      const { browser, page } = await abrir({ rol: 'dueno', mocks: {
        '/api/role-permissions': permisos,
        '/api/company/users': ({ method }) => (method === 'POST'
          ? { __status: 422, __body: { message: 'The given data was invalid.', errors: { role: [rechazo] } } }
          : USUARIOS),
      } });
      try {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
        await ir(page, 'users_roles');
        await clickTexto(page, '+ Nuevo usuario');
        await llenarAlta(page, 'invalido@qa.local');
        await clickTexto(page, 'Crear usuario');
        const aviso = await leerToast(page, '.toast.toast-error');
        check('el rol no habilitado se rechaza', /no existe en esta empresa/.test(aviso), aviso.slice(0, 90));
        check('apunta a Accesos y roles', /Accesos y roles/.test(aviso));
      } finally { await cerrar(browser); }
    }
    } catch (e) {
      check('el caso E2E-BOT-045 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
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
