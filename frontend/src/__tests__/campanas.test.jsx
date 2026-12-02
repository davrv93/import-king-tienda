// @vitest-environment jsdom
// Campañas de marca: las ayudas puras, el selector de Órdenes, la etiqueta y la
// pantalla Campañas (vacío que explica, lista con cifras, asignación masiva
// con vista previa antes de confirmar).
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agruparPorCampana, claseColor, estadoCampana, etiquetaOpcion, etiquetaRango } from '../core/campanas.js';
import CampanaPill from '../components/campanas/CampanaPill.jsx';
import CampanaSelector from '../components/campanas/CampanaSelector.jsx';

const confirmar = vi.fn(async () => true);
// Estables entre renders, como los reales: la vista mete `aviso` en las
// dependencias de `cargar`, y un toast nuevo en cada render sería un bucle.
const toastEstable = () => {};
const dialogoEstable = { confirm: confirmar, prompt: async () => null, alert: async () => true };
vi.mock('../core/shared.jsx', () => ({
  apiFetch: vi.fn(),
  asArray: (v) => (Array.isArray(v) ? v : []),
  Badge: ({ children }) => <span>{children}</span>,
  Button: ({ children, onClick, disabled }) => <button type="button" onClick={onClick} disabled={disabled}>{children}</button>,
  Field: ({ label, children }) => <label>{label}{children}</label>,
  Modal: ({ open, title, children, footer }) => (open ? <div role="dialog" aria-label={title}>{children}{footer}</div> : null),
  money: (v) => `S/ ${Number(v || 0).toFixed(2)}`,
  intFmt: (v) => String(Number(v || 0)),
  useDialog: () => ({ dialog: dialogoEstable, dialogEl: null }),
  useToast: () => ({ toast: toastEstable }),
}));
vi.mock('../core/permissions.js', () => ({ usePermission: () => ({ can: () => true }) }));
import { apiFetch } from '../core/shared.jsx';
const { default: CampanasView } = await import('../views/CampanasView.jsx');

afterEach(cleanup);

const armaf = { id: 7, nombre: 'Armaf octubre', marca: 'Armaf', color: 'warning', estado: 'abierta', actual: true, fecha_inicio: '2026-10-12', fecha_fin: '2026-10-19' };
const hawas = { id: 8, nombre: 'Hawas', marca: null, color: 'info', estado: 'cerrada', actual: false, fecha_inicio: '2026-10-20', fecha_fin: null };

describe('ayudas de campañas', () => {
  it('el rango se lee corto y la opción del selector lleva nombre, rango y «cerrada»', () => {
    expect(etiquetaRango(armaf)).toBe('12 oct – 19 oct');
    expect(etiquetaRango(hawas)).toBe('desde 20 oct');
    expect(etiquetaOpcion(hawas)).toBe('Hawas · desde 20 oct · cerrada');
  });

  it('el color siempre es una clase por token; lo desconocido cae a gris', () => {
    expect(claseColor('warning')).toBe('cmp-color-warning');
    expect(claseColor('#ff0000')).toBe('cmp-color-muted');
    expect(claseColor(null)).toBe('cmp-color-muted');
  });

  it('el estado que se muestra depende de las fechas y de «actual»', () => {
    expect(estadoCampana(armaf, '2026-10-15')).toEqual({ label: 'Actual', tone: 'success' });
    expect(estadoCampana({ ...armaf, actual: false }, '2026-10-15').label).toBe('Abierta');
    expect(estadoCampana(armaf, '2026-10-25').label).toBe('Vencida');
    expect(estadoCampana(armaf, '2026-10-01').label).toBe('Por empezar');
    expect(estadoCampana(hawas, '2026-10-25').label).toBe('Cerrada');
  });

  it('agrupa las órdenes por campaña en orden de aparición, con subtotal, y las sin campaña aparte', () => {
    const g = agruparPorCampana([
      { id: 1, total: 100, campana: { id: 7, nombre: 'Armaf' } },
      { id: 2, total: 50.5, campana: null },
      { id: 3, total: 20, campana: { id: 7, nombre: 'Armaf' } },
    ]);
    expect(g.map((x) => x.clave)).toEqual(['7', 'sin']);
    expect(g[0].n).toBe(2);
    expect(g[0].total).toBe(120);
    expect(g[1].items.map((x) => x.id)).toEqual([2]);
    expect(agruparPorCampana([])).toEqual([]);
  });
});

describe('CampanaPill y CampanaSelector', () => {
  it('la etiqueta pinta el nombre con la clase de su color y nada si no hay campaña', () => {
    const { container } = render(<CampanaPill campana={armaf} />);
    expect(screen.getByText('Armaf octubre').className).toContain('cmp-color-warning');
    cleanup();
    const vacio = render(<CampanaPill campana={null} />);
    expect(vacio.container.innerHTML).toBe('');
    expect(container).toBeTruthy();
  });

  it('el selector deja marcar varias campañas y avisa de agrupar', () => {
    const onChange = vi.fn();
    const onAgrupar = vi.fn();
    const { rerender } = render(<CampanaSelector campanas={[armaf, hawas]} value={[]} onChange={onChange} agrupar={false} onAgrupar={onAgrupar} sinCampana={3} />);
    expect(screen.getByRole('button', { name: 'Todas' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Sin campaña (3)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: armaf.nombre }));
    expect(onChange).toHaveBeenCalledWith(['7']);
    rerender(<CampanaSelector campanas={[armaf, hawas]} value={['7']} onChange={onChange} agrupar={false} onAgrupar={onAgrupar} sinCampana={3} />);
    fireEvent.click(screen.getByRole('button', { name: hawas.nombre }));
    expect(onChange).toHaveBeenLastCalledWith(['7', String(hawas.id)]);
    fireEvent.click(screen.getByRole('button', { name: 'Todas' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Agrupar por campaña' }));
    expect(onAgrupar).toHaveBeenCalledWith(true);
    expect(screen.queryByText(/Aún no hay campañas/)).toBeNull();
  });

  it('sin campañas, el selector explica dónde crearlas', () => {
    render(<CampanaSelector campanas={[]} value={[]} onChange={() => {}} />);
    expect(screen.getByText(/Aún no hay campañas/)).toBeTruthy();
  });
});

describe('CampanasView', () => {
  beforeEach(() => { apiFetch.mockReset(); confirmar.mockClear(); });

  it('sin campañas muestra el vacío que explica qué es una campaña y cómo empezar', async () => {
    apiFetch.mockResolvedValue({ items: [], sin_campana: 0, activa: true });
    render(<CampanasView currentUser={{ role: 'admin' }} />);
    expect(apiFetch).toHaveBeenCalledWith('/botica/campanas');
    await waitFor(() => expect(screen.getByText('Todavía no hay campañas')).toBeTruthy());
    expect(screen.getByText(/Crea la campaña con la marca/)).toBeTruthy();
    expect(screen.getByText('Crear la primera campaña')).toBeTruthy();
    expect(screen.queryByText('S/ 0.00')).toBeNull();
  });

  it('lista cada campaña con sus cifras y nada inventado para la que no tiene órdenes', async () => {
    apiFetch.mockResolvedValue({ items: [
      { ...armaf, metricas: { ordenes: 4, vendidas: 2, pendientes: 1, rechazadas: 1, unidades: 4, total_vendido: 200, pendiente: 30, ticket_promedio: 100, utilidad: 80, items_sin_costo: 0 } },
      { ...hawas, metricas: { ordenes: 0, vendidas: 0, pendientes: 0, rechazadas: 0, unidades: 0, total_vendido: 0, pendiente: 0, ticket_promedio: null, utilidad: null, items_sin_costo: 0 } },
    ], sin_campana: 2, vigente_id: 7, activa: true });
    render(<CampanasView currentUser={{ role: 'admin' }} />);
    await waitFor(() => expect(screen.getByText('Armaf octubre')).toBeTruthy());
    expect(screen.getByText('S/ 200.00')).toBeTruthy();          // vendido
    expect(screen.getByText('2 órdenes · 4 und.')).toBeTruthy();
    expect(screen.getByText('S/ 30.00')).toBeTruthy();           // pendiente
    expect(screen.getByText('S/ 100.00')).toBeTruthy();          // ticket promedio
    expect(screen.getByText('S/ 80.00')).toBeTruthy();           // utilidad
    expect(screen.getByText('1 rechazadas')).toBeTruthy();
    expect(screen.getByText(/Sin órdenes todavía/)).toBeTruthy(); // Hawas, sin cifras de relleno
    expect(screen.queryByText('S/ 0.00')).toBeNull();
    expect(screen.getByText(/Hay 2 órdenes sin campaña/)).toBeTruthy();
    expect(screen.getByText(/recibe las órdenes de hoy/)).toBeTruthy();
  });

  it('la asignación masiva pide la vista previa y confirma antes de mover nada', async () => {
    apiFetch.mockImplementation(async (ruta, opts) => {
      if (ruta === '/botica/campanas') return { items: [{ ...armaf, metricas: { ordenes: 1 } }], sin_campana: 5, activa: true };
      if (ruta === '/botica/campanas/asignar' && opts?.body?.previa) return { n: 5, total: 640, ya_en_otra: 0 };
      if (ruta === '/botica/campanas/asignar') return { ok: true, n: 5 };
      return {};
    });
    render(<CampanasView currentUser={{ role: 'admin' }} />);
    await waitFor(() => expect(screen.getByText('Armaf octubre')).toBeTruthy());
    fireEvent.click(screen.getByText('Asignar órdenes…'));
    const dialogo = await screen.findByRole('dialog', { name: 'Asignar órdenes a una campaña' });
    expect(dialogo).toBeTruthy();
    // Hasta ver la vista previa no se puede asignar.
    expect(screen.getByText('Asignar').disabled).toBe(true);
    fireEvent.click(screen.getByText('Ver cuántas'));
    await waitFor(() => expect(screen.getByText('Se moverán 5 órdenes por S/ 640.00.')).toBeTruthy());
    const previa = apiFetch.mock.calls.find(([r, o]) => r === '/botica/campanas/asignar' && o?.body?.previa);
    expect(previa[1].body).toMatchObject({ campana_id: 7, solo_sin_campana: true, previa: true });
    fireEvent.click(screen.getByText('Asignar'));
    await waitFor(() => expect(confirmar).toHaveBeenCalled());
    await waitFor(() => expect(apiFetch.mock.calls.some(([r, o]) => r === '/botica/campanas/asignar' && !o?.body?.previa)).toBe(true));
    const real = apiFetch.mock.calls.find(([r, o]) => r === '/botica/campanas/asignar' && !o?.body?.previa);
    expect(real[1].body).toEqual({ campana_id: 7, por_marca: true, desde: '', hasta: '', solo_sin_campana: true });
  });
});
