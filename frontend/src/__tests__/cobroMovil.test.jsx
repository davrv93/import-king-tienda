// @vitest-environment jsdom
// CobroMovil: la hoja de cobro del celular. Lo que se afirma aquí es la
// corrección de E2E-BOT-008: con menos efectivo del total el botón NO se
// habilita y la pantalla dice cuánto falta. Y lo contrario: con más, dice el
// vuelto y deja cobrar.
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

// `setup.js` sustituye ui.jsx entero por stubs (Modal y Field devuelven null).
// Aquí hace falta el módulo de verdad: la hoja ES lo que se prueba.
vi.unmock('../components/ui.jsx');
const { CobroMovil, billetesPara, cuadreEfectivo } = await import('../components/movil/CobroMovil.jsx');

const PAY_OPTS = [
  { id: 'efectivo', label: 'Efectivo', icon: '💵', cls: '' },
  { id: 'yape', label: 'Yape', icon: '📲', cls: 'yape' },
  { id: 'plin', label: 'Plin', icon: '📱', cls: 'plin' },
  { id: 'tarjeta', label: 'Tarjeta', icon: '💳', cls: '' },
];

const montar = (props = {}) => {
  const onConfirm = vi.fn();
  const utils = render(
    <CobroMovil
      open
      onClose={() => {}}
      total={14.6}
      cartCount={3}
      docLabel="Boleta"
      payOpts={PAY_OPTS}
      payMethod="efectivo"
      onPayMethod={() => {}}
      cashAmount=""
      onCashAmount={() => {}}
      dispatchOptions={[]}
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { ...utils, onConfirm };
};

describe('CobroMovil', () => {
  it('con efectivo corto dice cuánto falta y no deja cobrar', () => {
    const { onConfirm } = montar({ cashAmount: '11.20' });
    const aviso = screen.getByRole('alert');
    expect(aviso.textContent).toContain('Faltan');
    expect(aviso.textContent).toContain('S/ 3.40');
    expect(aviso.textContent).toContain('cobrando de menos');
    const boton = screen.getByTestId('mv-cobro-confirmar');
    expect(boton).toBeDisabled();
    fireEvent.click(boton);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('con efectivo de sobra dice el vuelto y cobra', () => {
    const { onConfirm } = montar({ cashAmount: '20' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('S/ 5.40');
    const boton = screen.getByTestId('mv-cobro-confirmar');
    expect(boton).not.toBeDisabled();
    fireEvent.click(boton);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('el campo vacío significa «paga justo»: cobra sin aviso', () => {
    montar({ cashAmount: '' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('mv-cobro-confirmar')).not.toBeDisabled();
  });

  it('sin medio elegido pide elegirlo y no habilita el botón', () => {
    montar({ payMethod: null });
    expect(screen.getByText('Elige cómo paga el cliente.')).toBeTruthy();
    expect(screen.getByTestId('mv-cobro-confirmar')).toBeDisabled();
  });

  it('con Yape no pregunta cuánto recibió', () => {
    montar({ payMethod: 'yape', cashAmount: '' });
    expect(screen.queryByLabelText('Recibí del cliente')).toBeNull();
    expect(screen.getByTestId('mv-cobro-confirmar')).not.toBeDisabled();
  });

  it('los montos rápidos son los billetes que cubren ESTE total', () => {
    expect(billetesPara(14.6)).toEqual([20, 50, 100]);
    expect(billetesPara(50)).toEqual([50, 100, 200]);
    expect(billetesPara(250)).toEqual([300, 400, 500]);
  });

  it('el cuadre tolera la coma decimal del teclado del teléfono', () => {
    expect(cuadreEfectivo({ total: 14.6, cashAmount: '14,6', payMethod: 'efectivo' }).faltan).toBe(0);
    expect(cuadreEfectivo({ total: 14.6, cashAmount: '14,5', payMethod: 'efectivo' }).faltan).toBe(0.1);
  });
});
