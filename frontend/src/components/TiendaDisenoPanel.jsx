import React from 'react';
import { Field } from '../core/shared.jsx';
import '../styles/tienda-diseno.css';

export default function TiendaDisenoPanel({ value = {}, onChange }) {
  const d = {
    inicio_estilo: 'editorial', carrusel_limite: 6, ciudad_activa: true, ciudad_animada: true, ciudad_ficha: true,
    ciudad_titulo: 'Una esencia, otra historia',
    ciudad_resena: 'Un recorrido por nuestra colección de perfumería árabe. Encuentra tu próxima fragancia y conoce sus detalles antes de elegir.',
    catalogo_densidad: 'compacta', catalogo_columnas: 4, catalogo_por_pagina: 12,
    catalogo_detalles: true, animaciones: true, ...value,
  };
  const cambiar = (clave, valor) => onChange({ ...d, [clave]: valor });
  const selector = (clave, label, opciones, numerico = false) => (
    <Field label={label}>
      <select aria-label={label} value={d[clave]} onChange={(e) => cambiar(clave, numerico ? Number(e.target.value) : e.target.value)}>
        {opciones.map(([v, texto]) => <option key={v} value={v}>{texto}</option>)}
      </select>
    </Field>
  );

  return <section className="tienda-diseno-panel" aria-labelledby="tienda-diseno-titulo">
    <div>
      <h3 id="tienda-diseno-titulo">Diseño de la tienda</h3>
      <p className="muted">El inicio conserva «Elige tu marca» y presenta una selección. Los perfumes completos viven en Catálogo, sin listas interminables en la portada.</p>
    </div>
    <div className="tienda-diseno-grid">
      {selector('inicio_estilo', 'Presentación del inicio', [['editorial', 'Editorial · selección de perfumes'], ['esencial', 'Esencial · un perfume protagonista']])}
      {selector('carrusel_limite', 'Máximo de perfumes de portada', [[3, '3 perfumes'], [6, '6 perfumes'], [9, '9 perfumes']], true)}
      {selector('catalogo_densidad', 'Espacio entre productos', [['compacta', 'Compacto'], ['amplia', 'Amplio']])}
      {selector('catalogo_columnas', 'Columnas en escritorio', [[3, '3 columnas'], [4, '4 columnas']], true)}
      {selector('catalogo_por_pagina', 'Perfumes por página', [[8, '8 perfumes'], [12, '12 perfumes'], [24, '24 perfumes']], true)}
    </div>
    <div className="tienda-diseno-opciones">
      {[['ciudad_activa', 'Mostrar la ciudad árabe y la reseña en el inicio'], ['ciudad_ficha', 'Mostrar la ciudad árabe en la ficha de cada perfume'], ['ciudad_animada', 'Animar la ciudad árabe (recorrido al bajar)'], ['catalogo_detalles', 'Mostrar concentración y tamaño en las tarjetas'], ['animaciones', 'Activar movimiento de portada y ciudad']].map(([clave, texto]) =>
        <label key={clave}><input type="checkbox" checked={d[clave]} onChange={(e) => cambiar(clave, e.target.checked)} />{texto}</label>
      )}
    </div>
    <Field label="Título de la reseña de marca">
      <input aria-label="Título de la reseña de marca" value={d.ciudad_titulo} maxLength={100} onChange={(e) => cambiar('ciudad_titulo', e.target.value)} />
    </Field>
    <Field label="Reseña de marca sobre la ciudad (hasta 600 caracteres)">
      <textarea aria-label="Reseña de marca" rows={4} value={d.ciudad_resena} maxLength={600} onChange={(e) => cambiar('ciudad_resena', e.target.value)} />
    </Field>
    <p className="muted">La ciudad presenta hasta tres perfumes con foto. Se priorizan los destacados que seleccionas abajo. El movimiento reducido del dispositivo siempre se respeta. Guarda los cambios y recarga la tienda pública para verlos.</p>
  </section>;
}
