/**
 * Tests de integración para Breadcrumbs con @testing-library/react.
 *
 * Verifica:
 *   - Breadcrumb plano (App > Grupo > Ítem) para verticales sin setView
 *   - Breadcrumb jerárquico (App > Padre > Actual) para frigorífico
 *   - Subtítulo dinámico (nombre del cliente)
 *   - Items padre clickeables (llaman a setView)
 *   - Reportes submenu con host insertado
 *   - Animación (.bc-anim en todos los segmentos)
 */
// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// ── vi.hoisted: variables disponibles ANTES de que vi.mock las ejecute ──
const { MOCK_NAV_ITEMS, MOCK_REPORTS, MOCK_V } = vi.hoisted(() => {
  const navItems = [
    { id: 'fg_home',  view: 'frigo_dashboard',  icon: '❄️', label: 'Panel',    group: 'Operación', path: '/' },
    { id: 'fg_pos',   view: 'pos',              icon: '⚖️', label: 'Venta',    group: 'Operación', path: '/pos' },
    { id: 'fg_creditos', view: 'creditos_hub',   icon: '💳', label: 'Créditos', group: 'Clientes',  path: '/creditos' },
    { id: 'fg_credito_cliente', view: 'credito_cliente_detalle', icon: '💳', label: 'Detalle', group: 'Clientes', path: '/creditos/cliente/:id', detail: true },
    { id: 'fg_reports', view: 'reports', icon: '📊', label: 'Reportes', group: 'Análisis', path: '/reportes', isReportsMenu: true },
  ];
  const reports = [
    { id: 'fg_rep_ventas', view: 'sales', icon: '📊', label: 'Ventas', path: '/reportes/ventas' },
    { id: 'fg_rep_items',  view: 'sales_items', icon: '🧩', label: 'Ítems vendidos', path: '/reportes/items' },
  ];
  const byUri = new Map([...navItems, ...reports].map(i => [i.id, i.view || i.id]));
  const byView = new Map([...reports, ...navItems].map(i => [i.view || i.id, i.id]));
  const pathByView = new Map([...reports, ...navItems].filter(i => i.path).map(i => [i.view || i.id, i.path]));
  const viewByPath = new Map([...navItems, ...reports].filter(i => i.path).map(i => [i.path, i.view || i.id]));

  const v = {
    id: 'frigorifico',
    branding: { appName: '❄️ CharquiBot' },
    navItems, reportsSubmenu: reports, capabilities: {},
    hasHierarchicalRoutes: true,
    home: 'fg_home',
    theme: { storageKey: 't', default: 't' },
    __viewByUri: byUri, __uriByView: byView,
    __pathByView: pathByView, __viewByPath: viewByPath,
    __parentByPath: new Map([['/creditos/cliente/:id', '/creditos/cliente']]),
    __parentByView: new Map([['credito_cliente_detalle', '/creditos/cliente']]),
    viewFor: (id) => byUri.get(id) || id,
    uriFor: (view) => byView.get(view) || view,
    pathFor: (view) => pathByView.get(view) || null,
    viewForPath: (path) => viewByPath.get(path) || null,
    parentFor: (path) => v.__parentByPath.get(path) || null,
    parentViewFor: (view) => v.__parentByView.get(view) || null,
    presentation: {
      baseMode: 'unidad',
      order: ['kg', 'unidad'],
      labels: { kg: 'Por kilo', unidad: 'Unidad' },
      aliases: [],
      canonicalize: (raw) => raw,
    },
  };
  return { MOCK_NAV_ITEMS: navItems, MOCK_REPORTS: reports, MOCK_V: v };
});

vi.mock('../verticals/index.js', () => ({
  getActiveVertical: () => MOCK_V,
  allVerticalRouteIds: () => MOCK_NAV_ITEMS.map(i => i.id).concat(MOCK_REPORTS.map(i => i.id)),
}));

// Import DESPUÉS del mock
import { Breadcrumbs } from '../components/Breadcrumbs.jsx';

// ── Helpers ──
const setHash = (path) => { window.location.hash = path; };
const dispatchSubtitle = (text) => {
  act(() => {
    window.dispatchEvent(new CustomEvent('breadcrumbs:subtitle', { detail: text ? { text } : null }));
  });
};

// ══════════════════════════════════════════════════════════════════════════════
// Flat fallback (sin setView)
// ══════════════════════════════════════════════════════════════════════════════

describe('Breadcrumbs — flat (sin setView)', () => {
  beforeEach(() => { setHash(''); });
  afterEach(() => { dispatchSubtitle(null); });

  it('renderiza App > Grupo > Ítem', () => {
    render(<Breadcrumbs view="fg_creditos" />);
    expect(screen.getByText('❄️ CharquiBot')).toBeInTheDocument();
    expect(screen.getByText('Clientes')).toBeInTheDocument();
    expect(screen.getByText(/💳 Créditos/)).toBeInTheDocument();
  });

  it('muestra ícono y label del ítem actual', () => {
    render(<Breadcrumbs view="fg_pos" />);
    expect(screen.getByText(/⚖️ Venta/)).toBeInTheDocument();
  });

  it('no renderiza nada si el view no existe', () => {
    const { container } = render(<Breadcrumbs view="no_existe" />);
    expect(container.querySelector('.breadcrumbs')).toBeNull();
  });

  it('todos los segmentos tienen bc-anim', () => {
    const { container } = render(<Breadcrumbs view="fg_pos" />);
    const anims = container.querySelectorAll('.bc-anim');
    expect(anims.length).toBeGreaterThanOrEqual(3); // home, sep, group, sep, current
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Jerárquico — nivel simple (/creditos)
// ══════════════════════════════════════════════════════════════════════════════

describe('Breadcrumbs — jerárquico /creditos', () => {
  beforeEach(() => { setHash('/creditos'); });
  afterEach(() => { dispatchSubtitle(null); });

  it('renderiza 2 segmentos: App > Créditos', () => {
    render(<Breadcrumbs view="fg_creditos" setView={() => {}} />);
    expect(screen.getByText('❄️ CharquiBot')).toBeInTheDocument();
    expect(screen.getByText(/💳 Créditos/)).toBeInTheDocument();
  });

  it('segmento actual tiene clase bc-current', () => {
    const { container } = render(<Breadcrumbs view="fg_creditos" setView={() => {}} />);
    const current = container.querySelector('.bc-current');
    expect(current).toBeInTheDocument();
    expect(current.textContent).toContain('Créditos');
  });

  it('App name NO es clickable (es span, no button)', () => {
    render(<Breadcrumbs view="fg_creditos" setView={() => {}} />);
    const appName = screen.getByText('❄️ CharquiBot');
    expect(appName.tagName).not.toBe('BUTTON');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Jerárquico — reportes submenu (/reportes/ventas)
// ══════════════════════════════════════════════════════════════════════════════

describe('Breadcrumbs — jerárquico /reportes/ventas', () => {
  beforeEach(() => { setHash('/reportes/ventas'); });
  afterEach(() => { dispatchSubtitle(null); });

  it('renderiza App > Reportes > Ventas', () => {
    render(<Breadcrumbs view="fg_rep_ventas" setView={() => {}} />);
    expect(screen.getByText('❄️ CharquiBot')).toBeInTheDocument();
    expect(screen.getByText(/📊 Ventas$/)).toBeInTheDocument();
  });

  it('Reportes es un button clickeable', () => {
    render(<Breadcrumbs view="fg_rep_ventas" setView={() => {}} />);
    const reportesBtn = screen.getByText(/📊 Reportes/).closest('button');
    expect(reportesBtn).toBeInTheDocument();
    expect(reportesBtn).toHaveClass('bc-link');
  });

  it('al clickear Reportes, llama setView("reports")', () => {
    const setView = vi.fn();
    render(<Breadcrumbs view="fg_rep_ventas" setView={setView} />);
    const reportesBtn = screen.getByText(/📊 Reportes/).closest('button');
    fireEvent.click(reportesBtn);
    expect(setView).toHaveBeenCalledWith('reports');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Jerárquico — detalle con subtítulo (/creditos/cliente/7)
// ══════════════════════════════════════════════════════════════════════════════

describe('Breadcrumbs — /creditos/cliente/:id con subtitle', () => {
  // useRoute resuelve /creditos/cliente/7 → template /creditos/cliente/:id
  // con matchPathTemplate, entrando al branch jerárquico.
  beforeEach(() => { setHash('/creditos/cliente/7'); });
  afterEach(() => { dispatchSubtitle(null); });

  it('muestra App > Créditos (path jerárquico)', () => {
    render(<Breadcrumbs view="fg_credito_cliente" setView={() => {}} />);
    expect(screen.getByText('❄️ CharquiBot')).toBeInTheDocument();
    expect(screen.getByText(/💳 Créditos/)).toBeInTheDocument();
  });

  it('sin subtitle, solo 2 segmentos (Créditos no es last si hay detail)', () => {
    const { container } = render(<Breadcrumbs view="fg_credito_cliente" setView={() => {}} />);
    const bcParts = container.querySelectorAll('.bc-part');
    expect(bcParts.length).toBe(2);
  });

  it('al dispatchear subtitle, aparece nombre del cliente', () => {
    render(<Breadcrumbs view="fg_credito_cliente" setView={() => {}} />);
    expect(screen.queryByText('Juan Pérez')).not.toBeInTheDocument();
    dispatchSubtitle('Juan Pérez');
    expect(screen.getByText('Juan Pérez')).toBeInTheDocument();
  });

  it('el subtítulo tiene clase bc-current', () => {
    const { container } = render(<Breadcrumbs view="fg_credito_cliente" setView={() => {}} />);
    dispatchSubtitle('Juan Pérez');
    const currents = container.querySelectorAll('.bc-current');
    const last = currents[currents.length - 1];
    expect(last.textContent).toBe('Juan Pérez');
  });

  it('Créditos es clickeable cuando hay subtitle', () => {
    render(<Breadcrumbs view="fg_credito_cliente" setView={() => {}} />);
    dispatchSubtitle('Juan Pérez');
    const btn = screen.getByText(/💳 Créditos/).closest('button');
    expect(btn).toBeInTheDocument();
  });

  it('al dispatchear null, el subtitle desaparece', () => {
    render(<Breadcrumbs view="fg_credito_cliente" setView={() => {}} />);
    dispatchSubtitle('Juan Pérez');
    expect(screen.getByText('Juan Pérez')).toBeInTheDocument();
    dispatchSubtitle(null);
    expect(screen.queryByText('Juan Pérez')).not.toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Navegación programática
// ══════════════════════════════════════════════════════════════════════════════

describe('Breadcrumbs — navegación', () => {
  beforeEach(() => { setHash('/reportes/items'); });
  afterEach(() => { dispatchSubtitle(null); });

  it('ítems intermedios llaman a setView con su vista lógica', () => {
    const setView = vi.fn();
    render(<Breadcrumbs view="fg_rep_items" setView={setView} />);
    // Reportes (host) es clickeable
    const reportes = screen.getByText(/📊 Reportes/).closest('button');
    fireEvent.click(reportes);
    expect(setView).toHaveBeenCalledWith('reports');
  });

  it('el ítem actual NO es clickeable (no tiene button)', () => {
    render(<Breadcrumbs view="fg_rep_items" setView={() => {}} />);
    const itemsBtn = screen.getByText(/🧩 Ítems/);
    expect(itemsBtn.tagName).not.toBe('BUTTON');
  });
});
