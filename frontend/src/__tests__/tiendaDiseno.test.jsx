// @vitest-environment jsdom
import React, { useState } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.unmock('../components/ui.jsx');
const { default: TiendaDisenoPanel } = await import('../components/TiendaDisenoPanel.jsx');
afterEach(cleanup);

it('permite editar la presentación sin perder otras opciones ni convertir números en texto', () => {
  let resultado;
  function Editor() {
    const [diseno, setDiseno] = useState({ catalogo_por_pagina: 12, ciudad_activa: true, animaciones: false });
    return <TiendaDisenoPanel value={diseno} onChange={(next) => { resultado = next; setDiseno(next); }} />;
  }
  render(<Editor />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Perfumes por página' }), { target: { value: '8' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar la ciudad árabe y la reseña en el inicio' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Reseña de marca' }), { target: { value: 'Nuestra reseña desde el Sistema.' } });
  expect(resultado.catalogo_por_pagina).toBe(8);
  expect(resultado.ciudad_activa).toBe(false);
  expect(resultado.animaciones).toBe(false);
  expect(resultado.ciudad_resena).toBe('Nuestra reseña desde el Sistema.');
  expect(screen.getByText(/Elige tu marca/)).toBeTruthy();
});
