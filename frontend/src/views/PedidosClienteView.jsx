// ═══════════════════════════════════════════════════════════════════════════
// PEDIDOS POR CLIENTE — las órdenes del mismo cliente unidas en un solo pedido.
//
// Henrry (06-11-2026): en una preventa los clientes piden en distintos momentos
// y cada pedido queda en su orden; para repartir lo que llegó necesita verlos
// como uno solo por cliente, del más grande al más pequeño, y al costado cuánto
// tiene de cada perfume. Lo pidió «lo más parecido a Excel»: de ahí la grilla
// con letras de columna, filtro por columna, fila de totales, pestañas de hoja
// abajo y la descarga en .xlsx.
//
// La unión la hace el backend (/botica/pedidos-por-cliente); el reparto se
// calcula aquí (core/pedidosCliente.js) para que cambie al corregir el stock.
// ═══════════════════════════════════════════════════════════════════════════

import '../styles/vistas/pedidos-cliente.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, asArray, Button, Field, intFmt, Kpi, Modal, money, useActiveMicroApps, useToast } from '../core/shared.jsx';
import { usePermission } from '../core/permissions.js';
import {
  DECISIONES, ENTREGA, PRIORIDADES, SIN_DECIDIR, candidatosCambio, decisionesCaducas, filtrarYOrdenar, hojaClientes, hojaPedidos, hojaStock, letra, repartir, stockEfectivo, sumar,
} from '../core/pedidosCliente.js';
import { descargarXlsx } from '../utils/xlsxMini.js';

const ALCANCES = [
  { id: 'por_entregar', label: 'Pagadas por entregar', cuenta: (c) => c.por_entregar },
  { id: 'pagadas', label: 'Pagadas, con las entregadas', cuenta: (c) => c.por_entregar + c.entregada },
  { id: 'todas', label: 'Todas, con las por pagar', cuenta: (c) => c.por_entregar + c.entregada + c.por_pagar },
];

// Clases escritas enteras (nunca armadas con plantilla): así la purga de CSS las ve.
const CLASE_ENTREGA = { [ENTREGA.COMPLETO]: 'pxc-pill pxc-ok', [ENTREGA.PARCIAL]: 'pxc-pill pxc-parcial', [ENTREGA.NADA]: 'pxc-pill pxc-nada' };
const ESTILO_XLSX = { [ENTREGA.COMPLETO]: 'ok', [ENTREGA.PARCIAL]: 'parcial', [ENTREGA.NADA]: 'nada' };

const leer = (k, def) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? def; } catch { return def; } };
const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento: se pierde al recargar */ } };

const esNumero = (c) => c.tipo === 'entero' || c.tipo === 'dinero';
const formato = (c, v) => (v == null || v === '' ? '' : c.tipo === 'dinero' ? money(v) : c.tipo === 'entero' ? intFmt(v) : String(v));

// ── «Qué hacer» con un perfume que falta: cambiarlo, esperar o devolver ──
function CeldaDecision({ f, onDecidir }) {
  if (!(f.falta > 0)) return null;
  const d = f._l?.decision;
  if (!onDecidir) return <span className={d ? undefined : 'pxc-sin-decidir'}>{f.que}</span>;
  return (
    <span className="pxc-decide">
      <select className={d ? undefined : 'pxc-sin-decidir'} value={d?.decision || ''} onChange={(e) => onDecidir(f, e.target.value)}
        aria-label={`Qué hacer con ${f.perfume} de ${f.cliente || f.celular}`}>
        <option value="">Sin decidir</option>
        {DECISIONES.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      {d?.decision === 'cambiar' && (
        <button type="button" className="pxc-enlace" onClick={() => onDecidir(f, 'cambiar')} title="Elegir otro perfume de reemplazo">por {d.reemplazo || '…'}</button>
      )}
      {d?.decision === 'devolver' && d.monto != null && <span className="pxc-monto">{money(d.monto)}</span>}
    </span>
  );
}

// ── La grilla: una hoja con cabecera de letras, títulos que ordenan, filtros y totales ──
function Grilla({ hoja, filas, estado, onEstado, onEditar, onDecidir }) {
  const { filtros = {}, orden = null } = estado;
  const ordenar = (k) => onEstado({ ...estado, orden: orden?.k !== k ? { k, dir: 'asc' } : orden.dir === 'asc' ? { k, dir: 'desc' } : null });
  const filtrar = (k, v) => onEstado({ ...estado, filtros: { ...filtros, [k]: v } });
  const rotulo = hoja.columnas.findIndex((c) => c.tipo === 'texto'); // dónde va el «N filas» del pie

  return (
    <div className="pxc-grilla" role="region" aria-label={`Hoja ${hoja.nombre}`} tabIndex={0}>
      <table className="pxc-tabla">
        <thead>
          <tr className="pxc-letras">
            <th className="pxc-num" aria-hidden="true" />
            {hoja.columnas.map((c, i) => <th key={c.k} aria-hidden="true">{letra(i)}</th>)}
          </tr>
          <tr className="pxc-titulos">
            <th className="pxc-num">1</th>
            {hoja.columnas.map((c) => (
              <th key={c.k} aria-sort={orden?.k === c.k ? (orden.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button type="button" onClick={() => ordenar(c.k)} title="Ordenar por esta columna">
                  {c.titulo}<span aria-hidden="true">{orden?.k === c.k ? (orden.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span>
                </button>
              </th>
            ))}
          </tr>
          <tr className="pxc-filtra">
            <th className="pxc-num" title="Filtros por columna">▾</th>
            {hoja.columnas.map((c) => (
              <th key={c.k}>
                {c.tipo === 'entrega' ? (
                  <select aria-label={`Filtrar ${c.titulo}`} value={filtros[c.k] || ''} onChange={(e) => filtrar(c.k, e.target.value)}>
                    <option value="">Todos</option>
                    {Object.values(ENTREGA).map((e) => <option key={e} value={e}>{e}</option>)}
                  </select>
                ) : (
                  <input aria-label={`Filtrar ${c.titulo}`} value={filtros[c.k] || ''} onChange={(e) => filtrar(c.k, e.target.value)}
                    placeholder={esNumero(c) ? '>0' : 'Filtrar…'} inputMode={esNumero(c) ? 'text' : undefined} />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {filas.map((f, i) => (
            <tr key={f.id} className={f.primera ? 'pxc-primera' : undefined}>
              <th className="pxc-num">{i + 2}</th>
              {hoja.columnas.map((c) => {
                const v = f[c.k];
                const alerta = c.alerta && Number(v) > 0;
                return (
                  <td key={c.k} className={[esNumero(c) ? 'pxc-der' : '', alerta ? 'pxc-alerta' : ''].join(' ').trim() || undefined}>
                    {c.editable && onEditar ? (
                      <input className="pxc-edit" type="number" min="0" step="1" inputMode="numeric" value={v ?? ''}
                        aria-label={`${c.titulo} de ${f.perfume}`} onChange={(e) => onEditar(f.id, e.target.value)}
                        onBlur={(e) => onEditar(f.id, e.target.value, true)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                    ) : c.tipo === 'decision' ? <CeldaDecision f={f} onDecidir={onDecidir} />
                      : c.tipo === 'entrega' ? <span className={CLASE_ENTREGA[v]}>{v}</span> : formato(c, v)}
                  </td>
                );
              })}
            </tr>
          ))}
          {!filas.length && (
            <tr><th className="pxc-num" /><td colSpan={hoja.columnas.length} className="pxc-sin-filas">Ningún renglón coincide con los filtros.</td></tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <th className="pxc-num">Σ</th>
            {hoja.columnas.map((c, i) => (
              <td key={c.k} className={esNumero(c) ? 'pxc-der' : undefined}>
                {c.suma ? formato(c, sumar(filas, c)) : i === rotulo ? `${intFmt(filas.length)} filas` : ''}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export default function PedidosClienteView({ toast: toastProp, currentUser }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const conCampanas = useActiveMicroApps(!!currentUser).includes('campanas');
  const puede = usePermission(currentUser).can('wa:validar');

  const [campanas, setCampanas] = useState([]);
  const [sel, setSel] = useState(() => leer('pxc:campanas', []));          // 'sin' o el id de cada campaña como texto
  const [alcance, setAlcance] = useState(() => leer('pxc:alcance', 'por_entregar'));
  const [prioridad, setPrioridad] = useState(() => leer('pxc:prioridad', 'monto'));
  const [datos, setDatos] = useState(null);
  const [loading, setLoading] = useState(true);
  const [buscar, setBuscar] = useState('');
  const [hojaId, setHojaId] = useState('pedidos');
  const [vistas, setVistas] = useState({});                                 // por hoja: { filtros, orden }

  // Lo que el dueño corrigió del stock, por selección de campañas. Vive en el servidor (lo ve todo
  // el equipo); si la instancia aún no tiene la tabla, se recuerda en este navegador.
  const seleccion = [...sel].sort().join(',') || 'todas';
  const claveStock = `pxc:stock:${seleccion}`;
  const [editado, setEditado] = useState(() => leer(claveStock, {}));
  useEffect(() => { setEditado(leer(claveStock, {})); }, [claveStock]);

  useEffect(() => {
    if (!conCampanas) return;
    apiFetch('/botica/campanas').then((r) => setCampanas(asArray(r?.items))).catch(() => setCampanas([]));
  }, [conCampanas]);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ alcance });
      const ids = sel.filter((x) => x !== 'sin');
      if (ids.length) p.set('campana_ids', ids.join(','));
      if (sel.includes('sin')) p.set('sin_campana', '1');
      setDatos(await apiFetch(`/botica/pedidos-por-cliente?${p}`));
    } catch (e) { aviso(e.message || 'No se pudieron cargar los pedidos.', 'danger'); }
    finally { setLoading(false); }
  }, [alcance, sel, aviso]);
  useEffect(() => { cargar(); }, [cargar]);

  useEffect(() => { guardar('pxc:campanas', sel); }, [sel]);
  useEffect(() => { guardar('pxc:alcance', alcance); }, [alcance]);
  useEffect(() => { guardar('pxc:prioridad', prioridad); }, [prioridad]);

  const productos = useMemo(() => asArray(datos?.productos), [datos]);
  // Qué se decidió para cada perfume que le falta a cada cliente (viene del servidor: se ve también en Órdenes).
  const [faltantes, setFaltantes] = useState([]);
  useEffect(() => { setFaltantes(asArray(datos?.faltantes)); }, [datos]);
  const enServidor = !!datos?.con_stock;
  useEffect(() => { if (datos?.con_stock) setEditado({ ...(datos.stock_editado || {}) }); }, [datos]);
  const contexto = `${alcance}|${prioridad}|${seleccion}`;                   // con qué reparto se tomó cada decisión
  const [cambio, setCambio] = useState(null);                               // { fila, reemplazo } mientras se elige el perfume
  const [guardando, setGuardando] = useState(false);
  const reparto = useMemo(
    () => repartir(asArray(datos?.clientes), productos, stockEfectivo(productos, editado), prioridad, faltantes),
    [datos, productos, editado, prioridad, faltantes],
  );
  const hojas = useMemo(() => [hojaPedidos(reparto), hojaClientes(reparto), hojaStock(reparto)], [reparto]);
  const hoja = hojas.find((h) => h.id === hojaId) || hojas[0];
  const vista = vistas[hoja.id] || {};

  const filas = useMemo(() => {
    const base = filtrarYOrdenar(hoja, vista.filtros, vista.orden);
    const q = buscar.trim();
    if (!q) return base;
    const textos = hoja.columnas.filter((c) => c.tipo === 'texto');
    const plano = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    return base.filter((f) => textos.some((c) => plano(f[c.k]).includes(plano(q))));
  }, [hoja, vista, buscar]);

  // Al escribir cambia el reparto en pantalla; al salir de la celda (o Enter) se guarda en el servidor.
  const [escribiendo, setEscribiendo] = useState(false);                   // a medio teclear no se limpia ninguna decisión
  const editarStock = async (clave, valor, confirmar = false) => {
    setEscribiendo(!confirmar);
    if (!confirmar) { setEditado((prev) => { const sig = { ...prev, [clave]: valor }; if (!enServidor) guardar(claveStock, sig); return sig; }); return; }
    if (!enServidor) return;
    try { await apiFetch('/botica/pedidos-por-cliente/stock', { method: 'POST', body: { seleccion, producto_clave: clave, cantidad: valor } }); }
    catch (e) { aviso(e.message || 'No se pudo guardar el stock.', 'danger'); }
  };
  const stockDelSistema = async () => {
    try {
      if (enServidor) await apiFetch('/botica/pedidos-por-cliente/stock', { method: 'POST', body: { seleccion, todo: true } });
      setEditado({}); guardar(claveStock, {}); aviso('Se volvió al stock del sistema.', 'success');
    } catch (e) { aviso(e.message || 'No se pudo volver al stock del sistema.', 'danger'); }
  };
  const hayEditado = Object.values(editado).some((v) => v !== '' && v != null);

  const guardarDecision = async (f, decision, extra = {}) => {
    const c = f._c; const l = f._l;
    setGuardando(true);
    try {
      const r = await apiFetch('/botica/pedidos-por-cliente/faltante', { method: 'POST', body: {
        cliente_clave: c.clave, producto_clave: l.clave, product_id: l.product_id, producto: l.nombre, cantidad: l.falta, decision,
        // Lo que se devuelve es lo que pagó por las unidades que no hay.
        monto: decision === 'devolver' ? Math.round(Number(l.precio || 0) * l.falta * 100) / 100 : null,
        pedido_ids: c.ids || [], contexto, ...extra,
      } });
      quitadas.current.delete(`${c.clave}|${l.clave}`);
      setFaltantes((prev) => {
        const resto = prev.filter((x) => !(x.cliente_clave === c.clave && x.producto_clave === l.clave));
        return r?.faltante ? [...resto, r.faltante] : resto;
      });
      return true;
    } catch (e) { aviso(e.message || 'No se pudo guardar la decisión.', 'danger'); return false; }
    finally { setGuardando(false); }
  };
  // «Cambiar» pide antes por cuál perfume; las otras dos se guardan al elegirlas.
  const decidir = (f, decision) => { if (decision === 'cambiar') setCambio({ fila: f, reemplazo: '' }); else guardarDecision(f, decision); };
  const candidatos = cambio ? candidatosCambio(reparto, asArray(datos?.otros), cambio.fila._l.clave) : [];
  const confirmarCambio = async () => {
    const p = candidatos.find((x) => x.clave === cambio.reemplazo);
    if (!p) { aviso('Elige por cuál perfume se cambia.', 'warning'); return; }
    if (await guardarDecision(cambio.fila, 'cambiar', { reemplazo_product_id: p.product_id, reemplazo: p.nombre })) setCambio(null);
  };
  const puedeDecidir = puede && !!datos?.con_faltantes;

  // Si el perfume ya no le falta al cliente (llegó stock, cambió el pedido), la decisión sobra:
  // se quita sola, y con ella la etiqueta de Órdenes. Cada una se intenta una sola vez.
  const quitadas = useRef(new Set());
  useEffect(() => {
    if (!puedeDecidir || loading || escribiendo) return;
    const caducas = decisionesCaducas(reparto, faltantes, contexto).filter((f) => !quitadas.current.has(`${f.cliente_clave}|${f.producto_clave}`));
    if (!caducas.length) return;
    caducas.forEach((f) => quitadas.current.add(`${f.cliente_clave}|${f.producto_clave}`));
    Promise.all(caducas.map((f) => apiFetch('/botica/pedidos-por-cliente/faltante', { method: 'POST', body: { cliente_clave: f.cliente_clave, producto_clave: f.producto_clave, decision: '' } }).then(() => f, () => null)))
      .then((ok) => {
        const fuera = new Set(ok.filter(Boolean).map((f) => `${f.cliente_clave}|${f.producto_clave}`));
        if (fuera.size) setFaltantes((prev) => prev.filter((x) => !fuera.has(`${x.cliente_clave}|${x.producto_clave}`)));
      });
  }, [reparto, faltantes, contexto, puedeDecidir, loading, escribiendo]);
  const dz = reparto.totales.decisiones;

  const hayFiltros = !!buscar.trim() || Object.values(vista.filtros || {}).some(Boolean) || !!vista.orden;
  const soloFalta = (vista.filtros || {}).falta === '>0';
  const alternarFalta = () => setVistas((v) => ({ ...v, [hoja.id]: { ...vista, filtros: { ...(vista.filtros || {}), falta: soloFalta ? '' : '>0' } } }));
  const soloSinDecidir = (vista.filtros || {}).que === 'sin decidir';
  const alternarSinDecidir = () => setVistas((v) => ({ ...v, [hoja.id]: { ...vista, filtros: { ...(vista.filtros || {}), que: soloSinDecidir ? '' : 'sin decidir' } } }));
  const limpiar = () => { setBuscar(''); setVistas((v) => ({ ...v, [hoja.id]: {} })); };

  const descargar = () => {
    const libro = hojas.map((h) => {
      const total = h.columnas.map((c, i) => (c.suma ? sumar(h.filas, c) : i === 0 ? 'TOTAL' : ''));
      // La primera columna puede ser numérica (N°): el rótulo va como texto y Excel lo acepta igual.
      return {
        nombre: h.nombre,
        columnas: h.columnas.map((c) => ({ titulo: c.titulo, ancho: c.ancho, tipo: c.tipo === 'entrega' || c.tipo === 'decision' ? 'texto' : c.tipo })),
        filas: [...h.filas.map((f) => h.columnas.map((c) => f[c.k])), total],
        filasPie: 1,
        estilo: (fila, i) => {
          if (fila === total) return 'total';
          const c = h.columnas[i];
          if (c.alerta && Number(fila[i]) > 0) return 'alerta';
          if (c.tipo === 'entrega') return ESTILO_XLSX[fila[i]] || null;
          if (c.k === 'que' && fila[i] === SIN_DECIDIR) return 'nada';
          return null;
        },
      };
    });
    descargarXlsx(libro, `pedidos-por-cliente_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const alternarCampana = (id) => setSel((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  const conteo = datos?.conteo || { por_entregar: 0, entregada: 0, por_pagar: 0 };
  const t = reparto.totales;
  const vacio = !loading && reparto.clientes.length === 0;

  return (
    <section className="pxc">
      <header className="pxc-cab">
        <div>
          <h2>Pedidos por cliente</h2>
          <p>Las órdenes del mismo cliente unidas en un solo pedido. Se reparte lo que tienes en el orden que elijas; al costado de cada perfume ves cuánto tienes y cuánto falta.</p>
        </div>
        <div className="pxc-acciones">
          <Button size="sm" onClick={cargar} disabled={loading}>{loading ? 'Cargando…' : 'Actualizar'}</Button>
          <Button size="sm" variant="primary" onClick={descargar} disabled={vacio || loading}>Descargar Excel</Button>
        </div>
      </header>

      <div className="pxc-barra">
        {conCampanas && (
          <div className="pxc-linea" role="group" aria-label="Campañas">
            <span className="pxc-rotulo">Campañas</span>
            <button type="button" className="pxc-chip" aria-pressed={sel.length === 0} onClick={() => setSel([])}>Todas</button>
            <button type="button" className="pxc-chip" aria-pressed={sel.includes('sin')} onClick={() => alternarCampana('sin')}>Sin campaña</button>
            {campanas.map((c) => (
              <button key={c.id} type="button" className="pxc-chip" aria-pressed={sel.includes(String(c.id))} onClick={() => alternarCampana(String(c.id))}>{c.nombre}</button>
            ))}
          </div>
        )}
        <div className="pxc-linea" role="group" aria-label="Qué órdenes entran">
          <span className="pxc-rotulo">Órdenes</span>
          {ALCANCES.map((a) => (
            <button key={a.id} type="button" className="pxc-chip" aria-pressed={alcance === a.id} onClick={() => setAlcance(a.id)}>
              {a.label}<small>{intFmt(a.cuenta(conteo))}</small>
            </button>
          ))}
        </div>
        <div className="pxc-linea">
          <span className="pxc-rotulo">Reparto</span>
          <select aria-label="Orden de reparto" value={prioridad} onChange={(e) => setPrioridad(e.target.value)}>
            {PRIORIDADES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <input className="pxc-busca" type="search" value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar cliente, celular, orden o perfume…" aria-label="Buscar" />
          {hoja.columnas.some((c) => c.k === 'falta') && (
            <button type="button" className="pxc-chip" aria-pressed={soloFalta} onClick={alternarFalta}>Solo lo que falta</button>
          )}
          {hoja.columnas.some((c) => c.k === 'que') && dz.sinDecidir > 0 && (
            <button type="button" className="pxc-chip" aria-pressed={soloSinDecidir} onClick={alternarSinDecidir}>Sin decidir<small>{intFmt(dz.sinDecidir)}</small></button>
          )}
          {hayFiltros && <button type="button" className="pxc-chip" onClick={limpiar}>Limpiar filtros</button>}
          {hoja.id === 'stock' && hayEditado && <button type="button" className="pxc-chip" onClick={stockDelSistema}>Volver al stock del sistema</button>}
        </div>
      </div>

      {!vacio && (
        <div className="kpi-grid pxc-kpis">
          <Kpi title="Clientes" value={intFmt(t.clientes)} detail={`${intFmt(datos?.resumen?.ordenes || 0)} órdenes · ${intFmt(datos?.resumen?.con_varias || 0)} con más de una`} />
          <Kpi title="Unidades pedidas" value={intFmt(t.unidades)} detail={money(t.total)} />
          <Kpi title="Tengo" value={intFmt(t.tengo)} detail={`${intFmt(t.completos)} clientes completos`} tone="success" />
          <Kpi title="Falta" value={intFmt(t.falta)} detail={`${intFmt(t.parciales)} parciales · ${intFmt(t.nada)} sin nada`} tone={t.falta > 0 ? 'danger' : 'success'} />
          {t.falta > 0 && (
            <Kpi title="Faltantes sin decidir" value={intFmt(dz.sinDecidir)} tone={dz.sinDecidir > 0 ? 'warning' : 'success'}
              detail={`${intFmt(dz.esperar)} esperan · ${intFmt(dz.cambiar)} se cambian · ${intFmt(dz.devolver)} se devuelven`} />
          )}
        </div>
      )}

      {vacio ? (
        <div className="pxc-vacio">
          <b>No hay pedidos en esta selección.</b>
          <span>Aquí aparecen las órdenes {alcance === 'todas' ? 'pagadas o por pagar' : alcance === 'pagadas' ? 'pagadas' : 'pagadas que aún no se entregan'}{sel.length ? ' de las campañas marcadas' : ''}. Prueba con otra campaña o con «Todas, con las por pagar».</span>
        </div>
      ) : (
        <div>
          <Grilla hoja={hoja} filas={filas} estado={vista} onEstado={(e) => setVistas((v) => ({ ...v, [hoja.id]: e }))}
            onEditar={hoja.id === 'stock' ? editarStock : null} onDecidir={puedeDecidir ? decidir : null} />
          <div className="pxc-pestanas" role="tablist" aria-label="Hojas">
            {hojas.map((h) => (
              <button key={h.id} type="button" role="tab" className="pxc-pestana" aria-selected={h.id === hoja.id} onClick={() => setHojaId(h.id)}>{h.nombre}</button>
            ))}
            <span className="pxc-cuenta">{intFmt(filas.length)} de {intFmt(hoja.filas.length)} filas</span>
          </div>
          {t.falta > 0 && datos && !datos.con_faltantes && (
            <p className="pxc-nota">Para guardar qué se hace con cada faltante (cambiar, esperar o devolver) falta activar esa tabla en esta instancia.</p>
          )}
          {hoja.id === 'stock' && (
            <p className="pxc-nota">«Tengo para repartir» empieza con el stock del sistema. Escribe lo que de verdad te llegó: el reparto cambia al instante y {enServidor ? 'queda guardado para todo el equipo' : 'se recuerda solo en este navegador'}, para esta selección de campañas.</p>
          )}
        </div>
      )}
      <Modal open={!!cambio} width="sm" title="Cambiar por otro perfume" onClose={guardando ? undefined : () => setCambio(null)}
        footer={<div className="pxc-modal-pie">
          <Button onClick={() => setCambio(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={confirmarCambio} disabled={guardando || !candidatos.length}>{guardando ? 'Guardando…' : 'Guardar cambio'}</Button>
        </div>}>
        {cambio && (
          <div className="pxc-modal">
            <p>A <b>{cambio.fila.cliente || cambio.fila.celular || 'este cliente'}</b> le {cambio.fila.falta === 1 ? 'falta' : 'faltan'} <b>{intFmt(cambio.fila.falta)}</b> de <b>{cambio.fila.perfume}</b>.</p>
            {candidatos.length ? (
              <Field label="Se cambia por">
                <select value={cambio.reemplazo} onChange={(e) => setCambio({ ...cambio, reemplazo: e.target.value })}>
                  <option value="">Elige un perfume…</option>
                  {candidatos.map((p) => <option key={p.clave} value={p.clave}>{p.nombre} · sobran {intFmt(p.sobra)}</option>)}
                </select>
              </Field>
            ) : (
              <p className="pxc-nota">No sobra ningún perfume para ofrecer el cambio. Revisa la hoja Stock o elige esperar o devolver.</p>
            )}
          </div>
        )}
      </Modal>
    </section>
  );
}
