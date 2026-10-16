// ═══════════════════════════════════════════════════════════════════════════
// CATEGORÍAS DE LA TIENDA WEB (perfumería) — una por marca o como el negocio
// quiera agrupar. Son los filtros que el cliente ve sobre el catálogo: solo
// salen las que tienen perfumes. Aquí se crean, se renombran, se borran y se
// elige qué perfumes van en cada una.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, Button, Modal, useDialog } from '../core/shared.jsx';

export default function CategoriasTienda({ aviso }) {
  const { dialog, dialogEl } = useDialog();
  const [data, setData] = useState(null);
  const [nueva, setNueva] = useState('');
  const [nombres, setNombres] = useState({});
  const [editando, setEditando] = useState(null);   // categoría con el modal de perfumes abierto
  const [marcados, setMarcados] = useState(new Set());
  const [filtro, setFiltro] = useState('');
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const r = await apiFetch('/botica/tienda/categorias');
      setData(r);
      setNombres(Object.fromEntries((r.categorias || []).map((c) => [c.id, c.nombre])));
    } catch (e) { aviso(e.message || 'No se pudieron cargar las categorías.', 'danger'); }
  }, [aviso]);
  useEffect(() => { cargar(); }, [cargar]);

  const crear = async () => {
    const n = nueva.trim();
    if (!n) return;
    try {
      await apiFetch('/categories', { method: 'POST', body: JSON.stringify({ name: n }) });
      setNueva(''); aviso(`Categoría «${n}» creada. Ahora elige sus perfumes.`, 'success'); cargar();
    } catch (e) { aviso(e.message || 'No se pudo crear.', 'danger'); }
  };
  const renombrar = async (c) => {
    const n = String(nombres[c.id] || '').trim();
    if (!n || n === c.nombre) { setNombres((x) => ({ ...x, [c.id]: c.nombre })); return; }
    try {
      await apiFetch(`/categories/${c.id}`, { method: 'PUT', body: JSON.stringify({ name: n }) });
      aviso(`«${c.nombre}» ahora se llama «${n}».`, 'success'); cargar();
    } catch (e) { aviso(e.message || 'No se pudo renombrar.', 'danger'); }
  };
  const borrar = async (c) => {
    const ok = await dialog.confirm({ title: `¿Borrar «${c.nombre}»?`, text: c.n ? `Sus ${c.n} perfumes quedan sin categoría (siguen en la tienda).` : 'No tiene perfumes.', danger: true });
    if (!ok) return;
    try {
      if (c.n) await apiFetch(`/botica/tienda/categorias/${c.id}/productos`, { method: 'POST', body: { ids: [] } });
      await apiFetch(`/categories/${c.id}`, { method: 'DELETE' });
      aviso('Categoría borrada.', 'success'); cargar();
    } catch (e) { aviso(e.message || 'No se pudo borrar.', 'danger'); }
  };
  const abrir = (c) => {
    setEditando(c); setFiltro('');
    setMarcados(new Set((data?.productos || []).filter((p) => p.cat === c.id).map((p) => p.id)));
  };
  const guardarPerfumes = async () => {
    setGuardando(true);
    try {
      const r = await apiFetch(`/botica/tienda/categorias/${editando.id}/productos`, { method: 'POST', body: { ids: [...marcados] } });
      setData(r); aviso(`«${editando.nombre}» tiene ${marcados.size} perfumes.`, 'success'); setEditando(null);
    } catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
    finally { setGuardando(false); }
  };
  const lista = useMemo(() => {
    const f = filtro.trim().toLowerCase();
    return (data?.productos || []).filter((p) => !f || `${p.nombre} ${p.marca || ''}`.toLowerCase().includes(f));
  }, [data, filtro]);
  const nombreCat = (id) => (data?.categorias || []).find((c) => c.id === id)?.nombre;

  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'grid', gap: 10 }}>
      {dialogEl}
      <strong style={{ fontSize: 13 }}>4 · Categorías de la tienda (filtros del catálogo)</strong>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>
        Úsalas para agrupar por marca (Armaf, Lattafa, Al Haramain…). En la tienda solo aparecen las que tienen perfumes.
        {data?.sin_categoria ? ` Hay ${data.sin_categoria} perfumes sin categoría: salen solo en «Todo».` : ''}
      </p>
      {!data ? <p className="muted" style={{ margin: 0 }}>Cargando…</p> : (
        <div style={{ display: 'grid', gap: 6 }}>
          {data.categorias.map((c) => (
            <div key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', border: '1px solid var(--line)', borderRadius: 9, padding: '6px 10px' }}>
              <input value={nombres[c.id] ?? ''} onChange={(e) => setNombres((x) => ({ ...x, [c.id]: e.target.value }))}
                onBlur={() => renombrar(c)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                aria-label={`Nombre de ${c.nombre}`} style={{ flex: '1 1 160px', minHeight: 32, minWidth: 0 }} />
              <span className="muted" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', minWidth: 74 }}>{c.n} perfume{c.n === 1 ? '' : 's'}</span>
              <Button size="sm" variant="primary" onClick={() => abrir(c)}>Elegir perfumes</Button>
              <Button size="sm" onClick={() => borrar(c)}>Borrar</Button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <input value={nueva} onChange={(e) => setNueva(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') crear(); }}
              placeholder="Nueva categoría (p. ej. Lattafa)" style={{ flex: 1, minHeight: 34 }} />
            <Button size="sm" onClick={crear} disabled={!nueva.trim()}>Crear</Button>
          </div>
        </div>
      )}

      <Modal open={!!editando} width="md" title={editando ? `Perfumes de «${editando.nombre}»` : ''} onClose={guardando ? undefined : () => setEditando(null)}
        footer={<>
          <Button onClick={() => setEditando(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardarPerfumes} disabled={guardando}>{guardando ? 'Guardando…' : `Guardar (${marcados.size})`}</Button>
        </>}>
        <div style={{ display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <input value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="Buscar perfume o marca" style={{ flex: 1, minHeight: 34 }} />
            <Button size="sm" onClick={() => setMarcados((m) => new Set([...m, ...lista.map((p) => p.id)]))}>Marcar visibles</Button>
          </div>
          <div style={{ maxHeight: '52vh', overflow: 'auto', display: 'grid', gap: 2 }}>
            {lista.map((p) => {
              const otra = p.cat && editando && p.cat !== editando.id ? nombreCat(p.cat) : null;
              return (
                <label key={p.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 6px', borderBottom: '1px solid var(--line)', cursor: 'pointer', fontSize: 13 }}>
                  <input type="checkbox" checked={marcados.has(p.id)} style={{ width: 16, height: 16, minHeight: 0, flex: 'none', margin: 0 }}
                    onChange={(e) => setMarcados((m) => { const n = new Set(m); e.target.checked ? n.add(p.id) : n.delete(p.id); return n; })} />
                  <span style={{ flex: 1, minWidth: 0 }}>{p.nombre}{p.marca ? <span className="muted"> · {p.marca}</span> : null}</span>
                  {otra && <span className="muted" style={{ fontSize: 11 }}>ahora en {otra}</span>}
                </label>
              );
            })}
          </div>
        </div>
      </Modal>
    </div>
  );
}
