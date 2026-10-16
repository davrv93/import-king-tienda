import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, asArray, Button, DataTable, Field, useToast } from '../core/shared.jsx';
import { Modal, TableSkeleton, useDialog } from '../components/ui.jsx';

/**
 * Mantenimiento de Principios Activos — catálogo tenant-scoped ligado al
 * producto por FK (products.principio_activo_id). Mismo patrón que ServiciosView.
 */
export function PrincipiosActivosView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  const [meta, setMeta] = useState({ total: 0, truncated: false });

  const cargar = useCallback(async (q = '') => {
    setLoading(true);
    try {
      const r = await apiFetch(`/principios-activos${q ? `?q=${encodeURIComponent(q)}` : ''}`);
      // El endpoint responde {data,total,truncated}. Se acepta también un
      // array pelado, por si contesta un backend anterior al cambio.
      const lista = asArray(Array.isArray(r) ? r : r?.data);
      setRows(lista);
      setMeta({ total: Number(r?.total ?? lista.length), truncated: !!r?.truncated });
    }
    catch (e) { aviso(e?.message || 'No se pudo cargar la lista.', 'error'); }
    finally { setLoading(false); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { cargar(); }, [cargar]);

  const guardar = async () => {
    if (!modal?.name?.trim()) { aviso('Indica el nombre del principio activo.', 'warning'); return; }
    setGuardando(true);
    try {
      const edit = !!modal.id;
      await apiFetch(edit ? `/principios-activos/${modal.id}` : '/principios-activos', {
        method: edit ? 'PUT' : 'POST',
        body: JSON.stringify({
          name: modal.name.trim(),
          code: modal.code || '',
          description: modal.description || '',
        }),
      });
      aviso(edit ? 'Principio activo actualizado.' : 'Principio activo creado.', 'success');
      setModal(null); cargar(busqueda);
    } catch (e) { aviso(e?.message || 'No se pudo guardar.', 'error'); }
    finally { setGuardando(false); }
  };

  const eliminar = async (r) => {
    const usados = Number(r.productos || 0);
    const ok = await dialog.confirm({
      title: `¿Eliminar «${r.name}»?`,
      text: usados > 0
        ? `${usados} producto(s) quedarán sin principio activo. No se puede deshacer.`
        : 'No se puede deshacer.',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch(`/principios-activos/${r.id}`, { method: 'DELETE' });
      aviso('Principio activo eliminado.', 'success'); cargar(busqueda);
    } catch (e) { aviso(e?.message || 'No se pudo eliminar.', 'error'); }
  };

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>🧪 Principios Activos</h2>
          <p className="muted" style={{ margin: '2px 0 0' }}>Componente farmacológico (DCI) de cada producto. Se usa para agrupar equivalentes y buscar sustitutos.</p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Button size="sm" onClick={() => cargar(busqueda)} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
          <Button variant="primary" size="sm" onClick={() => setModal({ name: '', code: '', description: '' })}>+ Nuevo</Button>
        </div>
      </div>

      {loading && rows.length === 0 && <TableSkeleton rows={6} label="Cargando principios activos…" />}

      {!loading && rows.length === 0 && (
        <div style={{ textAlign: 'center', padding: '26px 12px' }}>
          <div style={{ fontSize: 30 }}>{busqueda ? '🔍' : '🧪'}</div>
          {busqueda ? (
            <>
              <p className="muted" style={{ marginTop: 6 }}>Sin resultados para «{busqueda}».</p>
              <Button onClick={() => { setBusqueda(''); cargar(''); }}>Ver todo</Button>
            </>
          ) : (
            <>
              <p className="muted" style={{ marginTop: 6 }}>Todavía no hay principios activos. Se llenan al importar el catálogo o créalos aquí.</p>
              <Button variant="primary" onClick={() => setModal({ name: '', code: '', description: '' })}>Crear el primero</Button>
            </>
          )}
        </div>
      )}

      {/* Solo aparece si el catálogo no cabe entero, o si hay una búsqueda
            activa — si desapareciera al filtrar, no habría forma de limpiarla.
            El buscador de la DataTable filtra lo ya cargado; este va al servidor. */}
      {(meta.truncated || busqueda) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8,
                     margin: '12px 0 0', padding: '9px 12px', background: 'var(--warning-bg)',
                     border: '1px solid var(--warning-border)', borderRadius: 6, fontSize: 13 }}>
          <span className="muted" style={{ flex: '1 1 260px' }}>
            {meta.truncated
              ? `Se muestran ${rows.length} de ${meta.total} $principios activos. Busca aquí para llegar al resto.`
              : `Filtrando por «${busqueda}» — ${meta.total} coincidencia(s).`}
          </span>
          <form
            onSubmit={e => { e.preventDefault(); cargar(busqueda); }}
            style={{ display: 'flex', gap: 6 }}
          >
            <input
              value={busqueda} onChange={e => setBusqueda(e.target.value)}
              placeholder="Buscar en todo el catálogo" aria-label="Buscar en todo el catálogo"
              style={{ minWidth: 190 }}
            />
            <Button size="sm" type="submit" disabled={loading}>Buscar</Button>
            {busqueda && (
              <Button size="sm" type="button" onClick={() => { setBusqueda(''); cargar(''); }}>Limpiar</Button>
            )}
          </form>
        </div>
      )}

      {rows.length > 0 && (
        <DataTable
          movil={{ tituloCol: 'name', subCol: 'code', valorCol: 'productos', valorEtiqueta: 'productos' }}
          rows={rows} pageSize={15} searchable
          columns={[
            { key: 'name', label: 'Principio activo', render: r => <strong>{r.name}</strong> },
            { key: 'code', label: 'Código', render: r => <span className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{r.code || '—'}</span> },
            { key: 'description', label: 'Descripción', render: r => <span className="muted">{r.description || '—'}</span> },
            { key: 'productos', label: 'Productos', render: r => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{r.productos ?? 0}</span> },
            { key: '_acciones', label: '', sortable: false, render: r => (
              <span style={{ whiteSpace: 'nowrap' }}>
                <Button size="sm" title="Editar" onClick={() => setModal({ id: r.id, name: r.name, code: r.code || '', description: r.description || '' })}>✎</Button>{' '}
                <Button size="sm" title="Eliminar" onClick={() => eliminar(r)}>🗑</Button>
              </span>
            ) },
          ]}
        />
      )}

      <Modal
        open={!!modal} width="lg" title={modal?.id ? 'Editar principio activo' : 'Nuevo principio activo'}
        onClose={guardando ? undefined : () => setModal(null)}
        footer={<>
          <Button onClick={() => setModal(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : modal?.id ? 'Guardar cambios' : 'Guardar'}</Button>
        </>}
      >
        <div className="grid-12" style={{ gap: 10 }}>
          <div className="span-8"><Field label="Nombre *">
            <input value={modal?.name || ''} placeholder="Ej. PARACETAMOL"
              onChange={e => setModal(m => ({ ...m, name: e.target.value }))} />
          </Field></div>
          <div className="span-4"><Field label="Código" hint="Opcional. Código del catálogo de origen.">
            <input value={modal?.code || ''} onChange={e => setModal(m => ({ ...m, code: e.target.value }))} />
          </Field></div>
          <div className="span-12"><Field label="Descripción">
            <textarea value={modal?.description || ''} onChange={e => setModal(m => ({ ...m, description: e.target.value }))} />
          </Field></div>
        </div>
      </Modal>

      {dialogEl}
    </section>
  );
}

export default PrincipiosActivosView;
