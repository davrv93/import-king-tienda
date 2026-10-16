// Gestión de personal: trabajadores, adelantos y pagos de planilla.
//
// Los 3 accesos del sidebar abren esta misma vista en distinta pestaña
// (PERSONAL_VIEW_TABS), igual que Compras y Ventas.
//
// Nota contable: los pagos y adelantos que salen en efectivo mueven la caja
// cuando la empresa lo activa, y guardan su cash_movement_id — ese es el
// enganche para cruzarlos como GASTO del negocio más adelante.

import '../../styles/vistas/comun-cash--personal.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Kpi, useDialog } from '../../components/ui.jsx';
import { money, intFmt } from '../../lib/format.js';
import { fetchCatalogos, fetchWorkers, setWorkerStatus } from '../../services/personalService.js';
import WorkerCard from './WorkerCard.jsx';
import WorkerFormModal from './WorkerFormModal.jsx';
import AdvancesPanel from './AdvancesPanel.jsx';
import PaymentsPanel from './PaymentsPanel.jsx';

// Buscar "quimico" tiene que encontrar "Químico": nadie tipea con tilde.
const sinTildes = (s) => String(s || '').toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

const TABS = [
  ['personal',  '🧑‍💼', 'Personal',  'Trabajadores y sus datos'],
  ['adelantos', '💸', 'Adelantos', 'Entregas a cuenta del sueldo'],
  ['pagos',     '🧾', 'Pagos',     'Planilla, boletas y reportes'],
];

export function PersonalView({ toast, initialTab = 'personal', activeCompany }) {
  const [tab, setTab] = useState(initialTab || 'personal');
  const [rows, setRows] = useState([]);
  const [totals, setTotals] = useState({ activos: 0, inactivos: 0, masa_salarial: 0 });
  const [catalogos, setCatalogos] = useState({ cargos: [], areas: [] });
  const [busqueda, setBusqueda] = useState('');
  const [estado, setEstado] = useState('ACTIVO');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editando, setEditando] = useState(null);   // null = cerrado, {} = nuevo
  const { dialog, dialogEl } = useDialog();

  useEffect(() => { if (initialTab && initialTab !== tab) setTab(initialTab); }, [initialTab]);

  const cargar = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchWorkers({ estado });
      setRows(Array.isArray(res?.rows) ? res.rows : []);
      setTotals(res?.totals || { activos: 0, inactivos: 0, masa_salarial: 0 });
    } catch (e) {
      setError(e?.message || 'No se pudo cargar el personal.');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [estado]);

  useEffect(() => { cargar(); }, [cargar]);

  // Los selectores de adelantos y pagos siempre listan SOLO activos, sin
  // importar el filtro de estado de la pestaña Personal: al inactivo no se
  // le paga planilla (el backend también lo rechaza).
  const [activos, setActivos] = useState([]);
  useEffect(() => {
    // Con el filtro por defecto la lista ya son los activos: no vale otra
    // llamada. Solo se pide aparte si la pestaña está mostrando inactivos.
    if (estado === 'ACTIVO') { setActivos(rows); return; }
    fetchWorkers({ estado: 'ACTIVO' })
      .then(res => setActivos(Array.isArray(res?.rows) ? res.rows : []))
      .catch(() => setActivos([]));
  }, [estado, rows, activeCompany?.id]);

  useEffect(() => {
    fetchCatalogos()
      .then(res => setCatalogos({ cargos: res?.cargos || [], areas: res?.areas || [] }))
      .catch(() => {});   // sin catálogo igual se puede tipear: no vale molestar
  }, [activeCompany?.id]);

  // El filtro de texto es local: la lista completa ya está en memoria y así
  // responde a cada tecla sin pegarle al servidor.
  const visibles = useMemo(() => {
    const q = sinTildes(busqueda);
    if (!q) return rows;
    return rows.filter(w => sinTildes(
      `${w.nombres} ${w.apellidos} ${w.dni} ${w.cargo || ''} ${w.area || ''}`
    ).includes(q));
  }, [rows, busqueda]);

  const cambiarEstado = async (worker) => {
    const activo = worker.estado === 'ACTIVO';
    const ok = await dialog.confirm({
      title: activo ? 'Dar de baja' : 'Reactivar trabajador',
      text: activo
        ? `${worker.nombres} ${worker.apellidos} dejará de aparecer en la planilla. Su historial de pagos se conserva.`
        : `${worker.nombres} ${worker.apellidos} volverá a la planilla.`,
      confirmText: activo ? 'Dar de baja' : 'Reactivar',
      danger: activo,
    });
    if (!ok) return;
    try {
      await setWorkerStatus(worker.id, activo ? 'INACTIVO' : 'ACTIVO');
      toast?.(activo ? 'Trabajador dado de baja.' : 'Trabajador reactivado.', 'success');
      cargar();
    } catch (e) {
      dialog.alert({ title: 'No se pudo cambiar el estado', text: e?.message || 'Inténtalo de nuevo.' });
    }
  };

  return (
    <>
      <section className="panel" style={{ padding: '10px 12px' }}>
        <div className="panel-head" style={{ marginBottom: 6 }}>
          <div>
            <h2 style={{ fontSize: 15 }}>Personal</h2>
          </div>
          {tab === 'personal' && (
            <Button variant="primary" onClick={() => setEditando({})}>+ Nuevo trabajador</Button>
          )}
        </div>

        <div className="cash-main-tabs">
          {TABS.map(([id, ico, titulo, sub]) => (
            <button key={id} type="button" className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              <span className="cmt-ico">{ico}</span>
              <span className="cmt-txt"><strong>{titulo}</strong><small>{sub}</small></span>
            </button>
          ))}
        </div>
      </section>

      {tab === 'personal' && (
        <>
          <section className="kpi-grid">
            <Kpi title="Activos" value={intFmt(totals.activos)} detail="En planilla" tone="success" />
            <Kpi title="Inactivos" value={intFmt(totals.inactivos)} detail="Dados de baja" />
            <Kpi title="Masa salarial" value={money(totals.masa_salarial)} detail="Suma de sueldos base" />
            <Kpi title="En pantalla" value={intFmt(visibles.length)} detail={busqueda ? 'Filtrados' : 'Sin filtro'} />
          </section>

          <section className="panel" style={{ padding: '10px 12px' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                placeholder="Buscar por nombre, DNI, cargo o área…"
                style={{ flex: '1 1 220px', padding: '7px 10px' }}
              />
              <select value={estado} onChange={(e) => setEstado(e.target.value)} style={{ flex: '0 0 auto', width: 'auto' }}>
                <option value="ACTIVO">Solo activos</option>
                <option value="INACTIVO">Solo inactivos</option>
                <option value="">Todos</option>
              </select>
              <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
            </div>

            {error && <p style={{ color: '#dc2626', marginTop: 6, fontSize: 12 }}>{error}</p>}

            {!error && !loading && visibles.length === 0 && (
              <div style={{ textAlign: 'center', padding: '20px 12px' }}>
                <div style={{ fontSize: 28 }}>🧑‍💼</div>
                <p className="muted" style={{ marginTop: 6 }}>
                  {rows.length === 0
                    ? 'Todavía no hay trabajadores registrados.'
                    : 'Ningún trabajador coincide con la búsqueda.'}
                </p>
                {rows.length === 0 && (
                  <Button variant="primary" onClick={() => setEditando({})}>Registrar el primero</Button>
                )}
              </div>
            )}

            {visibles.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 8, marginTop: 8 }}>
                {visibles.map(w => (
                  <WorkerCard
                    key={w.id}
                    worker={w}
                    onEdit={setEditando}
                    onToggleStatus={cambiarEstado}
                  />
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {tab === 'adelantos' && (
        <AdvancesPanel workers={activos} toast={toast} recargarWorkers={cargar} />
      )}

      {tab === 'pagos' && (
        <PaymentsPanel workers={activos} toast={toast} recargarWorkers={cargar} />
      )}

      <WorkerFormModal
        open={editando !== null}
        worker={editando && editando.id ? editando : null}
        catalogos={catalogos}
        toast={toast}
        onClose={() => setEditando(null)}
        onSaved={() => { cargar(); fetchCatalogos().then(res => setCatalogos({ cargos: res?.cargos || [], areas: res?.areas || [] })).catch(() => {}); }}
      />

      {dialogEl}
    </>
  );
}

export default PersonalView;
