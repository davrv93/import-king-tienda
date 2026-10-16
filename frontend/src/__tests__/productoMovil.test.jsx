// @vitest-environment jsdom
// ProductoMovil: la regla del precio escrita en pantalla. El lote MÁS CARO con
// stock pone el precio («SE VENDE ESTE»); el que vence antes sale primero
// («VENCE ANTES»). Un lote agotado no manda en nada.
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

// `setup.js` sustituye ui.jsx entero por stubs (Modal y Field devuelven null).
// Aquí hace falta el módulo de verdad: la hoja ES lo que se prueba.
vi.unmock('../components/ui.jsx');
const { ProductoMovil, lotesQueMandan } = await import('../components/movil/ProductoMovil.jsx');

const LOTES = [
  { id: 1, lot: 'A-2187', price: 0.5, qty_available: 12, expiry_date: '2026-11-30', created_at: '2026-07-14' },
  { id: 2, lot: 'B-2291', price: 0.6, qty_available: 6, expiry_date: '2027-04-30', created_at: '2026-09-02' },
  { id: 3, lot: 'C-0001', price: 0.9, qty_available: 0, expiry_date: '2026-10-31' },
];
const producto = { product_id: 9, name: 'Paracetamol 500 mg', lots: LOTES, totalQty: 18 };

describe('ProductoMovil', () => {
  it('el más caro con stock pone el precio; el agotado no cuenta; el que vence antes sale primero', () => {
    const { regulador, fefo } = lotesQueMandan(LOTES);
    expect(regulador.lot).toBe('B-2291');
    expect(fefo.lot).toBe('A-2187');
  });

  it('pinta los sellos en el lote que corresponde y la regla escrita', () => {
    render(<ProductoMovil open onClose={() => {}} producto={producto} nombreDeLote={(l) => l.lot} />);
    const b = screen.getByText('B-2291').closest('article');
    const a = screen.getByText('A-2187').closest('article');
    expect(b.textContent).toContain('SE VENDE ESTE');
    expect(a.textContent).toContain('VENCE ANTES');
    expect(a.textContent).not.toContain('SE VENDE ESTE');
    expect(screen.getByText('Se vende a').parentElement.textContent).toContain('S/ 0.60');
    expect(screen.getByText('En stock').parentElement.textContent).toContain('18');
    expect(screen.getByText(/lote más caro con stock/)).toBeTruthy();
  });

  it('«Añadir a la venta» avisa a quien lo montó', () => {
    const onVender = vi.fn();
    render(<ProductoMovil open onClose={() => {}} producto={producto} onVender={onVender} />);
    fireEvent.click(screen.getByText('Añadir a la venta'));
    expect(onVender).toHaveBeenCalled();
  });

  it('sin lotes con stock no inventa un precio', () => {
    render(<ProductoMovil open onClose={() => {}} producto={{ ...producto, lots: [LOTES[2]] }} onVender={() => {}} />);
    expect(screen.getByText('Se vende a').parentElement.textContent).toContain('sin lotes con stock');
    expect(screen.getByText('Añadir a la venta')).toBeDisabled();
  });
});
