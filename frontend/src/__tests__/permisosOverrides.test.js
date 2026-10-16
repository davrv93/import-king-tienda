// ── Fase 1 · overrides de acciones y alcances por empresa ───────────────────
// Sin overrides todo se comporta como siempre (fail-safe); con el payload de
// GET /role-permissions, can() y scopeOf() obedecen lo que la empresa guardó.
import { describe, it, expect, afterEach } from 'vitest';
import { usePermission, setCustomPermissions, ROLE_ACTIONS } from '../core/permissions.js';

// usePermission no usa hooks de React: se puede invocar directo.
const como = (role, custom = null) => usePermission({ role }, custom);

afterEach(() => setCustomPermissions(null));

describe('accesos por rol · fase 1', () => {
  it('sin overrides, can() calca ROLE_ACTIONS (fail-safe)', () => {
    expect(como('vendedor').can('pos:sell')).toBe(true);
    expect(como('vendedor').can('sales:export')).toBe(false);
    expect(como('contador').can('costs:read')).toBe(true);
    expect(como('admin').can('lo-que-sea:x')).toBe(true); // comodín
  });

  it('sin overrides, el alcance del cajero sale del contrato: sales=own', () => {
    expect(como('vendedor').scopeOf('sales')).toBe('own');
    expect(como('vendedor').scopeOf('catalog')).toBe('all');
    expect(como('supervisor').scopeOf('sales')).toBe('all');
    expect(como('admin').scopeOf('sales')).toBe('all');
  });

  it('la condición de anular del cajero sale del contrato: solo_dia', () => {
    expect(como('vendedor').condicionDe('sales:anular')).toBe('solo_dia');
    expect(como('supervisor').condicionDe('sales:anular')).toBe(null);
  });

  it('con override de empresa, can() y scopeOf() obedecen lo guardado', () => {
    const payload = {
      accesos: {
        vendedor: {
          acciones: ['pos:sell', 'sales:export'],       // le CONCEDEN exportar…
          alcances: { sales: 'all' },                    // …y ver todo el negocio
          condiciones: {},
        },
      },
    };
    const v = como('vendedor', payload);
    expect(v.can('sales:export')).toBe(true);
    expect(v.can('customers:write')).toBe(false);        // la lista es blanca: lo no listado, negado
    expect(v.scopeOf('sales')).toBe('all');
    expect(v.condicionDe('sales:anular')).toBe(null);    // la condición también se reconfiguró
  });

  it('el singleton alimenta a quien no recibe el payload por parámetro', () => {
    setCustomPermissions({ accesos: { vendedor: { acciones: ['sales:export'], alcances: {}, condiciones: {} } } });
    expect(como('vendedor').can('sales:export')).toBe(true);
    expect(como('vendedor').can('pos:sell')).toBe(false);
  });

  it('un rol SIN override conserva sus defaults aunque otros tengan', () => {
    const payload = { accesos: { supervisor: { acciones: [], alcances: {}, condiciones: {} } } };
    expect(como('vendedor', payload).can('pos:sell')).toBe(true);        // default intacto
    expect(como('supervisor', payload).can('sales:anular')).toBe(false); // el suyo, vaciado
    expect(ROLE_ACTIONS.supervisor).toContain('sales:anular');           // el default no se tocó
  });
});
