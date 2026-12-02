import { describe, expect, it } from 'vitest';
import { agenciaDe, celularDe, mapaDe } from '../components/pedidos/EnviosShalom.jsx';

describe('Envíos Shalom', () => {
  it('separa sede y dirección de lo que guarda la tienda', () => {
    expect(agenciaDe({ direccion_texto: 'Agencia Shalom: Shalom Jr. Leoncio Prado — Jr. Leoncio Prado 1175, Tarapoto' }))
      .toEqual({ nombre: 'Shalom Jr. Leoncio Prado', direccion: 'Jr. Leoncio Prado 1175, Tarapoto' });
  });
  it('respeta la oficina escrita a mano (sin dirección aparte)', () => {
    expect(agenciaDe({ direccion_texto: 'Agencia Shalom: Shalom Arequipa, Cercado' })).toEqual({ nombre: 'Shalom Arequipa, Cercado', direccion: '' });
    expect(agenciaDe({ direccion_texto: null })).toEqual({ nombre: '', direccion: '' });
  });
  it('muestra el celular sin el 51 y en grupos de tres', () => {
    expect(celularDe('51987654321')).toBe('987 654 321');
    expect(celularDe('987654321')).toBe('987 654 321');
  });
  it('arma el enlace al mapa solo con coordenadas', () => {
    expect(mapaDe({ lat: -6.48, lng: -76.37 })).toBe('https://www.google.com/maps/search/?api=1&query=-6.48,-76.37');
    expect(mapaDe({ lat: null, lng: null })).toBeNull();
  });
});
