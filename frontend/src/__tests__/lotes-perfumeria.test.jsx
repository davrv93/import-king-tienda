// @vitest-environment jsdom
// Perfumería: cada ingreso es un lote nuevo con código automático, y la tabla
// termina con el total de todos los lotes.
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../core/shared.jsx', () => ({
  apiFetch: vi.fn(),
  fetchApiBlob: vi.fn(),
  useDialog: () => ({ dialog: {}, dialogEl: null }),
}));
vi.mock('../components/ui.jsx', () => ({
  Badge: ({ children }) => <span>{children}</span>,
  Button: ({ children, onClick, disabled }) => <button type="button" onClick={onClick} disabled={disabled}>{children}</button>,
  Field: ({ label, children }) => <label>{label}{children}</label>,
  Modal: () => null,
}));
vi.mock('../verticals/index.js', () => ({
  getActiveVertical: () => ({ capabilities: { simpleProductForm: true } }),
}));

import { apiFetch } from '../core/shared.jsx';
import { ProductLotsEditor } from '../components/ProductLotsEditor.jsx';

const lote = (id, codigo, qty, disponible) => ({
  id, lot_number: codigo, qty: String(qty), qty_available: String(disponible),
  created_at: '2026-10-25 10:00:00', expiry_date: null, cost: 0, price: 0, quality_status: 'aprobado',
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('ProductLotsEditor en perfumería', () => {
  it('agrega un lote solo con la cantidad y muestra el total', async () => {
    let lotes = [lote(1, 'LOTE-1', 48, 40)];
    apiFetch.mockImplementation(async (ruta, opts) => {
      if (ruta === '/products/9/lots/bulk') {
        lotes = [...lotes, lote(2, 'LOTE-2', 24, 24)];
        return { lots: [lotes[1]] };
      }
      if (ruta === '/products/9/lots') return lotes;
      return [];
    });
    const toast = vi.fn();
    const onStockChanged = vi.fn();
    render(<ProductLotsEditor productId={9} productName="Hawas Ice" toast={toast} onStockChanged={onStockChanged} />);

    await screen.findByText('Total · 1 lote');
    expect(screen.queryByText('Sumar a un lote existente')).toBeNull();

    fireEvent.change(screen.getByPlaceholderText('Unidades'), { target: { value: '24' } });
    fireEvent.click(screen.getByText('Agregar lote', { selector: 'button' }));

    await screen.findByText('Total · 2 lotes');
    const envio = apiFetch.mock.calls.find(([r]) => r === '/products/9/lots/bulk');
    const fila = JSON.parse(envio[1].body).lots[0];
    expect(fila.qty).toBe(24);
    expect(fila.lot_number).toBeUndefined();
    expect(fila.expiry_date).toBeUndefined();
    await waitFor(() => expect(onStockChanged).toHaveBeenCalledWith(9, 64, expect.any(Array)));
    expect(toast).toHaveBeenCalledWith('Lote LOTE-2 agregado: 24 unidades');
  });

  it('no envía nada sin cantidad', async () => {
    apiFetch.mockResolvedValue([]);
    const toast = vi.fn();
    render(<ProductLotsEditor productId={9} productName="Hawas Ice" toast={toast} />);
    fireEvent.click(await screen.findByText('Agregar lote', { selector: 'button' }));
    expect(toast).toHaveBeenCalledWith('Escribe la cantidad que ingresó', 'warning');
    expect(apiFetch.mock.calls.some(([r]) => r.endsWith('/bulk'))).toBe(false);
  });
});
