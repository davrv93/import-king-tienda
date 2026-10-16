// @vitest-environment jsdom
// InicioMovil: el día en una pantalla. Lo que se afirma aquí es lo que el
// diseño exige y lo que el sistema visual prohíbe: cifras con origen, nada de
// «S/ 0.00» de relleno, y cada aviso con destino.
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Sin copia guardada (O6): el comportamiento de siempre.
vi.mock('../core/shared.jsx', () => ({ apiFetch: vi.fn(), apiCopiaGuardada: vi.fn(async () => null) }));
import { apiFetch } from '../core/shared.jsx';
import { InicioMovil } from '../components/movil/InicioMovil.jsx';

const respuesta = (extra = {}) => ({
  periods: { today: { sales_total: 1847.5, tickets: 43 } },
  alerts: { out_stock_count: 4, expiring_30_count: 2 },
  lists: {
    sales_trend_day: [{ label: '08', total: 120 }, { label: '09', total: 340 }, { label: '10', total: 560 }],
    sales_trend_week: [{ label: 'dom', total: 1500 }, { label: 'lun', total: 1847.5 }],
    expiring_30: [{ product_name: 'Amoxicilina', stock: 10, cost: 1.2 }, { product_name: 'Ibuprofeno', stock: 5, cost: 0.8 }],
  },
  ...extra,
});

describe('InicioMovil', () => {
  beforeEach(() => { apiFetch.mockReset(); });

  it('pinta lo vendido hoy con tickets y ticket promedio, y de dónde sale cada aviso', async () => {
    apiFetch.mockResolvedValue(respuesta());
    const navigate = vi.fn();
    render(<InicioMovil currentUser={{ name: 'David Roncal' }} cashSession={{ status: 'open', openedAt: '2026-09-22 08:12:00' }}
      digemidAlerts={[{ id: 1 }]} navigate={navigate} activeCompany={{ nombre_comercial: 'Botica Lima' }} />);

    expect(apiFetch).toHaveBeenCalledWith('/reports/financial-dashboard');
    await waitFor(() => expect(screen.getByText('S/ 1,847.50')).toBeTruthy());
    expect(screen.getByText('43')).toBeTruthy();                 // tickets
    expect(screen.getByText('S/ 42.97')).toBeTruthy();           // 1847.5 / 43, dicho como «ticket promedio»
    expect(screen.getByText(/caja abierta desde las 08:12/)).toBeTruthy();
    expect(screen.getByText(/David/)).toBeTruthy();

    // «Necesita tu atención»: DIGEMID, lotes por vencer con su costo, sin stock
    expect(screen.getByText('Alerta DIGEMID activa')).toBeTruthy();
    expect(screen.getByText('2 lotes vencen en 30 días')).toBeTruthy();
    expect(screen.getByText('S/ 16.00 al costo')).toBeTruthy();  // 10×1.2 + 5×0.8
    expect(screen.getByText('4 productos sin stock')).toBeTruthy();

    fireEvent.click(screen.getByText('Alerta DIGEMID activa'));
    expect(navigate).toHaveBeenCalledWith('digemid');
  });

  it('un día sin ventas NO dice S/ 0.00: dice que no hay y qué hacer', async () => {
    apiFetch.mockResolvedValue(respuesta({ periods: { today: { sales_total: 0, tickets: 0 } }, lists: {} , alerts: {} }));
    render(<InicioMovil currentUser={{ name: 'Rosa' }} cashSession={{ status: 'closed' }} digemidAlerts={[]} navigate={() => {}} />);
    await waitFor(() => expect(screen.getByText('Todavía no hay ventas hoy')).toBeTruthy());
    expect(screen.queryByText('S/ 0.00')).toBeNull();
    expect(screen.getByText('Abrir caja')).toBeTruthy();          // caja cerrada → la acción es abrirla
    expect(screen.getByText('La caja está cerrada')).toBeTruthy();
  });

  it('si el servidor no responde lo dice y ofrece reintentar', async () => {
    apiFetch.mockRejectedValueOnce(new Error('caído')).mockResolvedValueOnce(respuesta());
    render(<InicioMovil currentUser={{ name: 'Rosa' }} cashSession={{ status: 'open' }} digemidAlerts={[]} navigate={() => {}} />);
    await waitFor(() => expect(screen.getByText('No se pudo cargar el resumen del día')).toBeTruthy());
    fireEvent.click(screen.getByText('Reintentar'));
    await waitFor(() => expect(screen.getByText('S/ 1,847.50')).toBeTruthy());
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });
});
