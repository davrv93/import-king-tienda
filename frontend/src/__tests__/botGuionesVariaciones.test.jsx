// @vitest-environment jsdom
// Variaciones de un paso del guion (BotGuiones.jsx → Variaciones): bloque colapsable con contador, un textarea por variación,
// «+ Variación» (máx. 3) y quitar.
import React, { useState } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Variaciones, conVariante, ponVariante, sinVariante } from '../components/BotGuiones.jsx';

afterEach(cleanup);

function Editor({ inicial = [], alCambiar = () => {} }) {
  const [p, setP] = useState({ _id: 7, tipo: 'texto', texto: 'Claro mi king', variantes: inicial });
  const poner = (np) => { setP(np); alCambiar(np); };
  return <Variaciones paso={p} n={2} onCambiar={(j, t) => poner(ponVariante(p, j, t))} onAgregar={() => poner(conVariante(p))} onQuitar={(j) => poner(sinVariante(p, j))} />;
}

describe('Variaciones', () => {
  it('arranca colapsado, con el contador n/3', () => {
    render(<Editor inicial={['Dale mi king']} />);
    const cab = screen.getByRole('button', { name: /Variaciones \(1\/3\)/ });
    expect(cab).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(cab);
    expect(cab).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox')).toHaveValue('Dale mi king');
  });

  it('«+ Variación» agrega una vacía, abre el bloque y se apaga en 3', () => {
    let ultimo;
    render(<Editor alCambiar={(p) => { ultimo = p; }} />);
    fireEvent.click(screen.getByRole('button', { name: /Variaciones \(0\/3\)/ }));
    expect(screen.getByText(/Aún no hay variaciones/)).toBeTruthy();
    const mas = screen.getByRole('button', { name: '+ Variación' });
    fireEvent.click(mas); fireEvent.click(mas); fireEvent.click(mas);
    expect(ultimo.variantes).toEqual(['', '', '']);
    expect(screen.getAllByRole('textbox')).toHaveLength(3);
    expect(screen.getByRole('button', { name: '+ Variación' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Variaciones \(3\/3\)/ })).toBeTruthy();
  });

  it('escribir actualiza la variación y quitar la borra por posición', () => {
    let ultimo;
    render(<Editor inicial={['uno', 'dos', 'tres']} alCambiar={(p) => { ultimo = p; }} />);
    fireEvent.click(screen.getByRole('button', { name: /Variaciones \(3\/3\)/ }));
    fireEvent.change(screen.getByLabelText('Variación 2'), { target: { value: 'DOS' } });
    expect(ultimo.variantes).toEqual(['uno', 'DOS', 'tres']);
    expect(screen.getAllByText('3/1000')).toHaveLength(2);   // «uno» y «DOS»: contador de caracteres de cada variación
    fireEvent.click(screen.getByRole('button', { name: 'Quitar la variación 1 del paso 2' }));
    expect(ultimo.variantes).toEqual(['DOS', 'tres']);
    expect(screen.getByRole('button', { name: /Variaciones \(2\/3\)/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '+ Variación' })).not.toBeDisabled();
  });
});
