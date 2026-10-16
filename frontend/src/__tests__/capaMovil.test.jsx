// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, within } from '@testing-library/react';

// `setup.js` sustituye ui.jsx entero por stubs para las pruebas de rutas y
// migas. Aquí queremos el módulo de verdad: lo que se prueba ES el componente.
vi.unmock('../components/ui.jsx');

const { ListaMovil, DataTable, Badge } = await import('../components/ui.jsx');
const { barraDelRol, familiaDeRol } = await import('../core/shared.jsx');

// ══════════════════════════════════════════════════════════════════════════
// jsdom no trae matchMedia. `useEsMovil` lo envuelve en try/catch y cae a
// escritorio, que es la caída segura: equivocarse hacia el escritorio deja una
// tabla donde podía haber tarjetas; al revés deja al cajero sin columnas.
// Para probar el camino móvil hay que ponerlo a mano.
// ══════════════════════════════════════════════════════════════════════════
function fingirAncho(px) {
  window.matchMedia = (consulta) => {
    const tope = Number(/max-width:\s*(\d+)px/.exec(consulta)?.[1] ?? 0);
    return {
      matches: px <= tope,
      media: consulta,
      addEventListener() {}, removeEventListener() {},
      addListener() {}, removeListener() {},
    };
  };
}

const FILAS = [
  { id: 1, nombre: 'Paracetamol 500 mg', lab: 'Portugal', stock: 18, precio: 'S/ 0.60', ubicacion: 'A-3', registro: 'EE-02214' },
  { id: 2, nombre: 'Amoxicilina 500 mg', lab: 'Genfar', stock: 0, precio: 'S/ 1.30', ubicacion: '', registro: 'EE-06080' },
];
const COLUMNAS = [
  { key: 'nombre', label: 'Producto' },
  { key: 'lab', label: 'Laboratorio' },
  { key: 'stock', label: 'Stock' },
  { key: 'precio', label: 'Precio' },
  { key: 'ubicacion', label: 'Ubicación' },
  { key: 'registro', label: 'Registro' },
  { key: '_acciones', label: '', render: (r) => <button type="button">Ver {r.id}</button> },
];

describe('ListaMovil: la tabla convertida en tarjetas', () => {
  it('sin configurar nada: título, subtítulo y la cifra, derivados de las columnas', () => {
    const { container } = render(<ListaMovil rows={FILAS} columns={COLUMNAS} />);
    const tarjetas = container.querySelectorAll('.mv-tarjeta');
    expect(tarjetas).toHaveLength(2);

    // Título: primera columna. Subtítulo: la siguiente. Cifra: la última que
    // parece un importe — aquí «precio». Todo sin que la vista declare nada,
    // que es lo que deja usable una tabla que nadie ha mirado todavía.
    expect(within(tarjetas[0]).getByText('Paracetamol 500 mg')).toBeInTheDocument();
    expect(tarjetas[0].querySelector('.mv-sub').textContent).toBe('Portugal');
    expect(tarjetas[0].querySelector('.mv-valor').textContent).toContain('S/ 0.60');
    // Y lo que ya está en la cabecera no se repite abajo como campo.
    expect(within(tarjetas[0]).queryByText('Laboratorio')).not.toBeInTheDocument();
    expect(within(tarjetas[0]).getByText('Ubicación')).toBeInTheDocument();
  });

  it('`tituloCol`, `subCol` y `valorCol` eligen columna, no reescriben su formato', () => {
    // La tarjeta usa el `render` de esa columna: el importe sale con su
    // money() y la fecha con su fmtDate(), sin un segundo sitio donde la misma
    // regla pueda separarse del original.
    const cols = [
      ...COLUMNAS.slice(0, 6),
      { key: 'tot', label: 'Total', render: (r) => `S/ ${(r.stock * 0.6).toFixed(2)}` },
    ];
    const { container } = render(
      <ListaMovil rows={FILAS} columns={cols} movil={{ tituloCol: 'lab', subCol: 'registro', valorCol: 'tot' }} />,
    );
    const primera = container.querySelectorAll('.mv-tarjeta')[0];
    expect(primera.querySelector('.mv-titulo').textContent).toContain('Portugal');
    expect(primera.querySelector('.mv-sub').textContent).toBe('EE-02214');
    expect(primera.querySelector('.mv-valor').textContent).toContain('S/ 10.80');
  });

  it('`bordeCol` toma el tono de la insignia que esa columna ya pintaba', () => {
    // Sin esto habría que declarar el estado dos veces, y entonces se pueden
    // separar: alguien cambia la regla de la insignia y el filo sigue diciendo
    // lo de antes.
    const cols = [
      { key: 'nombre', label: 'Producto' },
      { key: 'estado', label: 'Estado', render: (r) => <Badge type={r.stock === 0 ? 'danger' : 'success'}>{r.stock === 0 ? 'Agotado' : 'Disponible'}</Badge> },
    ];
    const { container } = render(<ListaMovil rows={FILAS} columns={cols} movil={{ bordeCol: 'estado' }} />);
    const [ok, agotado] = container.querySelectorAll('.mv-tarjeta');
    expect(ok.className).toContain('mv-borde-success');
    expect(agotado.className).toContain('mv-borde-danger');
  });

  it('sin `bordeCol`, encuentra la insignia sola entre los campos', () => {
    const cols = [
      { key: 'nombre', label: 'Producto' },
      { key: 'lab', label: 'Laboratorio' },
      { key: 'estado', label: 'Estado', render: (r) => <Badge type={r.stock === 0 ? 'danger' : 'neutral'}>{r.stock}</Badge> },
    ];
    const { container } = render(<ListaMovil rows={FILAS} columns={cols} />);
    const [ok, agotado] = container.querySelectorAll('.mv-tarjeta');
    expect(agotado.className).toContain('mv-borde-danger');
    // `neutral` no pinta filo: un borde gris en cada tarjeta es ruido, no dato.
    expect(ok.className).not.toMatch(/mv-borde-/);
  });

  it('la casilla de marcar va junto al título, no como un campo más', () => {
    const cols = [
      { key: 'sel', label: '', render: () => <input type="checkbox" readOnly /> },
      { key: 'nombre', label: 'Producto' },
    ];
    const { container } = render(<ListaMovil rows={FILAS} columns={cols} />);
    const primera = container.querySelector('.mv-tarjeta');
    expect(primera.querySelector('.mv-cabeza .mv-sel input[type="checkbox"]')).not.toBeNull();
    expect(primera.querySelectorAll('.mv-campo')).toHaveLength(0);
  });

  it('una celda vacía no gasta una línea de la tarjeta', () => {
    const { container } = render(<ListaMovil rows={FILAS} columns={COLUMNAS} camposVisibles={10} />);
    const segunda = container.querySelectorAll('.mv-tarjeta')[1];
    // La Amoxicilina no tiene ubicación. En 390px cada línea tapa otra, y
    // «Ubicación: —» no dice nada que el hueco no diga igual.
    expect(within(segunda).queryByText('Ubicación')).not.toBeInTheDocument();
    expect(within(segunda).getByText('Registro')).toBeInTheDocument();
  });

  it('la columna de acciones no se convierte en un campo más', () => {
    const { container } = render(<ListaMovil rows={FILAS} columns={COLUMNAS} camposVisibles={10} />);
    const primera = container.querySelectorAll('.mv-tarjeta')[0];
    expect(within(primera).getByRole('button', { name: 'Ver 1' })).toBeInTheDocument();
    // Y vive en su propio bloque, no mezclada entre los datos.
    expect(primera.querySelector('.mv-acciones-libres')).not.toBeNull();
    expect(within(primera).queryByText('_acciones')).not.toBeInTheDocument();
  });

  it('reconoce la columna de acciones en los dos idiomas', () => {
    // El sistema mezcla `actions` y `acciones` en las claves. Reconocer solo
    // las españolas dejaba los botones de fila convertidos en un campo sin
    // etiqueta: se veían, pero en medio de los datos y sin sitio para el dedo.
    for (const clave of ['actions', 'acciones', '_acciones', 'acc', 'ver']) {
      const cols = [
        { key: 'nombre', label: 'Producto' },
        { key: clave, label: '', render: () => <button type="button">Ver PDF</button> },
      ];
      const { container, unmount } = render(<ListaMovil rows={FILAS} columns={cols} />);
      const primera = container.querySelector('.mv-tarjeta');
      expect(primera.querySelector('.mv-acciones-libres'), `clave «${clave}»`).not.toBeNull();
      expect(primera.querySelectorAll('.mv-campo'), `clave «${clave}»`).toHaveLength(0);
      unmount();
    }
  });

  it('esconde los campos que sobran tras un botón que dice cuántos son', () => {
    const { container } = render(<ListaMovil rows={FILAS} columns={COLUMNAS} camposVisibles={1} />);
    const primera = container.querySelectorAll('.mv-tarjeta')[0];
    expect(primera.querySelectorAll('.mv-campo')).toHaveLength(1);
    expect(within(primera).getByRole('button', { name: /Ver 2 datos más/ })).toBeInTheDocument();
  });

  it('con `movil`, el importe y el estado mandan sobre la derivación automática', () => {
    const { container } = render(
      <ListaMovil
        rows={FILAS}
        columns={COLUMNAS}
        movil={{
          titulo: (r) => r.nombre,
          valor: (r) => String(r.stock),
          valorTono: (r) => (r.stock === 0 ? 'danger' : 'neutral'),
          borde: (r) => (r.stock === 0 ? 'danger' : null),
        }}
      />,
    );
    const [primera, segunda] = container.querySelectorAll('.mv-tarjeta');
    expect(segunda.className).toContain('mv-borde-danger');
    expect(segunda.querySelector('.mv-valor').className).toContain('mv-tono-danger');
    expect(primera.className).not.toContain('mv-borde-danger');
  });

  it('sin filas dice por qué, en vez de dejar un hueco', () => {
    render(<ListaMovil rows={[]} columns={COLUMNAS} vacio="Todavía no hay compras registradas" />);
    expect(screen.getByText('Todavía no hay compras registradas')).toBeInTheDocument();
  });
});

describe('DataTable elige tabla o tarjetas según el ancho', () => {
  const original = window.matchMedia;
  afterEach(() => { window.matchMedia = original; });

  it('en escritorio sirve una tabla', () => {
    fingirAncho(1280);
    const { container } = render(<DataTable rows={FILAS} columns={COLUMNAS} searchable={false} />);
    expect(container.querySelector('table.std-table')).not.toBeNull();
    expect(container.querySelector('.mv-tarjeta')).toBeNull();
  });

  it('en 390px sirve tarjetas y NO pinta la tabla', () => {
    fingirAncho(390);
    const { container } = render(<DataTable rows={FILAS} columns={COLUMNAS} searchable={false} />);
    // No es solo que la tabla esté escondida: es que no existe. Pintar las dos
    // para ocultar una duplica el DOM de cada pantalla con datos.
    expect(container.querySelector('table.std-table')).toBeNull();
    expect(container.querySelectorAll('.mv-tarjeta')).toHaveLength(2);
    expect(container.querySelector('.table-card').className).toContain('mv-en-tarjetas');
  });

  it('`sinTarjetas` deja la tabla donde la rejilla ES el dato', () => {
    fingirAncho(390);
    const { container } = render(<DataTable rows={FILAS} columns={COLUMNAS} searchable={false} sinTarjetas />);
    expect(container.querySelector('table.std-table')).not.toBeNull();
  });
});

describe('la barra inferior se elige por rol', () => {
  const MENU_COMPLETO = [
    'dashboard', 'pos', 'cash', 'inventory', 'customers', 'sales',
    'purchases', 'digemid', 'catalog', 'reports', 'hc_dia', 'hc_recetas',
  ].map(id => ({ id }));

  it('reconoce el rol aunque venga con tildes y mayúsculas', () => {
    expect(familiaDeRol('Químico Farmacéutico')).toBe('quimico');
    expect(familiaDeRol('CAJERO')).toBe('cajero');
    expect(familiaDeRol('Administrador')).toBe('admin');
    expect(familiaDeRol('')).toBe(null);
  });

  it('un cajero recibe lo que usa de pie, no «Tutoriales»', () => {
    const barra = barraDelRol('Cajero', MENU_COMPLETO);
    expect(barra).toEqual(['pos', 'cash', 'inventory', 'customers']);
    expect(barra).not.toContain('tutorials');
  });

  it('el gerente ve el negocio, no la caja', () => {
    expect(barraDelRol('Administrador', MENU_COMPLETO))
      .toEqual(['dashboard', 'sales', 'inventory', 'purchases']);
  });

  it('NUNCA devuelve más de cuatro: el quinto puesto es «Más»', () => {
    // Que «Más» quepa sin desplazar la barra es justo lo que hoy no pasa: con
    // seis fijos más «Más», el acceso a los otros 87 módulos queda fuera de
    // pantalla hasta que alguien descubre que la barra se arrastra.
    for (const rol of ['Cajero', 'Administrador', 'Almacén', 'Médico', 'lo que sea']) {
      expect(barraDelRol(rol, MENU_COMPLETO).length).toBeLessThanOrEqual(4);
    }
  });

  it('no ofrece lo que ese rol no tiene en su menú', () => {
    // `filteredNavItems` ya viene filtrado por permisos y por microapps
    // instaladas, así que basta con preferir de ahí: un cajero sin Compras no
    // ve Compras aquí sin escribir una sola regla para ello.
    const soloCaja = [{ id: 'pos' }, { id: 'cash' }];
    const barra = barraDelRol('Administrador', soloCaja);
    expect(barra).toEqual(['pos', 'cash']);
    expect(barra).not.toContain('purchases');
  });

  it('con un menú raro, completa con lo que haya antes que quedarse vacía', () => {
    const raro = [{ id: 'lavanderia' }, { id: 'zona_360' }, { id: 'manuales' }];
    expect(barraDelRol('Rol inventado', raro)).toEqual(['lavanderia', 'zona_360', 'manuales']);
  });

  it('sin rol y sin menú no revienta: devuelve una lista vacía', () => {
    expect(barraDelRol(undefined, undefined)).toEqual([]);
    expect(barraDelRol(null, [])).toEqual([]);
  });
});

// ══════════════════════════════════════════════════════════════════════════
// La conversión automática deja cualquier tabla usable, pero «usable» no es
// «diseñada»: sin decir qué columna es el título y cuál la cifra, la tarjeta
// adivina, y adivinar en una pantalla de cobro es justo lo que no se quiere.
// Esta prueba exige que cada tabla del sistema lleve la suya escrita.
// ══════════════════════════════════════════════════════════════════════════
describe('ninguna tabla se queda sin su diseño móvil', () => {
  it('cada <DataTable> declara su `movil`', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    // vitest corre desde la raíz del frontend; `import.meta.url` aquí no
    // resuelve a una ruta del disco utilizable.
    const raiz = join(process.cwd(), 'src');

    const ficheros = [];
    const recorrer = (dir) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) { if (e !== '__tests__' && e !== 'node_modules') recorrer(p); }
        else if (/\.jsx?$/.test(e)) ficheros.push(p);
      }
    };
    recorrer(raiz);

    const sinDiseno = [];
    let total = 0;
    for (const f of ficheros) {
      const txt = readFileSync(f, 'utf8');
      if (!txt.includes('<DataTable')) continue;
      // Se recorre la etiqueta de apertura contando llaves: los `columns` traen
      // JSX dentro y un `>` suelto cortaría por donde no es.
      for (let i = txt.indexOf('<DataTable'); i !== -1; i = txt.indexOf('<DataTable', i + 1)) {
        total++;
        let prof = 0, k = i, fin = txt.length;
        while (k < txt.length) {
          const c = txt[k];
          if (c === '{') prof++;
          else if (c === '}') prof--;
          else if (c === '>' && prof === 0) { fin = k + 1; break; }
          k++;
        }
        if (!/movil=\{/.test(txt.slice(i, fin))) {
          sinDiseno.push(`${f.split('/src/')[1]}:${txt.slice(0, i).split('\n').length}`);
        }
      }
    }

    expect(total).toBeGreaterThan(50);
    expect(sinDiseno, `tablas sin movil: ${sinDiseno.join(', ')}`).toEqual([]);
  });
});
