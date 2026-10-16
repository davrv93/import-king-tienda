// ── GOLDEN TEST del contrato de accesos (Fase 0) ────────────────────────────
// catalogo.json (laravel/app/Support/Permisos/) es la única fuente de verdad
// que leen PHP y frontend. Este test suelda sus defaults al comportamiento
// ACTUAL de permissions.js: si alguien toca una lista sin tocar la otra, el
// build lo grita — nada de drift silencioso entre los dos jueces.
import { describe, it, expect } from 'vitest';
import { ROLE_PERMISSIONS, ROLE_ACTIONS, ROLES_ACTIVOS_DEFAULT } from '../core/permissions.js';
import catalogo from '../config/catalogo.contrato.json';
// La FUENTE vive en laravel/ (la lee PHP); el build del frontend NO puede
// importar fuera de su carpeta (el Dockerfile solo copia frontend/ — un
// import cross-root TUMBÓ el CD el 2026-09-02). Por eso el frontend usa esta
// copia y este test la suelda a la fuente: si tocas una sin la otra, falla.
import fuente from '../../../laravel/app/Support/Permisos/catalogo.json';

describe('contrato de accesos · defaults calcan el comportamiento actual', () => {
  it('la copia del frontend es idéntica a la fuente de laravel', () => {
    expect(catalogo).toEqual(fuente);
  });

  it('vistas por rol idénticas a ROLE_PERMISSIONS', () => {
    expect(catalogo.defaults.vistas).toEqual(ROLE_PERMISSIONS);
  });

  it('acciones por rol idénticas a ROLE_ACTIONS', () => {
    expect(catalogo.defaults.acciones).toEqual(ROLE_ACTIONS);
  });

  it('roles activos idénticos', () => {
    expect(catalogo.defaults.roles_activos).toEqual(ROLES_ACTIVOS_DEFAULT);
  });

  it('el alcance del cajero calca el hardcode del backend (solo sus ventas)', () => {
    expect(catalogo.defaults.alcances.vendedor.sales).toBe('own');
  });

  it('toda acción vigente en defaults existe en el catálogo de módulos', () => {
    // Las apps del hub también aportan acciones a los defaults (p. ej. las
    // hc:* del rol dr llegan con la app historia-clinica).
    const ids = new Set();
    for (const m of Object.values(catalogo.modulos)) for (const a of m.acciones) ids.add(a.id);
    for (const app of Object.values(catalogo.apps)) for (const a of app.acciones) ids.add(a.id);
    for (const [rol, lista] of Object.entries(catalogo.defaults.acciones)) {
      for (const id of lista) {
        if (id === '*') continue;
        expect(ids.has(id), `acción '${id}' del rol '${rol}' no está declarada en modulos`).toBe(true);
      }
    }
  });

  it('cada acción declara id único, ícono, etiqueta, superficies y estado', () => {
    const vistos = new Set();
    const bolsa = [
      ...Object.values(catalogo.modulos).flatMap((m) => m.acciones),
      ...Object.values(catalogo.apps).flatMap((a) => a.acciones),
      ...Object.values(catalogo.verticales).flatMap((v) => Object.values(v.modulos).flatMap((m) => m.acciones)),
    ];
    for (const a of bolsa) {
      expect(a.id).toMatch(/^[a-z-]+:[a-z_-]+$/);
      expect(vistos.has(a.id), `id duplicado: ${a.id}`).toBe(false);
      vistos.add(a.id);
      expect(a.icono?.length > 0).toBe(true);
      expect(a.etiqueta?.length > 1).toBe(true);
      expect(Array.isArray(a.superficies) && a.superficies.length > 0).toBe(true);
      for (const s of a.superficies) expect(catalogo.superficies).toContain(s);
      expect(['vigente', 'planeada']).toContain(a.estado);
    }
  });

  it('las acciones del titular no son delegables', () => {
    expect(catalogo.no_delegables).toContain('wa:config');
    const waConfig = catalogo.apps['venta-whatsapp'].acciones.find((a) => a.id === 'wa:config');
    expect(waConfig.delegable).toBe(false);
  });
});
