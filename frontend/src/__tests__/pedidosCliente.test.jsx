// @vitest-environment jsdom
// Pedidos por cliente: el reparto del stock (puro), los filtros de la grilla,
// el .xlsx que se descarga y la pantalla (lista, «solo lo que falta», corregir
// el stock y vacío que explica).
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { candidatosCambio, celular, coincide, decisionesCaducas, filtrarYOrdenar, hojaClientes, hojaPedidos, hojaStock, letra, repartir, stockEfectivo, textoDecision } from '../core/pedidosCliente.js';
import FaltantesOrden from '../components/pedidos/FaltantesOrden.jsx';
import { crearXlsx } from '../utils/xlsxMini.js';

const toastEstable = () => {};
vi.mock('../core/shared.jsx', () => ({
  apiFetch: vi.fn(),
  asArray: (v) => (Array.isArray(v) ? v : []),
  Button: ({ children, onClick, disabled }) => <button type="button" onClick={onClick} disabled={disabled}>{children}</button>,
  Kpi: ({ title, value, detail }) => <div data-kpi={title}><b>{value}</b><small>{detail}</small></div>,
  Field: ({ label, children }) => <label>{label}{children}</label>,
  Modal: ({ open, title, children, footer }) => (open ? <div role="dialog" aria-label={title}>{children}{footer}</div> : null),
  money: (v) => `S/ ${Number(v || 0).toFixed(2)}`,
  intFmt: (v) => String(Number(v || 0)),
  useActiveMicroApps: () => ['campanas'],
  useToast: () => ({ toast: toastEstable }),
}));
vi.mock('../core/permissions.js', () => ({ usePermission: () => ({ can: () => true }) }));
import { apiFetch } from '../core/shared.jsx';
const { default: PedidosClienteView } = await import('../views/PedidosClienteView.jsx');

afterEach(cleanup);

// Grande pide 3 Ice + 2 Diva (S/ 500); Chico pide 2 Ice (S/ 200) y pidió antes.
const grande = { clave: 'cel:51943537128', numero: '51943537128', nombre: 'Grande', dni: null, ordenes: 2, ids: [12, 40], codigos: ['OV01-12', 'OV01-40'],
  primera: '2026-11-02 10:00:00', total: 500, unidades: 5,
  lineas: [{ clave: 'p:1', product_id: 1, nombre: 'Hawas Ice', marca: 'Rasasi', precio: 100, cantidad: 3, subtotal: 300 },
    { clave: 'p:2', product_id: 2, nombre: 'Hawas Diva', marca: 'Rasasi', precio: 100, cantidad: 2, subtotal: 200 }] };
const chico = { clave: 'dni:12345678', numero: '51929641073', nombre: 'Chico', dni: '12345678', ordenes: 1, ids: [13], codigos: ['OV01-13'],
  primera: '2026-11-01 09:00:00', total: 200, unidades: 2,
  lineas: [{ clave: 'p:1', product_id: 1, nombre: 'Hawas Ice', marca: 'Rasasi', precio: 100, cantidad: 2, subtotal: 200 }] };
const productos = [{ clave: 'p:1', product_id: 1, nombre: 'Hawas Ice', marca: 'Rasasi', stock: 4, pedido: 5 }, { clave: 'p:2', product_id: 2, nombre: 'Hawas Diva', marca: 'Rasasi', stock: 0, pedido: 2 }];
const respuesta = { clientes: [grande, chico], productos, resumen: { clientes: 2, ordenes: 3, con_varias: 1, unidades: 7, total: 700 },
  conteo: { por_entregar: 3, entregada: 1, por_pagar: 2 }, alcance: 'por_entregar', con_campanas: true, con_faltantes: true, faltantes: [] };

describe('reparto del stock', () => {
  it('reparte del pedido más grande al más pequeño y el que queda corto es el último', () => {
    const r = repartir([chico, grande], productos, stockEfectivo(productos), 'monto');
    expect(r.clientes.map((c) => [c.nombre, c.n, c.tengo, c.falta, c.entrega])).toEqual([
      ['Grande', 1, 3, 2, 'PARCIAL'],   // sus 3 Ice sí; Diva no hay
      ['Chico', 2, 1, 1, 'PARCIAL'],    // de 4 Ice quedaba 1
    ]);
    expect(r.productos.map((p) => [p.nombre, p.tengo, p.sobra, p.falta])).toEqual([['Hawas Ice', 4, 0, 1], ['Hawas Diva', 0, 0, 2]]);
    expect(r.totales).toMatchObject({ clientes: 2, unidades: 7, tengo: 4, falta: 3, total: 700, completos: 0, parciales: 2, nada: 0 });
  });

  it('con «quien pidió primero» manda la fecha de la primera orden', () => {
    const r = repartir([grande, chico], productos, stockEfectivo(productos), 'llegada');
    expect(r.clientes.map((c) => [c.nombre, c.tengo, c.entrega])).toEqual([['Chico', 2, 'COMPLETO'], ['Grande', 2, 'PARCIAL']]);
  });

  it('lo que el dueño escribe gana al stock del sistema; vacío vuelve al del sistema y lo negativo es cero', () => {
    expect(stockEfectivo(productos, { 'p:2': '5' })).toEqual({ 'p:1': 4, 'p:2': 5 });
    expect(stockEfectivo(productos, { 'p:1': '', 'p:2': '-3' })).toEqual({ 'p:1': 4, 'p:2': 0 });
    const r = repartir([grande, chico], productos, stockEfectivo(productos, { 'p:1': 9, 'p:2': 2 }), 'monto');
    expect(r.totales).toMatchObject({ falta: 0, completos: 2 });
    expect(r.productos[0].sobra).toBe(4);
  });

  it('no inventa stock: un perfume sin dato reparte cero', () => {
    const r = repartir([chico], [{ clave: 'p:1', nombre: 'Hawas Ice', stock: null, pedido: 2 }], stockEfectivo([{ clave: 'p:1', stock: null }]), 'monto');
    expect(r.clientes[0]).toMatchObject({ tengo: 0, falta: 2, entrega: 'NADA' });
  });
});

describe('qué hacer con lo que falta', () => {
  const espera = { cliente_clave: 'cel:51943537128', producto_clave: 'p:2', producto: 'Hawas Diva', cantidad: 2, decision: 'esperar' };

  it('cada opción se lee en claro', () => {
    expect(textoDecision(espera)).toBe('Esperar a que llegue');
    expect(textoDecision({ decision: 'cambiar', reemplazo: 'Hawas Ice' })).toBe('Cambiar por Hawas Ice');
    expect(textoDecision({ decision: 'devolver', monto: 200 })).toBe('Devolver S/ 200.00');
    expect(textoDecision(null)).toBe('');
  });

  it('el reparto cuenta lo decidido y lo que sigue sin decidir', () => {
    const r = repartir([grande, chico], productos, stockEfectivo(productos), 'monto', [espera]);
    expect(r.totales.decisiones).toEqual({ sinDecidir: 1, cambiar: 0, esperar: 1, devolver: 0 });  // Diva de Grande espera; el Ice de Chico no se decidió
    expect(hojaPedidos(r).filas.map((f) => f.que)).toEqual(['', 'Esperar a que llegue', 'SIN DECIDIR']);
    expect(hojaClientes(r).filas.map((f) => f.que)).toEqual(['Esperar ×1', 'Sin decidir ×1']);
  });

  it('un cambio aparta del sobrante las unidades prometidas', () => {
    const cambio = { cliente_clave: 'cel:51943537128', producto_clave: 'p:2', decision: 'cambiar', reemplazo_product_id: 1, reemplazo: 'Hawas Ice' };
    const r = repartir([grande, chico], productos, stockEfectivo(productos, { 'p:1': 9 }), 'monto', [cambio]);
    const ice = r.productos.find((p) => p.clave === 'p:1');
    expect([ice.tengo, ice.cambios, ice.sobra]).toEqual([5, 2, 2]);   // 9 − 5 entregadas − 2 prometidas a Grande
  });

  it('si el perfume ya no falta, la decisión vieja no se cuenta', () => {
    const r = repartir([grande, chico], productos, stockEfectivo(productos, { 'p:1': 9, 'p:2': 2 }), 'monto', [espera]);
    expect(r.totales.decisiones).toEqual({ sinDecidir: 0, cambiar: 0, esperar: 0, devolver: 0 });
    expect(hojaPedidos(r).filas.every((f) => f.que === '')).toBe(true);
  });

  it('una decisión caduca cuando el perfume deja de faltar, y solo si se tomó con el mismo reparto', () => {
    const ctx = 'por_entregar|monto|todas';
    const mia = { ...espera, contexto: ctx };
    const falta = repartir([grande, chico], productos, stockEfectivo(productos), 'monto', [mia]);
    expect(decisionesCaducas(falta, [mia], ctx)).toEqual([]);                              // la Diva sigue faltando
    const llego = repartir([grande, chico], productos, stockEfectivo(productos, { 'p:2': 2 }), 'monto', [mia]);
    expect(decisionesCaducas(llego, [mia], ctx)).toEqual([mia]);                           // llegó la Diva
    expect(decisionesCaducas(llego, [mia], 'por_entregar|llegada|todas')).toEqual([]);     // otro reparto no decide por aquel
    expect(decisionesCaducas(llego, [{ ...mia, cliente_clave: 'cel:otro' }], ctx)).toEqual([]);  // cliente fuera de la selección
  });

  it('para un cambio se ofrece lo que sobra de los pedidos y lo que hay de perfumes que nadie pidió', () => {
    const otros = [{ clave: 'p:9', product_id: 9, nombre: 'Asad', stock: 3 }, { clave: 'p:8', product_id: 8, nombre: 'Zafiro', stock: 0 }];
    const yaPrometido = { cliente_clave: 'dni:12345678', producto_clave: 'p:1', decision: 'cambiar', reemplazo_product_id: 9, reemplazo: 'Asad' };
    const r = repartir([grande, chico], productos, stockEfectivo(productos), 'monto', [yaPrometido]);   // a Chico le falta 1 Ice → 1 Asad prometido
    expect(candidatosCambio(r, otros, 'p:2')).toEqual([{ clave: 'p:9', product_id: 9, nombre: 'Asad', sobra: 2 }]);
  });

  it('en Órdenes se lee qué falta y qué se decidió; sin faltantes no pinta nada', () => {
    const { container } = render(<FaltantesOrden faltantes={[{ producto: 'Hawas Diva', cantidad: 2, decision: 'cambiar', reemplazo: 'Hawas Ice' }]} />);
    expect(screen.getByText('Falta Hawas Diva ×2: Cambiar por Hawas Ice')).toBeTruthy();
    expect(container.querySelector('.flt-cambiar')).toBeTruthy();
    cleanup();
    expect(render(<FaltantesOrden faltantes={[]} />).container.innerHTML).toBe('');
  });
});

describe('hojas, filtros y Excel', () => {
  const r = repartir([grande, chico], productos, stockEfectivo(productos), 'monto');

  it('la hoja Pedidos lleva un renglón por perfume y el total del cliente solo en el primero', () => {
    const h = hojaPedidos(r);
    expect(h.filas).toHaveLength(3);
    expect(h.filas.map((f) => [f.n, f.perfume, f.pedido, f.tengo, f.falta, f.total])).toEqual([
      [1, 'Hawas Ice', 3, 3, 0, 500], [1, 'Hawas Diva', 2, 0, 2, null], [2, 'Hawas Ice', 2, 1, 1, 200],
    ]);
    expect(h.filas[0].celular).toBe('943 537 128');
    expect(h.filas[0].ordenes).toBe('OV01-12, OV01-40');
    expect(hojaClientes(r).filas).toHaveLength(2);
    expect(hojaStock(r).filas.map((f) => [f.perfume, f.sistema, f.reparto])).toEqual([['Hawas Ice', 4, 4], ['Hawas Diva', 0, 0]]);
  });

  it('el filtro de número entiende >0, <=, <> y el número solo; el de texto ignora tildes y mayúsculas', () => {
    expect(coincide(2, '>0', 'entero')).toBe(true);
    expect(coincide(0, '>0', 'entero')).toBe(false);
    expect(coincide(3, '<=3', 'entero')).toBe(true);
    expect(coincide(3, '<>3', 'entero')).toBe(false);
    expect(coincide(3, '3', 'entero')).toBe(true);
    expect(coincide(null, '>0', 'dinero')).toBe(false);
    expect(coincide(3, '>', 'entero')).toBe(true);           // a medio escribir no esconde todo
    expect(coincide('Ñandú Pérez', 'perez', 'texto')).toBe(true);
    expect(coincide('Hawas Ice', 'diva', 'texto')).toBe(false);
  });

  it('filtra por columna y ordena', () => {
    const h = hojaPedidos(r);
    expect(filtrarYOrdenar(h, { falta: '>0' }).map((f) => f.perfume)).toEqual(['Hawas Diva', 'Hawas Ice']);
    expect(filtrarYOrdenar(h, { entrega: 'PARCIAL', cliente: 'chi' })).toHaveLength(1);
    expect(filtrarYOrdenar(h, {}, { k: 'pedido', dir: 'desc' }).map((f) => f.pedido)).toEqual([3, 2, 2]);
  });

  it('las letras de columna son las de Excel y el celular se lee en grupos de tres', () => {
    expect([0, 25, 26, 27].map(letra)).toEqual(['A', 'Z', 'AA', 'AB']);
    expect(celular('51943537128')).toBe('943 537 128');
    expect(celular('juan_lid')).toBe('juan_lid');
  });

  it('el .xlsx es un ZIP con sus hojas, números como números y texto escapado', () => {
    const bytes = crearXlsx([{ nombre: 'Pedidos', columnas: [{ titulo: 'CLIENTE', tipo: 'texto', ancho: 20 }, { titulo: 'FALTA', tipo: 'entero', ancho: 8 }],
      filas: [['Ñandú & <Co>', 2], ['TOTAL', 2]], filasPie: 1, estilo: (f, i) => (f[0] === 'TOTAL' ? 'total' : i === 1 && f[1] > 0 ? 'alerta' : null) }]);
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const txt = new TextDecoder().decode(bytes);
    expect(txt).toContain('xl/worksheets/sheet1.xml');
    expect(txt).toContain('<sheet name="Pedidos" sheetId="1"');
    expect(txt).toContain('Ñandú &amp; &lt;Co&gt;');
    expect(txt).toContain('<c r="B2" s="5"><v>2</v></c>');   // falta > 0: estilo de alerta, valor numérico
    expect(txt).toContain('<autoFilter ref="A1:B2"/>');       // el pie de totales queda fuera del filtro
  });
});

describe('pantalla Pedidos por cliente', () => {
  beforeEach(() => {
    localStorage.clear();
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (ruta) => (ruta.startsWith('/botica/campanas') ? { items: [{ id: 8, nombre: 'Hawas' }] } : respuesta));
  });

  it('pinta la hoja con el pedido y al costado lo que hay y lo que falta', async () => {
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findAllByText('OV01-12, OV01-40');
    expect(apiFetch).toHaveBeenCalledWith('/botica/pedidos-por-cliente?alcance=por_entregar');
    const filas = screen.getAllByRole('row').filter((f) => within(f).queryByText('Hawas Diva'));
    expect(within(filas[0]).getByText('PARCIAL')).toBeTruthy();
    expect(screen.getByText('Pagadas por entregar').closest('button').textContent).toContain('3');
    expect(screen.getByText('3 de 3 filas')).toBeTruthy();
  });

  it('«Solo lo que falta» deja los renglones con faltante y elegir una campaña vuelve a pedir', async () => {
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findByText('OV01-13');
    fireEvent.click(screen.getByText('Solo lo que falta'));
    expect(screen.getByText('2 de 3 filas')).toBeTruthy();
    fireEvent.click(screen.getByText('Hawas', { selector: 'button.pxc-chip' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/botica/pedidos-por-cliente?alcance=por_entregar&campana_ids=8'));
  });

  it('corregir el stock en la hoja Stock cambia el reparto y se recuerda', async () => {
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findByText('OV01-13');
    fireEvent.click(screen.getByRole('tab', { name: 'Stock' }));
    fireEvent.change(screen.getByLabelText('TENGO PARA REPARTIR de Hawas Diva'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Clientes' }));
    const grandeFila = screen.getAllByRole('row').find((f) => within(f).queryByText('Grande'));
    expect(within(grandeFila).getByText('COMPLETO')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('pxc:stock:todas'))).toEqual({ 'p:2': '2' });
  });

  const conGuardado = (guardadas) => async (ruta, opc) => {
    if (ruta.startsWith('/botica/campanas')) return { items: [] };
    if (ruta === '/botica/pedidos-por-cliente/faltante') { guardadas.push(opc.body); return { ok: true, faltante: { ...opc.body } }; }
    return respuesta;
  };

  it('elegir «Esperar» guarda la decisión con las órdenes del cliente; «Devolver» manda el monto', async () => {
    const guardadas = [];
    apiFetch.mockImplementation(conGuardado(guardadas));
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findByText('OV01-13');
    fireEvent.change(screen.getByLabelText('Qué hacer con Hawas Diva de Grande'), { target: { value: 'esperar' } });
    await waitFor(() => expect(guardadas).toHaveLength(1));
    expect(guardadas[0]).toMatchObject({ cliente_clave: 'cel:51943537128', producto_clave: 'p:2', producto: 'Hawas Diva', cantidad: 2, decision: 'esperar', monto: null, pedido_ids: [12, 40] });
    await waitFor(() => expect(screen.getByLabelText('Qué hacer con Hawas Diva de Grande').value).toBe('esperar'));
    fireEvent.change(screen.getByLabelText('Qué hacer con Hawas Ice de Chico'), { target: { value: 'devolver' } });
    await waitFor(() => expect(guardadas).toHaveLength(2));
    expect(guardadas[1]).toMatchObject({ decision: 'devolver', cantidad: 1, monto: 100, pedido_ids: [13] });
  });

  it('«Cambiar por otro» pide el perfume y solo ofrece los que sobran', async () => {
    const guardadas = [];
    apiFetch.mockImplementation(conGuardado(guardadas));
    localStorage.setItem('pxc:stock:todas', JSON.stringify({ 'p:1': '9' }));   // con 9 Ice sobran 4
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findByText('OV01-13');
    fireEvent.change(screen.getByLabelText('Qué hacer con Hawas Diva de Grande'), { target: { value: 'cambiar' } });
    const dlg = await screen.findByRole('dialog', { name: 'Cambiar por otro perfume' });
    expect(guardadas).toHaveLength(0);                                          // aún no se guardó nada
    expect(within(dlg).getByText('Hawas Ice · sobran 4')).toBeTruthy();
    fireEvent.change(within(dlg).getByRole('combobox'), { target: { value: 'p:1' } });
    fireEvent.click(within(dlg).getByText('Guardar cambio'));
    await waitFor(() => expect(guardadas).toHaveLength(1));
    expect(guardadas[0]).toMatchObject({ decision: 'cambiar', reemplazo_product_id: 1, reemplazo: 'Hawas Ice', cantidad: 2 });
    await screen.findByText('por Hawas Ice');
  });

  it('con la tabla de stock: carga lo corregido del servidor y guarda al salir de la celda', async () => {
    const posts = [];
    apiFetch.mockImplementation(async (ruta, opc) => {
      if (ruta.startsWith('/botica/campanas')) return { items: [] };
      if (ruta === '/botica/pedidos-por-cliente/stock') { posts.push(opc.body); return { ok: true }; }
      return { ...respuesta, con_stock: true, seleccion: 'todas', stock_editado: { 'p:2': 2 } };
    });
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findByText('OV01-13');
    fireEvent.click(screen.getByRole('tab', { name: 'Stock' }));
    const celda = screen.getByLabelText('TENGO PARA REPARTIR de Hawas Diva');
    expect(celda.value).toBe('2');                                              // vino del servidor, no del navegador
    fireEvent.change(celda, { target: { value: '5' } });
    expect(posts).toHaveLength(0);                                              // a medio escribir no se guarda
    fireEvent.blur(celda);
    await waitFor(() => expect(posts).toEqual([{ seleccion: 'todas', producto_clave: 'p:2', cantidad: '5' }]));
    expect(localStorage.getItem('pxc:stock:todas')).toBeNull();
    fireEvent.click(screen.getByText('Volver al stock del sistema'));
    await waitFor(() => expect(posts[1]).toEqual({ seleccion: 'todas', todo: true }));
  });

  it('cuando el perfume llega, la decisión se quita sola (y con ella la etiqueta de Órdenes)', async () => {
    const posts = [];
    const decision = { cliente_clave: 'cel:51943537128', producto_clave: 'p:2', producto: 'Hawas Diva', cantidad: 2, decision: 'esperar', contexto: 'por_entregar|monto|todas' };
    apiFetch.mockImplementation(async (ruta, opc) => {
      if (ruta.startsWith('/botica/campanas')) return { items: [] };
      if (ruta.endsWith('/faltante') || ruta.endsWith('/stock')) { posts.push({ ruta, ...opc.body }); return { ok: true }; }
      return { ...respuesta, con_stock: true, seleccion: 'todas', stock_editado: {}, faltantes: [decision] };
    });
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findByText('OV01-13');
    expect(screen.getByLabelText('Qué hacer con Hawas Diva de Grande').value).toBe('esperar');
    fireEvent.click(screen.getByRole('tab', { name: 'Stock' }));
    const celda = screen.getByLabelText('TENGO PARA REPARTIR de Hawas Diva');
    fireEvent.change(celda, { target: { value: '2' } });
    expect(posts.filter((p) => p.ruta.endsWith('/faltante'))).toHaveLength(0);  // a medio teclear no borra nada
    fireEvent.blur(celda);
    await waitFor(() => expect(posts.find((p) => p.ruta.endsWith('/faltante'))).toMatchObject({ cliente_clave: 'cel:51943537128', producto_clave: 'p:2', decision: '' }));
  });

  it('sin la tabla en la instancia no ofrece el selector y lo dice', async () => {
    apiFetch.mockImplementation(async (ruta) => (ruta.startsWith('/botica/campanas') ? { items: [] } : { ...respuesta, con_faltantes: false }));
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findByText('OV01-13');
    expect(screen.queryByLabelText('Qué hacer con Hawas Diva de Grande')).toBeNull();
    expect(screen.getAllByText('SIN DECIDIR').length).toBe(2);
    expect(screen.getByText(/falta activar esa tabla/)).toBeTruthy();
  });

  it('sin pedidos explica qué aparece aquí en vez de pintar una tabla vacía', async () => {
    apiFetch.mockImplementation(async (ruta) => (ruta.startsWith('/botica/campanas') ? { items: [] } : { clientes: [], productos: [], resumen: null, conteo: { por_entregar: 0, entregada: 0, por_pagar: 0 } }));
    render(<PedidosClienteView currentUser={{ role: 'admin' }} />);
    await screen.findByText('No hay pedidos en esta selección.');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('Descargar Excel').closest('button').disabled).toBe(true);
  });
});
