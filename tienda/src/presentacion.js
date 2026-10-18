// Lista blanca defensiva: la API y la vista usan las mismas opciones.
export function disenoTienda(datos = {}) {
  const d = datos && typeof datos === 'object' ? datos : {};
  const opcion = (k, valores, defecto) => valores.includes(d[k]) ? d[k] : defecto;
  return {
    inicio_estilo: opcion('inicio_estilo', ['editorial', 'esencial'], 'editorial'),
    carrusel_limite: opcion('carrusel_limite', [3, 6, 9], 6),
    ciudad_activa: d.ciudad_activa !== false,
    ciudad_animada: d.ciudad_animada !== false,
    ciudad_ficha: d.ciudad_ficha !== false,
    ciudad_titulo: typeof d.ciudad_titulo === 'string' ? d.ciudad_titulo.slice(0, 100) : 'Una esencia, otra historia',
    ciudad_resena: typeof d.ciudad_resena === 'string' ? d.ciudad_resena.slice(0, 600) : 'Un recorrido por nuestra colección de perfumería árabe. Encuentra tu próxima fragancia y conoce sus detalles antes de elegir.',
    catalogo_densidad: opcion('catalogo_densidad', ['compacta', 'amplia'], 'compacta'),
    catalogo_columnas: opcion('catalogo_columnas', [3, 4], 4),
    catalogo_por_pagina: opcion('catalogo_por_pagina', [8, 12, 24], 12),
    catalogo_detalles: d.catalogo_detalles !== false,
    animaciones: d.animaciones !== false,
  };
}

export function perfumesPortada(todos, destacados = [], limite = 6) {
  const orden = new Map(destacados.map((d, i) => [Number(d.id), i]));
  return todos.filter((p) => p.img).sort((a, b) =>
    (b.stock > 0) - (a.stock > 0)
    || (orden.get(a.id) ?? (a.destacado ? orden.size : Infinity)) - (orden.get(b.id) ?? (b.destacado ? orden.size : Infinity))
    || a.nombre.localeCompare(b.nombre, 'es')
  ).slice(0, limite);
}

export function paginaCatalogo(todos, estado, porPagina) {
  const normalizar = (texto) => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const busca = normalizar(estado.f).trim();
  const filtrados = todos.filter((p) => (!estado.g || String(p.cat) === String(estado.g))
    && (!busca || normalizar(`${p.nombre} ${p.marca || ''} ${p.familia || ''}`).includes(busca)));
  const precio = (p) => p.oferta ?? p.precio;
  if (estado.o === 'precio_asc') filtrados.sort((a, b) => precio(a) - precio(b));
  else if (estado.o === 'precio_desc') filtrados.sort((a, b) => precio(b) - precio(a));
  else if (estado.o === 'nombre') filtrados.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const paginas = Math.max(1, Math.ceil(filtrados.length / porPagina));
  const pagina = Math.max(1, Math.min(paginas, Number.parseInt(estado.pagina, 10) || 1));
  return { items: filtrados.slice((pagina - 1) * porPagina, pagina * porPagina), total: filtrados.length, pagina, paginas };
}
