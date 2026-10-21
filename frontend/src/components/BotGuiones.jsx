// ═══════════════════════════════════════════════════════════════════════════
// GUIONES DEL BOT (Tienda → WhatsApp → Bot · Import King)
//
// Un guion es una conversación que arma el dueño paso a paso —texto, foto o
// video con su pie— y que el bot manda tal cual, en orden. El primero es
// «Evidencia» (opción 6 del menú): fotos y videos de productos y de entregas
// reales para mostrar que el negocio es confiable. Aquí se listan los guiones,
// se edita cada uno (pasos ordenables, subida de fotos y videos, etiqueta del
// menú, activo) y se prueba lo que mandaría sin enviar nada.
//
// Variaciones (21-10): cada paso de texto y cada pie puede llevar hasta 3 redacciones
// alternativas además de la principal. El bot elige una distinta para cada cliente y no
// repite la última que ya le mandó: mandar el mismo texto a muchos números seguidos
// parece un envío automático. «Probar» enseña la principal o la variación que se elija.
//
// API (grupo admin botica/whatsapp): GET /bot/guiones · PUT /bot/guiones/{clave}
// · PUT …/activo · POST …/fotos (multipart) · DELETE …/fotos · GET …/fotos/{archivo}
// · POST …/probar {pasos?, desde?, variante?}. Backend: App\Support\Botica\Bot\Guion.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, asArray, Badge, Button, Field, Modal, fetchApiBlob } from '../core/shared.jsx';

export const MAX_PASOS = 15;
export const MEDIOS_POR_ENVIO = 8;
export const MAX_ETIQUETA = 24;
export const MAX_VARIANTES = 3;
export const MAX_TEXTO = 1000;
const TIPO_ETQ = { texto: 'Texto', foto: 'Foto', video: 'Video' };
const ACEPTA = { foto: 'image/jpeg,image/png,image/webp', video: 'video/mp4' };

/** Mueve el paso `i` una posición (`dir` = -1 arriba, +1 abajo). Devuelve un arreglo nuevo. */
export function moverPaso(pasos, i, dir) {
  const j = i + dir;
  if (i < 0 || j < 0 || i >= pasos.length || j >= pasos.length) return pasos;
  const out = pasos.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Cuántos pasos de cada tipo y en cuántas tandas salen (8 fotos/videos por tanda). */
export function resumenPasos(pasos) {
  const r = { pasos: pasos.length, textos: 0, fotos: 0, videos: 0, tandas: 1 };
  for (const p of pasos) { if (p.tipo === 'foto') r.fotos += 1; else if (p.tipo === 'video') r.videos += 1; else r.textos += 1; }
  r.tandas = Math.max(1, Math.ceil((r.fotos + r.videos) / MEDIOS_POR_ENVIO));
  return r;
}

/** Las variaciones de un paso (arreglo de cadenas; vacío si no tiene). */
export const variantesDe = (p) => (Array.isArray(p?.variantes) ? p.variantes : []);

/** El paso con una variación más (vacía), o el mismo si ya tiene el máximo. No toca el original. */
export function conVariante(p) {
  const v = variantesDe(p);
  return v.length >= MAX_VARIANTES ? p : { ...p, variantes: [...v, ''] };
}

/** El paso con el texto de la variación `j` cambiado. */
export function ponVariante(p, j, texto) {
  const v = variantesDe(p);
  if (j < 0 || j >= v.length) return p;
  return { ...p, variantes: v.map((x, k) => (k === j ? texto : x)) };
}

/** El paso sin la variación `j`. */
export function sinVariante(p, j) {
  const v = variantesDe(p);
  if (j < 0 || j >= v.length) return p;
  return { ...p, variantes: v.filter((_, k) => k !== j) };
}

/** Cuerpo de un paso tal como lo guarda el backend (las variaciones solo viajan si hay). */
export function pasoCuerpo(p) {
  const v = variantesDe(p);
  const base = p.tipo === 'texto' ? { tipo: 'texto', texto: p.texto || '' } : { tipo: p.tipo, pie: p.pie || '', imagen: p.imagen };
  return v.length ? { ...base, variantes: v } : base;
}

/** Lo que impide guardar, o '' si todo está bien (la misma regla que el backend, para avisar antes). */
export function faltaDe(guion) {
  if (!String(guion.etiqueta_menu || '').trim()) return 'Escribe la etiqueta del menú.';
  if (String(guion.etiqueta_menu).trim().length > MAX_ETIQUETA) return `La etiqueta del menú pasa de ${MAX_ETIQUETA} caracteres.`;
  const pos = Number(guion.posicion_menu);
  if (!Number.isInteger(pos) || pos < 1 || pos > 9) return 'La posición en el menú va de 1 a 9.';
  if (guion.pasos.length > MAX_PASOS) return `Un guion tiene como máximo ${MAX_PASOS} pasos.`;
  for (let i = 0; i < guion.pasos.length; i++) {
    const p = guion.pasos[i];
    if (p.tipo === 'texto' && !String(p.texto || '').trim()) return `El paso ${i + 1} es de texto y está vacío.`;
    if (p.tipo !== 'texto' && !p.imagen?.ruta) return `Al paso ${i + 1} le falta ${p.tipo === 'video' ? 'el video' : 'la foto'}.`;
    const vars = variantesDe(p);
    if (vars.length) {
      if (vars.length > MAX_VARIANTES) return `El paso ${i + 1} tiene más de ${MAX_VARIANTES} variaciones (el máximo es ${MAX_VARIANTES}).`;
      const principal = p.tipo === 'texto' ? p.texto : p.pie;
      if (!String(principal || '').trim()) return `Escribe primero ${p.tipo === 'texto' ? 'el texto' : 'el pie'} del paso ${i + 1}: las variaciones son redacciones alternativas de ese texto.`;
      const norm = (t) => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();
      const vistas = [norm(principal)];
      for (let j = 0; j < vars.length; j++) {
        if (!String(vars[j] || '').trim()) return `La variación ${j + 1} del paso ${i + 1} está vacía.`;
        if (String(vars[j]).trim().length > MAX_TEXTO) return `La variación ${j + 1} del paso ${i + 1} pasa de ${MAX_TEXTO} caracteres.`;
        if (vistas.includes(norm(vars[j]))) return `La variación ${j + 1} del paso ${i + 1} repite otra redacción del mismo paso.`;
        vistas.push(norm(vars[j]));
      }
    }
  }
  if (guion.activo && !guion.pasos.length) return 'Para activar el guion agrega al menos un paso.';
  return '';
}

const urlMedio = (clave, imagen) => (imagen?.url ? imagen.url : imagen?.ruta ? `/botica/whatsapp/bot/guiones/${clave}/fotos/${encodeURIComponent(String(imagen.ruta).split('/').pop())}` : null);
const clonar = (o) => JSON.parse(JSON.stringify(o));
let idLocal = 0;
const conId = (p) => ({ ...p, _id: ++idLocal });

// ── Lista de guiones (tarjeta dentro de la pestaña Bot) ──────────────────────
export default function BotGuiones({ aviso, dialog, Interruptor, abierta, onToggle }) {
  const [datos, setDatos] = useState(null);     // { items, limites, disponible }
  const [error, setError] = useState('');
  const [editando, setEditando] = useState(null);   // clave del guion abierto en el editor
  const [cambiando, setCambiando] = useState('');

  const cargar = useCallback(async () => {
    try { setDatos(await apiFetch('/botica/whatsapp/bot/guiones')); setError(''); }
    catch (e) { setError(e.message || 'No se pudieron leer los guiones.'); }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const activar = async (g, on) => {
    setCambiando(g.clave);
    try {
      const r = await apiFetch(`/botica/whatsapp/bot/guiones/${g.clave}/activo`, { method: 'PUT', body: { activo: on } });
      setDatos((d) => ({ ...d, items: asArray(d?.items).map((x) => (x.clave === g.clave ? r.guion : x)) }));
      aviso(on ? `«${g.titulo}» quedó activo: aparece en el menú del bot.` : `«${g.titulo}» quedó apagado.`, 'success');
    } catch (e) { aviso(e.message || 'No se pudo cambiar el guion.', 'danger'); }
    finally { setCambiando(''); }
  };

  const items = asArray(datos?.items);
  const idCuerpo = 'bk-guiones';
  const activos = items.filter((g) => g.activo).length;

  return (
    <article className={`bk-card${abierta ? ' abierta' : ''}`}>
      <button type="button" className="bk-card-cab" aria-expanded={abierta} aria-controls={idCuerpo} onClick={onToggle}>
        <span className="bk-flecha" aria-hidden="true" />
        <span className="bk-card-titulo">
          <b>Guiones</b>
          <small className="muted">Conversaciones armadas por ti: texto, fotos y videos que el bot manda en orden</small>
        </span>
        <span className="bk-card-marcas">
          {datos && <Badge type={activos ? 'success' : 'neutral'}>{activos ? `${activos} activo${activos > 1 ? 's' : ''}` : 'Ninguno activo'}</Badge>}
        </span>
      </button>

      {abierta && (
        <div className="bk-card-cuerpo" id={idCuerpo}>
          {error && <p className="bk-falta">{error}</p>}
          {!datos && !error && <p className="muted">Cargando…</p>}
          {datos && datos.disponible === false && <p className="bk-falta">Los guiones todavía no están instalados en esta instalación (falta la migración).</p>}
          {datos && (
            <ul className="gu-lista">
              {items.map((g) => {
                const r = g.resumen || resumenPasos(g.pasos || []);
                return (
                  <li key={g.clave} className="gu-item">
                    <div className="gu-item-texto">
                      <b>{g.titulo}</b>
                      {g.descripcion && <small className="muted">{g.descripcion}</small>}
                      <span className="gu-item-marcas">
                        <Badge type={g.activo ? 'success' : 'neutral'}>{g.activo ? 'Activo' : 'Apagado'}</Badge>
                        <Badge type="neutral">{`Menú ${g.posicion_menu}: ${g.etiqueta_menu}`}</Badge>
                        <Badge type={r.pasos ? 'info' : 'warning'}>{r.pasos ? `${r.pasos} pasos · ${r.fotos} fotos · ${r.videos} videos` : 'Sin pasos'}</Badge>
                      </span>
                    </div>
                    <div className="gu-item-acciones">
                      <Button size="sm" onClick={() => setEditando(g.clave)} disabled={datos.disponible === false}>{g.guardado ? 'Editar' : 'Armar'}</Button>
                      <Button size="sm" variant={g.activo ? 'ghost' : 'primary'} onClick={() => activar(g, !g.activo)} disabled={cambiando === g.clave || (!g.activo && !r.pasos)}>
                        {cambiando === g.clave ? '…' : g.activo ? 'Apagar' : 'Activar'}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted gu-ayuda">
            Hasta {MAX_PASOS} pasos por guion. El bot manda hasta {MEDIOS_POR_ENVIO} fotos o videos por tanda; si hay más, pregunta «¿Quieres ver más?» y sigue cuando el cliente responde <b>más</b>.
            Lo que escribas sale tal cual (tus cifras valen), salvo «pago confirmado» y el voseo, que no se aceptan.
          </p>
        </div>
      )}

      {editando && datos && (
        <EditorGuion
          guion={items.find((g) => g.clave === editando)}
          limites={datos.limites || {}}
          Interruptor={Interruptor}
          aviso={aviso}
          dialog={dialog}
          onCerrar={() => setEditando(null)}
          onGuardado={(g) => { setDatos((d) => ({ ...d, items: asArray(d?.items).map((x) => (x.clave === g.clave ? g : x)) })); setEditando(null); }}
        />
      )}
    </article>
  );
}

// ── Editor de un guion (modal) ──────────────────────────────────────────────
function EditorGuion({ guion, limites, Interruptor, aviso, dialog, onCerrar, onGuardado }) {
  const [b, setB] = useState(() => ({ ...clonar(guion), pasos: asArray(guion.pasos).map(conId) }));
  const [guardando, setGuardando] = useState(false);
  const [probando, setProbando] = useState(false);
  const [prueba, setPrueba] = useState(null);     // respuesta de /probar (con `variante`: la redacción que se muestra)
  const subidasRef = useRef(new Set());            // rutas subidas en esta sesión y aún no guardadas
  const originales = useRef(new Set(asArray(guion.pasos).map((p) => p.imagen?.ruta).filter(Boolean)));

  const set = (k, v) => setB((x) => ({ ...x, [k]: v }));
  const setPaso = (id, cambios) => setB((x) => ({ ...x, pasos: x.pasos.map((p) => (p._id === id ? { ...p, ...cambios } : p)) }));
  const agregar = (tipo) => {
    if (b.pasos.length >= MAX_PASOS) { aviso(`Un guion tiene como máximo ${MAX_PASOS} pasos.`, 'warning'); return; }
    setB((x) => ({ ...x, pasos: [...x.pasos, conId(tipo === 'texto' ? { tipo, texto: '' } : { tipo, pie: '', imagen: null })] }));
  };
  const mover = (i, dir) => setB((x) => ({ ...x, pasos: moverPaso(x.pasos, i, dir) }));
  const quitar = async (p) => {
    if (p.tipo !== 'texto' && p.imagen?.ruta) {
      const ok = await dialog.confirm({ title: `¿Quitar ${p.tipo === 'video' ? 'el video' : 'la foto'}?`, text: 'El paso sale del guion. El archivo se borra al guardar si ningún otro paso lo usa.', danger: true, confirmText: 'Quitar' });
      if (!ok) return;
      // Subida en esta sesión y sin guardar: se borra ya, para no dejar huérfanos en el almacén.
      if (subidasRef.current.has(p.imagen.ruta) && !originales.current.has(p.imagen.ruta)) {
        apiFetch(`/botica/whatsapp/bot/guiones/${b.clave}/fotos`, { method: 'DELETE', body: { ruta: p.imagen.ruta } }).catch(() => {});
        subidasRef.current.delete(p.imagen.ruta);
      }
    } else if (p.tipo === 'texto' && String(p.texto || '').trim()) {
      const ok = await dialog.confirm({ title: '¿Quitar este texto?', text: 'El paso sale del guion.', danger: true, confirmText: 'Quitar' });
      if (!ok) return;
    }
    setB((x) => ({ ...x, pasos: x.pasos.filter((q) => q._id !== p._id) }));
  };

  const subir = async (p, archivo) => {
    if (!archivo) return;
    const topeMb = p.tipo === 'video' ? (limites.video_mb || 16) : (limites.foto_mb || 5);
    if (archivo.size > topeMb * 1048576) { aviso(`${p.tipo === 'video' ? 'El video' : 'La foto'} pasa de ${topeMb} MB.`, 'warning'); return; }
    setPaso(p._id, { subiendo: true });
    try {
      const fd = new FormData();
      fd.append('archivo', archivo, archivo.name);
      const r = await apiFetch(`/botica/whatsapp/bot/guiones/${b.clave}/fotos`, { method: 'POST', body: fd });
      const esVideo = r.imagen?.mime === 'video/mp4';
      subidasRef.current.add(r.imagen.ruta);
      setPaso(p._id, { imagen: r.imagen, subiendo: false, tipo: esVideo ? 'video' : 'foto' });
      if (esVideo !== (p.tipo === 'video')) aviso(esVideo ? 'El archivo es un video: el paso pasa a ser de video.' : 'El archivo es una foto: el paso pasa a ser de foto.', 'warning');
    } catch (e) {
      setPaso(p._id, { subiendo: false });
      aviso(e.message || 'No se pudo subir el archivo.', 'danger');
    }
  };

  const cuerpo = () => ({
    titulo: b.titulo, etiqueta_menu: b.etiqueta_menu, posicion_menu: Number(b.posicion_menu) || 6, activo: !!b.activo,
    pasos: b.pasos.map(pasoCuerpo),
  });

  // `variante`: 0 = la principal de cada paso; 1–3 = esa variación (el paso que no la tiene sale con su principal).
  const probar = async (variante = 0) => {
    const falta = faltaDe({ ...b, activo: false });
    if (falta) { aviso(falta, 'warning'); return; }
    setProbando(true);
    try { setPrueba(await apiFetch(`/botica/whatsapp/bot/guiones/${b.clave}/probar`, { method: 'POST', body: { pasos: cuerpo().pasos, variante } })); }
    catch (e) { aviso(e.message || 'No se pudo probar.', 'danger'); }
    finally { setProbando(false); }
  };

  const quitarVariacion = async (p, j) => {
    if (String(variantesDe(p)[j] || '').trim()) {
      const ok = await dialog.confirm({ title: `¿Quitar la variación ${j + 1}?`, text: 'Se borra esta redacción alternativa del paso.', danger: true, confirmText: 'Quitar' });
      if (!ok) return;
    }
    setB((x) => ({ ...x, pasos: x.pasos.map((q) => (q._id === p._id ? sinVariante(q, j) : q)) }));
  };

  const guardar = async () => {
    const falta = faltaDe(b);
    if (falta) { aviso(falta, 'warning'); return; }
    setGuardando(true);
    try {
      const r = await apiFetch(`/botica/whatsapp/bot/guiones/${b.clave}`, { method: 'PUT', body: cuerpo() });
      subidasRef.current.clear();
      aviso(`«${r.guion.titulo}» guardado${r.guion.activo ? ' y activo' : ''}.`, 'success');
      onGuardado(r.guion);
    } catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
    finally { setGuardando(false); }
  };

  const cerrar = async () => {
    const sucio = JSON.stringify(cuerpo()) !== JSON.stringify({ titulo: guion.titulo, etiqueta_menu: guion.etiqueta_menu, posicion_menu: guion.posicion_menu, activo: !!guion.activo,
      pasos: asArray(guion.pasos).map(pasoCuerpo) });
    if (sucio) {
      const ok = await dialog.confirm({ title: '¿Salir sin guardar?', text: 'Los cambios de este guion se perderán.', danger: true, confirmText: 'Salir' });
      if (!ok) return;
    }
    onCerrar();
  };

  const r = resumenPasos(b.pasos);
  const etq = String(b.etiqueta_menu || '');

  return (
    <Modal open width="lg" title={`Guion: ${guion.titulo}`} onClose={cerrar} className="gu-modal"
      footer={(
        <div className="gu-pie">
          <span className="muted">{`${r.pasos} de ${MAX_PASOS} pasos · ${r.fotos} fotos · ${r.videos} videos · ${r.tandas} tanda${r.tandas > 1 ? 's' : ''}`}</span>
          <div className="gu-pie-botones">
            <Button onClick={() => probar(0)} disabled={probando || guardando || !b.pasos.length}>{probando ? 'Probando…' : 'Probar'}</Button>
            <Button onClick={cerrar} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
          </div>
        </div>
      )}>
      <div className="gu-editor">
        <div className="bk-campos">
          <Field label="Título"><input value={b.titulo || ''} maxLength={80} onChange={(e) => set('titulo', e.target.value)} /></Field>
          <Field label="Etiqueta en el menú" hint={`${etq.length}/${MAX_ETIQUETA}: así se ve la opción en WhatsApp.`} error={etq.length > MAX_ETIQUETA ? `Pasa de ${MAX_ETIQUETA} caracteres.` : ''}>
            <input value={etq} maxLength={MAX_ETIQUETA + 10} onChange={(e) => set('etiqueta_menu', e.target.value)} />
          </Field>
          <Field label="Posición en el menú" hint="6 = después de las cinco opciones de siempre."><input type="number" min={1} max={9} inputMode="numeric" value={b.posicion_menu ?? 6} onChange={(e) => set('posicion_menu', e.target.value === '' ? '' : Number(e.target.value))} /></Field>
          <div className="bk-ancho">
            <Interruptor on={b.activo} onChange={(v) => set('activo', v)} titulo="Guion activo">Activo, aparece en el menú del bot y responde a «¿son confiables?», «fotos de entregas»…</Interruptor>
          </div>
        </div>

        <h4 className="gu-h">Pasos <small className="muted">en el orden en que los manda el bot</small></h4>
        {b.pasos.length === 0 && <p className="muted gu-vacio">Todavía no hay pasos. Agrega un texto, una foto o un video.</p>}
        <ol className="gu-pasos">
          {b.pasos.map((p, i) => (
            <li key={p._id} className={`gu-paso${p.tipo === 'texto' ? '' : ' medio'}`}>
              <div className="gu-paso-cab">
                <b>{`Paso ${i + 1} · ${TIPO_ETQ[p.tipo] || p.tipo}`}</b>
                <span className="gu-paso-botones">
                  <button type="button" className="gu-ico" title="Subir" aria-label={`Subir el paso ${i + 1}`} disabled={i === 0} onClick={() => mover(i, -1)}>↑</button>
                  <button type="button" className="gu-ico" title="Bajar" aria-label={`Bajar el paso ${i + 1}`} disabled={i === b.pasos.length - 1} onClick={() => mover(i, 1)}>↓</button>
                  <button type="button" className="gu-ico peligro" title="Quitar" aria-label={`Quitar el paso ${i + 1}`} onClick={() => quitar(p)}>✕</button>
                </span>
              </div>
              {p.tipo === 'texto' ? (
                <>
                  <textarea rows={3} value={p.texto || ''} maxLength={limites.texto || MAX_TEXTO} placeholder="Lo que dice el bot en este paso…" aria-label={`Texto del paso ${i + 1}`} onChange={(e) => setPaso(p._id, { texto: e.target.value })} />
                  <Variaciones paso={p} n={i + 1} tope={limites.texto || MAX_TEXTO} onCambiar={(j, t) => setPaso(p._id, ponVariante(p, j, t))} onAgregar={() => setPaso(p._id, conVariante(p))} onQuitar={(j) => quitarVariacion(p, j)} />
                </>
              ) : (
                <div className="gu-medio">
                  <div className="gu-medio-vista">
                    {p.imagen?.ruta
                      ? <MedioVista clave={b.clave} imagen={p.imagen} tipo={p.tipo} />
                      : (
                        <label className={`gu-subir${p.subiendo ? ' off' : ''}`}>
                          <input type="file" accept={ACEPTA[p.tipo]} disabled={p.subiendo} onChange={(e) => { subir(p, e.target.files?.[0]); e.target.value = ''; }} />
                          <span>{p.subiendo ? 'Subiendo…' : p.tipo === 'video' ? 'Elegir video (mp4, hasta 16 MB)' : 'Elegir foto (JPEG, PNG o WebP, hasta 5 MB)'}</span>
                        </label>
                      )}
                    {p.imagen?.ruta && (
                      <label className={`gu-cambiar${p.subiendo ? ' off' : ''}`}>
                        <input type="file" accept={ACEPTA[p.tipo]} disabled={p.subiendo} onChange={(e) => { subir(p, e.target.files?.[0]); e.target.value = ''; }} />
                        <span>{p.subiendo ? 'Subiendo…' : 'Cambiar archivo'}</span>
                      </label>
                    )}
                  </div>
                  <div className="gu-pie-campo">
                    <Field label="Pie (texto debajo de la foto o el video)">
                      <textarea rows={2} value={p.pie || ''} maxLength={limites.texto || MAX_TEXTO} placeholder="Opcional: qué se ve aquí…" onChange={(e) => setPaso(p._id, { pie: e.target.value })} />
                    </Field>
                    {String(p.pie || '').trim() || variantesDe(p).length
                      ? <Variaciones paso={p} n={i + 1} tope={limites.texto || MAX_TEXTO} onCambiar={(j, t) => setPaso(p._id, ponVariante(p, j, t))} onAgregar={() => setPaso(p._id, conVariante(p))} onQuitar={(j) => quitarVariacion(p, j)} />
                      : <small className="muted gu-vars-aviso">Escribe un pie para poder agregarle variaciones.</small>}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ol>
        <div className="gu-agregar">
          <Button size="sm" onClick={() => agregar('texto')} disabled={b.pasos.length >= MAX_PASOS}>+ Texto</Button>
          <Button size="sm" onClick={() => agregar('foto')} disabled={b.pasos.length >= MAX_PASOS}>+ Foto</Button>
          <Button size="sm" onClick={() => agregar('video')} disabled={b.pasos.length >= MAX_PASOS}>+ Video</Button>
        </div>

        {prueba && (
          <section className="gu-prueba" aria-label="Lo que mandaría el bot">
            <header className="gu-prueba-cab">
              <b>Así lo mandaría el bot</b>
              <small className="muted">{`${prueba.mensajes.length} mensajes · pasos ${prueba.desde}–${prueba.hasta} de ${prueba.total}`}{prueba.aviso ? ` · ${prueba.aviso}` : ''}</small>
              <Button size="sm" onClick={() => setPrueba(null)}>Cerrar</Button>
              {prueba.variantes > 0 && (
                <div className="gu-ver" role="group" aria-label="Redacción que se muestra">
                  {Array.from({ length: prueba.variantes + 1 }, (_, v) => (
                    <button key={v} type="button" className={`gu-ver-btn${(prueba.variante || 0) === v ? ' on' : ''}`} aria-pressed={(prueba.variante || 0) === v} disabled={probando}
                      onClick={() => probar(v)}>{v === 0 ? 'Principal' : `Variación ${v}`}</button>
                  ))}
                  {(prueba.variante || 0) > 0 && <small className="muted">Un paso que no tiene esta variación sale con su texto principal.</small>}
                </div>
              )}
            </header>
            <div className="bk-chat gu-prueba-chat" role="log">
              {asArray(prueba.mensajes).map((m, i) => (
                <div key={i} className="bk-fila bot">
                  <div className="bk-burbuja bot">
                    {m.medio?.ruta && <MedioVista clave={b.clave} imagen={m.medio} tipo={m.medio.tipo} />}
                    <span className="bk-texto">{m.texto}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </Modal>
  );
}

/**
 * Variaciones de un paso (texto o pie): hasta MAX_VARIANTES redacciones alternativas de la principal. Bloque colapsable
 * con el contador «n/3», un textarea por variación, «+ Variación» y quitar. El bot manda una distinta a cada cliente.
 */
export function Variaciones({ paso, n, tope = MAX_TEXTO, onCambiar, onAgregar, onQuitar }) {
  const vars = variantesDe(paso);
  const [abierta, setAbierta] = useState(false);
  const id = `gu-vars-${paso._id ?? n}`;
  const agregar = () => { onAgregar(); setAbierta(true); };
  return (
    <div className={`gu-vars${abierta ? ' abierta' : ''}`}>
      <button type="button" className="gu-vars-cab" aria-expanded={abierta} aria-controls={id} onClick={() => setAbierta((a) => !a)}>
        <span className="gu-vars-flecha" aria-hidden="true" />
        <b>{`Variaciones (${vars.length}/${MAX_VARIANTES})`}</b>
        <small className="muted">{vars.length ? 'cada cliente recibe una redacción distinta' : 'opcional: el bot no repite el mismo texto a todos'}</small>
      </button>
      {abierta && (
        <div className="gu-vars-cuerpo" id={id}>
          {vars.length === 0 && <p className="muted gu-vars-vacio">Aún no hay variaciones. Agrega redacciones alternativas con el mismo sentido y el mismo siguiente paso.</p>}
          {vars.map((v, j) => (
            <div key={j} className="gu-var">
              <div className="gu-var-cab">
                <label htmlFor={`${id}-${j}`}>{`Variación ${j + 1}`}</label>
                <span className="muted">{`${String(v || '').length}/${tope}`}</span>
                <button type="button" className="gu-ico peligro" title="Quitar" aria-label={`Quitar la variación ${j + 1} del paso ${n}`} onClick={() => onQuitar(j)}>✕</button>
              </div>
              <textarea id={`${id}-${j}`} rows={2} value={v || ''} maxLength={tope} placeholder="Otra forma de decir lo mismo…" onChange={(e) => onCambiar(j, e.target.value)} />
            </div>
          ))}
          <Button size="sm" onClick={agregar} disabled={vars.length >= MAX_VARIANTES}>+ Variación</Button>
        </div>
      )}
    </div>
  );
}

/**
 * Vista previa autenticada de la foto o el video de un paso: el archivo se pide con el token y se muestra desde un
 * blob (la ruta del almacén no es pública). La usa también el simulador de la pestaña Bot.
 */
export function MedioVista({ clave, imagen, tipo }) {
  const [src, setSrc] = useState(null);
  const [fallo, setFallo] = useState('');
  const url = urlMedio(clave, imagen);
  useEffect(() => {
    let vivo = true; let obj = null;
    setSrc(null); setFallo('');
    if (!url) return undefined;
    fetchApiBlob(url).then(({ blob }) => { if (!vivo) return; obj = URL.createObjectURL(blob); setSrc(obj); })
      .catch((e) => { if (vivo) setFallo(e.message || 'No se pudo cargar.'); });
    return () => { vivo = false; if (obj) URL.revokeObjectURL(obj); };
  }, [url]);
  const esVideo = tipo === 'video' || imagen?.mime === 'video/mp4';
  if (fallo) return <span className="gu-medio-fallo">{`${esVideo ? 'Video' : 'Foto'} no disponible: ${fallo}`}</span>;
  if (!src) return <span className="gu-medio-cargando muted">{esVideo ? 'Cargando video…' : 'Cargando foto…'}</span>;
  return esVideo
    ? <video className="gu-video" src={src} controls preload="metadata" playsInline />
    : <img className="gu-img" src={src} alt={imagen?.nombre || 'Foto del guion'} />;
}
