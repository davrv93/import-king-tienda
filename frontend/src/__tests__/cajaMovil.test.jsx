// @vitest-environment jsdom
// CajaMovil: el efectivo esperado con su cuenta a la vista. Se afirma que la
// cifra grande viene acompañada de la resta que la produce, que una venta por
// Yape dice que NO suma al efectivo, y que un turno sin movimientos no enseña
// ceros de relleno.
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

// `setup.js` sustituye ui.jsx entero por stubs (Modal y Field devuelven null).
// Aquí hace falta el módulo de verdad: la hoja ES lo que se prueba.
vi.unmock('../components/ui.jsx');
const { CajaMovil, rastroDelTurno } = await import('../components/movil/CajaMovil.jsx');

const TIPOS = { retiro: 'Retiro parcial', ingreso: 'Ingreso adicional' };
const MEDIOS = { efectivo: 'Efectivo', yape: 'Yape' };

const abierta = (extra = {}) => ({
  isOpen: true,
  current: { id: 7, code: 'CAJA-0007', opened_by_name: 'Rosa', opened_at: '2026-09-22 08:12:00', user_id: 1 },
  fondoInicial: 150,
  ventasEfectivo: 1144.3,
  movsEfectivoNeto: -80,
  efectivoEsperado: 1214.3,
  rows: [{ id: 'efectivo', method: 'efectivo', expected: 1214.3, transactions: 31 }],
  movsDelTurno: [
    { id: 1, type: 'retiro', method: 'efectivo', amount: -50, created_at: '2026-09-22 12:40:00', reason: 'A bóveda', approval_status: 'approved' },
    { id: 2, type: 'retiro', method: 'efectivo', amount: -30, created_at: '2026-09-22 10:05:00', approval_status: 'approved' },
  ],
  ventas: [
    { id: 4127, number: 'B001-4127', document_type: 'boleta', total: 14.6, payment_method: 'efectivo', created_at: '2026-09-22 12:31:00', status: 'emitido' },
    { id: 4126, number: 'B001-4126', document_type: 'boleta', total: 38, payment_method: 'yape', created_at: '2026-09-22 12:18:00', status: 'emitido' },
  ],
  tipos: TIPOS,
  medios: MEDIOS,
  ...extra,
});

describe('CajaMovil', () => {
  it('la cifra grande lleva su resta: fondo + ventas en efectivo − retiros', () => {
    render(<CajaMovil {...abierta()} />);
    expect(screen.getByText('Debería haber en caja')).toBeTruthy();
    expect(document.querySelector('.mv-caja-importe').textContent).toBe('S/ 1,214.30');
    expect(screen.getByText('Fondo de apertura').parentElement.textContent).toContain('S/ 150.00');
    const ventas = screen.getByText(/Ventas en efectivo/).parentElement;
    expect(ventas.textContent).toContain('31');
    expect(ventas.textContent).toContain('+ S/ 1,144.30');
    const retiros = screen.getByText(/^Retiros/).parentElement;
    expect(retiros.textContent).toContain('2');
    expect(retiros.textContent).toContain('− S/ 80.00');
  });

  it('el rastro mezcla ventas y movimientos, lo último primero, y Yape no suma al efectivo', () => {
    const filas = rastroDelTurno({ ventas: abierta().ventas, movimientos: abierta().movsDelTurno, tipos: TIPOS, medios: MEDIOS });
    expect(filas.map((f) => f.titulo)).toEqual(['Retiro parcial', 'Boleta B001-4127', 'Boleta B001-4126', 'Retiro parcial']);
    expect(filas[0].signo).toBe('−');
    expect(filas[1].signo).toBe('+');
    expect(filas[2].detalle).toContain('no suma al efectivo');
    expect(filas[2].signo).toBe('');
  });

  it('los botones del pie hacen lo que dicen', () => {
    const onRetiro = vi.fn(); const onCerrar = vi.fn(); const onHistorial = vi.fn();
    render(<CajaMovil {...abierta()} onRetiro={onRetiro} onCerrar={onCerrar} onHistorial={onHistorial} />);
    fireEvent.click(screen.getByText('Registrar retiro'));
    fireEvent.click(screen.getByText('Cerrar caja'));
    fireEvent.click(screen.getByLabelText('Historial de cierres'));
    expect(onRetiro).toHaveBeenCalled();
    expect(onCerrar).toHaveBeenCalled();
    expect(onHistorial).toHaveBeenCalled();
  });

  it('un turno recién abierto no enseña ceros de relleno', () => {
    render(<CajaMovil {...abierta({ ventasEfectivo: 0, movsEfectivoNeto: 0, efectivoEsperado: 150, rows: [{ id: 'efectivo', expected: 150, transactions: 0 }], movsDelTurno: [], ventas: [] })} />);
    expect(screen.queryByText(/Ventas en efectivo/)).toBeNull();
    expect(screen.queryByText(/^Retiros/)).toBeNull();
    expect(screen.getByText(/Todavía no entró ni salió efectivo/)).toBeTruthy();
    expect(screen.getByText('Todavía no hay movimientos en este turno')).toBeTruthy();
  });

  it('sin turno abierto manda abrirlo y enseña el último cierre', () => {
    const openCash = vi.fn();
    render(<CajaMovil isOpen={false} current={{ status: 'closed' }} abrir={{ shift: 'Mañana', terminalCode: 'BOTICA-01', openingAmount: '100', openCash }} ultimoCierre={{ shift: 'Tarde', opened_by_name: 'Rosa', code: 'CAJA-0006', difference: 0, opening_amount: 150 }} />);
    expect(screen.getByText('No hay turno abierto')).toBeTruthy();
    fireEvent.click(screen.getByText('Abrir turno'));
    expect(openCash).toHaveBeenCalled();
    expect(screen.getByText('Último turno cerrado')).toBeTruthy();
    expect(screen.queryByText('Cerrar caja')).toBeNull();
  });
});
