// Servicios — ítems sin control de stock que se venden desde el POS
// (Mejora boticalima, punto 4): consultas, inyectables, tests, impresiones.
//
// Un servicio ES un producto con is_service=true: el POS ya sabe venderlos sin
// descontar inventario (SaleController los salta) y el backend autogenera su
// código de barras EAN-13. Esta pantalla da el formulario corto —sin registro
// sanitario, sin lotes, sin stock— y las listas de activos y dados de baja.
// «Dar de baja» es status='baja': desaparece de la búsqueda del POS sin borrar
// su historial de ventas.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, DataTable, Field, money, SearchableSelect, useToast } from '../core/shared.jsx';
import { Modal, useDialog } from '../components/ui.jsx';
import { useRouteTab } from '../core/routeState.js';

// % utilidad ↔ costo implícito: el precio es lo que paga el cliente y la
// utilidad lo que el dueño quiere leer en reportes. Se persiste como cost
// (cost = precio / (1 + util/100)) para que rentabilidad lo vea igual que a
// cualquier producto.
const costoDesdeUtilidad = (precio, util) => {
  const p = Number(precio) || 0; const u = Number(util);
  if (!(p > 0) || !Number.isFinite(u) || u < 0) return 0;
  return Number((p / (1 + u / 100)).toFixed(4));
};
const utilidadDesdeCosto = (precio, costo) => {
  const p = Number(precio) || 0; const c = Number(costo) || 0;
  if (!(p > 0) || !(c > 0)) return 100;
  return Math.round(((p - c) / c) * 100);
};

export function ServiciosView({ toast: toastProp, navigate, routeParams }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [rows, setRows] = useState([]);
  const [cats, setCats] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'servicios', defaultTab: 'activos' }); // pestaña en la ruta: 'servicios/<tab>'
  const [modal, setModal] = useState(null);
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch('/products');
      setRows(asArray(r).filter(p => p.is_service));
    } catch (e) { aviso(e?.message || 'No se pudieron cargar los servicios.', 'error'); }
    finally { setLoading(false); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { apiFetch('/categories').then(r => setCats(asArray(r?.data ?? r))).catch(() => {}); }, []);

  const activos = useMemo(() => rows.filter(r => r.status !== 'baja'), [rows]);
  const bajas = useMemo(() => rows.filter(r => r.status === 'baja'), [rows]);
  const lista = tab === 'activos' ? activos : bajas;

  // El PUT de productos reescribe la fila completa, así que siempre viaja el
  // juego entero de campos del servicio — nunca un parcial que nulifique.
  const payloadServicio = (m, status) => ({
    name: (m.name || '').trim(),
    is_service: true,
    price: Number(m.price),
    cost: costoDesdeUtilidad(m.price, m.utilidad),
    stock: 0, min_stock: 0,
    barcode: m.barcode || '',
    category_id: Number(m.categoryId) || 1,
    sale: 'venta_libre',
    igv_condition: 'gravado',
    status,
  });

  const guardar = async () => {
    if (!modal?.name?.trim()) { aviso('Indica el nombre del servicio.', 'warning'); return; }
    if (!(Number(modal.price) > 0)) { aviso('El precio debe ser mayor a cero.', 'warning'); return; }
    setGuardando(true);
    try {
      const esEdicion = !!modal.id;
      await apiFetch(esEdicion ? `/products/${modal.id}` : '/products', {
        method: esEdicion ? 'PUT' : 'POST',
        body: JSON.stringify(payloadServicio(modal, modal.status || 'ok')),
      });
      aviso(esEdicion ? 'Servicio actualizado.' : 'Servicio creado. Ya aparece en la búsqueda del POS.', 'success');
      setModal(null); cargar();
    } catch (e) { aviso(e?.message || 'No se pudo guardar.', 'error'); }
    finally { setGuardando(false); }
  };

  const cambiarEstado = async (r, nuevo) => {
    const ok = await dialog.confirm(nuevo === 'baja'
      ? { title: `¿Dar de baja «${r.name}»?`, text: 'Deja de aparecer en el POS. Su historial de ventas se conserva y se puede reactivar cuando quieras.', danger: true }
      : { title: `¿Reactivar «${r.name}»?`, text: 'Vuelve a aparecer en la búsqueda del punto de venta.' });
    if (!ok) return;
    try {
      await apiFetch(`/products/${r.id}`, {
        method: 'PUT',
        body: JSON.stringify(payloadServicio({
          name: r.name, price: r.price, utilidad: utilidadDesdeCosto(r.price, r.cost),
          barcode: r.barcode, categoryId: r.category_id,
        }, nuevo)),
      });
      aviso(nuevo === 'baja' ? 'Servicio dado de baja.' : 'Servicio reactivado.', 'success');
      cargar();
    } catch (e) { aviso(e?.message || 'No se pudo cambiar el estado.', 'error'); }
  };

  const abrirEdicion = (r) => setModal({
    id: r.id, name: r.name || '', price: r.price,
    utilidad: utilidadDesdeCosto(r.price, r.cost),
    barcode: r.barcode || '', categoryId: r.category_id || 1, status: r.status,
  });

  const nombreCat = (id) => cats.find(c => String(c.id) === String(id))?.name || '—';

  // Default de categoría: «Servicios» u «Otros» si existen — un servicio no es
  // un analgésico solo porque esa sea la primera categoría del catálogo.
  const catDefault = () => {
    const pref = cats.find(c => /servicio/i.test(c.name)) || cats.find(c => /otro/i.test(c.name)) || cats[0];
    return pref?.id || 1;
  };

  // La categoría se filtra escribiendo y, si no existe, se crea ahí mismo
  // (mismo patrón SearchableSelect+onCreate del principio activo manual).
  const crearCategoria = async (nombre) => {
    try {
      const creada = await apiFetch('/categories', { method: 'POST', body: JSON.stringify({ name: nombre }) });
      if (creada?.id) {
        setCats(prev => [...prev, creada]);
        setModal(m => ({ ...m, categoryId: creada.id }));
        aviso(`Categoría «${nombre}» creada.`, 'success');
      }
    } catch (e) { aviso(e?.message || 'No se pudo crear la categoría.', 'error'); }
  };

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>🩺 Servicios</h2>
          <p className="muted" style={{ margin: '2px 0 0' }}>Ítems sin control de stock que se venden desde el POS: consultas, inyectables, tests, impresiones.</p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
          <Button variant="primary" size="sm" onClick={() => setModal({ name: '', price: '', utilidad: 100, categoryId: catDefault() })}>+ Servicio</Button>
        </div>
      </div>

      <div className="cash-tabs" style={{ margin: '10px 0' }}>
        {[['activos', `Activos (${activos.length})`], ['bajas', `Dados de baja (${bajas.length})`]].map(([k, l]) => (
          <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {!loading && lista.length === 0 && (
        <div style={{ textAlign: 'center', padding: '26px 12px' }}>
          <div style={{ fontSize: 30 }}>🩺</div>
          <p className="muted" style={{ marginTop: 6 }}>
            {tab === 'activos' ? 'Todavía no hay servicios. Crea el primero: medida de presión, inyectable, impresión…' : 'No hay servicios dados de baja.'}
          </p>
          {tab === 'activos' && (
            <Button variant="primary" onClick={() => setModal({ name: '', price: '', utilidad: 100, categoryId: catDefault() })}>Crear el primero</Button>
          )}
        </div>
      )}

      {lista.length > 0 && (
        <DataTable
          movil={{ tituloCol: 'name', subCol: 'category_id', valorCol: 'price', valorEtiqueta: null }}
          rows={lista} pageSize={15} searchable
          columns={[
            { key: 'barcode', label: 'Código barra', render: r => <span style={{ fontVariantNumeric: 'tabular-nums' }} className="muted">{r.barcode || '—'}</span> },
            { key: 'name', label: 'Servicio', render: r => <strong>{r.name}</strong> },
            { key: 'category_id', label: 'Categoría', render: r => nombreCat(r.category_id) },
            { key: 'cost', label: 'Utilidad %', render: r => { const u = Number(r.cost) > 0 ? utilidadDesdeCosto(r.price, r.cost) : null; return u == null ? '—' : `${u}%`; } },
            { key: 'price', label: 'Precio venta', render: r => money(r.price) },
            { key: '_acciones', label: '', sortable: false, render: r => (
              <span style={{ whiteSpace: 'nowrap' }}>
                <Button size="sm" title="Editar servicio" onClick={() => abrirEdicion(r)}>✎</Button>{' '}
                {r.status === 'baja'
                  ? <Button size="sm" title="Reactivar" onClick={() => cambiarEstado(r, 'ok')}>▶</Button>
                  : <Button size="sm" title="Dar de baja (deja de verse en el POS)" onClick={() => cambiarEstado(r, 'baja')}>⏸</Button>}
              </span>
            ) },
          ]}
        />
      )}

      <Modal
        open={!!modal} width="lg" title={modal?.id ? 'Editar servicio' : 'Nuevo servicio'}
        onClose={guardando ? undefined : () => setModal(null)}
        footer={<>
          <Button onClick={() => setModal(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardar} disabled={guardando}>
            {guardando ? 'Guardando…' : modal?.id ? 'Guardar cambios' : 'Guardar servicio'}
          </Button>
        </>}
      >
        <div className="grid-12" style={{ gap: 10 }}>
          <div className="span-12"><Field label="Nombre del servicio *">
            <input value={modal?.name || ''} placeholder="Ej. Medida de presión"
              onChange={e => setModal(m => ({ ...m, name: e.target.value }))} />
          </Field></div>
          <div className="span-6"><Field label="Categoría" hint="Escribe para filtrar; si no existe, la creas ahí mismo.">
            <SearchableSelect
              value={modal?.categoryId || ''}
              options={cats}
              getValue={c => c.id}
              getLabel={c => c.name}
              onChange={(value) => setModal(m => ({ ...m, categoryId: value }))}
              onCreate={crearCategoria}
              createLabel={(q) => `➕ Crear categoría «${q}»`}
              placeholder="Buscar o crear categoría…"
              emptyLabel="Sin categorías con ese nombre"
            />
          </Field></div>
          <div className="span-6"><Field label="Precio de venta (S/) *">
            <input type="number" step="0.01" min="0" value={modal?.price ?? ''}
              onChange={e => setModal(m => ({ ...m, price: e.target.value }))} />
          </Field></div>
          <div className="span-6"><Field label="% Utilidad" hint="Informativo para rentabilidad: define el costo implícito del servicio.">
            <input type="number" step="1" min="0" value={modal?.utilidad ?? 100}
              onChange={e => setModal(m => ({ ...m, utilidad: e.target.value }))} />
          </Field></div>
          <div className="span-6"><Field label="Código de barra" hint={modal?.id ? 'Imprimible para el mostrador.' : 'Se genera automáticamente al guardar.'}>
            <input value={modal?.barcode || ''} readOnly placeholder="Autogenerado"
              style={{ background: 'var(--panel-2, #faf5f5)', color: 'var(--muted)' }} />
          </Field></div>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
          Sin registro sanitario, sin lotes y sin stock: al venderse no descuenta inventario.
        </p>
      </Modal>

      {dialogEl}
    </section>
  );
}

export default ServiciosView;
