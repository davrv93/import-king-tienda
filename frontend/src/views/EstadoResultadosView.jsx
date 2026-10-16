// Estado de resultados: presupuesto contra real, por mes y acumulado del año.
//
// Responde la pregunta del dueño: «gano 10 mil, la materia prima me cuesta 7 mil
// — ¿me conviene?». Para eso la utilidad se parte en dos:
//
//   Ventas − Costo de ventas   = UTILIDAD BRUTA   (¿el producto deja margen?)
//   Utilidad bruta − Gastos op = UTILIDAD NETA    (¿el negocio deja plata?)
//
// El costo de ventas real se cruza además contra el costo de los LOTES, que es
// donde una compra deja el precio pagado. Cuando ese costeo no cubre lo vendido
// no se muestra un margen a medias: se dice cuánto cubre.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, Badge, Button, money, useToast } from '../core/shared.jsx';
import { Kpi, useDialog } from '../components/ui.jsx';
import { useRouteTab } from '../core/routeState.js';

const periodoActual = () => new Date().toISOString().slice(0, 7);
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const etiquetaPeriodo = (p) => {
  const [a, m] = String(p || '').split('-');
  return MESES[Number(m) - 1] ? `${MESES[Number(m) - 1]} ${a}` : (p || '—');
};

// null significa «no se puede calcular», que no es lo mismo que cero. Se dibuja
// como raya para que nadie lo lea como un importe.
const S = (v) => (v === null || v === undefined ? '—' : money(v));
const pct = (v) => (v === null || v === undefined ? '—' : `${v}%`);

// Diferencia con signo. En costos y gastos, pasarse es malo; en ventas y
// utilidades, quedarse corto es lo malo — de ahí `bueno_si_sube`.
function Dif({ valor, bueno_si_sube = false }) {
  if (valor === null || valor === undefined) return <span style={{ color: 'var(--muted)' }}>—</span>;
  if (Math.abs(valor) < 0.005) return <span style={{ color: 'var(--muted)' }}>0.00</span>;
  const sube = valor > 0;
  const bien = bueno_si_sube ? sube : !sube;
  return (
    <span style={{ color: bien ? '#15803d' : '#b91c1c', fontWeight: 600 }}>
      {sube ? '+' : '−'}{money(Math.abs(valor)).replace('S/', '').trim()}
    </span>
  );
}

function Barra({ pct: p, excedido }) {
  const v = Math.min(100, Math.max(0, Number(p) || 0));
  const color = excedido ? '#dc2626' : v >= 85 ? '#b45309' : 'var(--primary)';
  return (
    <div style={{ background: 'var(--line)', borderRadius: 999, height: 7, overflow: 'hidden', minWidth: 64 }}>
      <div style={{ width: `${v}%`, height: '100%', background: color, transition: 'width .2s' }} />
    </div>
  );
}

/* ── Filas de la tabla ──────────────────────────────────────────────────── */

const TD = { padding: '7px 10px', borderBottom: '1px solid var(--line)', fontSize: 13 };
const NUM = { ...TD, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

function FilaLinea({ l }) {
  return (
    <tr>
      <td style={{ ...TD, paddingLeft: 26 }}>
        {l.linea}
        {l.tipo ? <span style={{ color: 'var(--muted)', fontSize: 11, marginLeft: 7 }}>{l.tipo}</span> : null}
      </td>
      <td style={NUM}>{S(l.presupuestado)}</td>
      <td style={NUM}>{S(l.real)}</td>
      <td style={NUM}><Dif valor={l.diferencia} /></td>
      <td style={{ ...TD, width: 120 }}>
        {l.avance_pct === null
          ? <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>sin presupuesto</span>
          : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Barra pct={l.avance_pct} excedido={l.excedido} />
              <span style={{ fontSize: 11.5, color: l.excedido ? '#b91c1c' : 'var(--muted)', minWidth: 38, textAlign: 'right' }}>
                {l.avance_pct}%
              </span>
            </div>
          )}
      </td>
    </tr>
  );
}

function FilaSeccion({ titulo }) {
  return (
    <tr>
      <td colSpan={5} style={{ ...TD, fontSize: 10.5, letterSpacing: '.05em', textTransform: 'uppercase',
        color: 'var(--muted)', fontWeight: 700, paddingTop: 14, borderBottom: 'none' }}>
        {titulo}
      </td>
    </tr>
  );
}

function FilaSubtotal({ titulo, pres, real, dif }) {
  return (
    <tr>
      <td style={{ ...TD, paddingLeft: 26, fontWeight: 600 }}>{titulo}</td>
      <td style={{ ...NUM, fontWeight: 600 }}>{S(pres)}</td>
      <td style={{ ...NUM, fontWeight: 600 }}>{S(real)}</td>
      <td style={NUM}><Dif valor={dif} /></td>
      <td style={TD} />
    </tr>
  );
}

// Las dos filas que el negocio realmente mira.
function FilaUtilidad({ titulo, u, destacada }) {
  const fondo = destacada ? 'rgba(15,118,110,.07)' : 'var(--panel-2, rgba(0,0,0,.02))';
  return (
    <tr style={{ background: fondo }}>
      <td style={{ ...TD, fontWeight: 700, borderTop: '2px solid var(--line)', borderBottom: '2px solid var(--line)' }}>
        {titulo}
        {u.motivo ? <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>{u.motivo}</div> : null}
      </td>
      <td style={{ ...NUM, fontWeight: 700, borderTop: '2px solid var(--line)', borderBottom: '2px solid var(--line)' }}>{S(u.presupuestado)}</td>
      <td style={{ ...NUM, fontWeight: 700, borderTop: '2px solid var(--line)', borderBottom: '2px solid var(--line)' }}>{S(u.real)}</td>
      <td style={{ ...NUM, borderTop: '2px solid var(--line)', borderBottom: '2px solid var(--line)' }}>
        <Dif valor={u.diferencia} bueno_si_sube />
      </td>
      <td style={{ ...TD, borderTop: '2px solid var(--line)', borderBottom: '2px solid var(--line)', fontSize: 12, color: 'var(--muted)' }}>
        {u.margen_real === null ? '' : `${u.margen_real}% margen`}
      </td>
    </tr>
  );
}

/* ── Vista ──────────────────────────────────────────────────────────────── */

export function EstadoResultadosView({ toast: toastProp, navigate, routeParams }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'estado_resultados', defaultTab: 'mes' }); // pestaña en la ruta: 'estado_resultados/<tab>'
  const [periodo, setPeriodo] = useState(periodoActual());
  const [anio, setAnio] = useState(new Date().getFullYear());
  const [mes, setMes] = useState(null);
  const [anual, setAnual] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const cargar = useCallback(async () => {
    setCargando(true); setError('');
    try {
      if (tab === 'mes') {
        setMes(await apiFetch(`/apphub/apps/estado-resultados/resumen?periodo=${periodo}`));
      } else {
        setAnual(await apiFetch(`/apphub/apps/estado-resultados/acumulado?anio=${anio}`));
      }
    } catch (e) {
      setError(e?.message || 'No se pudo cargar el estado de resultados.');
    } finally {
      setCargando(false);
    }
  }, [tab, periodo, anio]);

  useEffect(() => { cargar(); }, [cargar]);

  const clasificar = async (linea, naturaleza) => {
    try {
      await apiFetch('/apphub/apps/estado-resultados/clasificar', {
        method: 'POST', body: JSON.stringify({ id: linea.id, naturaleza }),
      });
      aviso(`«${linea.linea}» quedó como ${naturaleza === 'costo_venta' ? 'costo de ventas' : 'gasto operativo'}.`);
      cargar();
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo clasificar', text: e?.message || 'Intentá de nuevo.' });
    }
  };

  // Punto de equilibrio: cuánto hay que vender para no perder. Solo tiene
  // sentido con gastos fijos cargados y un margen bruto positivo.
  const equilibrio = useMemo(() => {
    if (!mes) return null;
    const fijos = (mes.gastos_operativos?.lineas || [])
      .filter((l) => l.tipo === 'fijo').reduce((a, l) => a + (l.real || 0), 0);
    const margen = mes.utilidad_bruta?.margen_real;
    if (!fijos || !margen || margen <= 0) return null;
    return { monto: fijos / (margen / 100), alcanzado: (mes.ventas?.real || 0) >= fijos / (margen / 100) };
  }, [mes]);

  const sinClasificar = mes?.sin_clasificar || [];

  return (
    <>
      {dialogEl}
      <section className="panel span-12">

        <div className="panel-head">
          <div>
            <h2>Estado de resultados</h2>
            <p className="muted">
              Presupuesto contra real, por línea. Ventas menos costo de ventas da la utilidad
              bruta; menos los gastos operativos, la neta.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {tab === 'mes' ? (
              <input type="month" value={periodo} style={{ width: 'auto', padding: '6px 8px' }}
                onChange={(e) => setPeriodo(e.target.value || periodoActual())} />
            ) : (
              <select value={anio} onChange={(e) => setAnio(Number(e.target.value))}
                style={{ width: 'auto', padding: '6px 8px' }}>
                {[0, 1, 2].map((dd) => {
                  const a = new Date().getFullYear() - dd;
                  return <option key={a} value={a}>{a}</option>;
                })}
              </select>
            )}
            <Button size="sm" onClick={cargar} disabled={cargando}>{cargando ? '…' : 'Actualizar'}</Button>
          </div>
        </div>

        {anual && tab === 'anual' ? (
          <section className="kpi-grid">
            <Kpi title={`Ventas ${anual.anio}`} value={S(anual.total?.ventas?.real)}
              detail={`${anual.meses_con_datos} ${anual.meses_con_datos === 1 ? 'mes' : 'meses'} con movimiento`} />
            <Kpi title="Utilidad bruta acumulada" value={S(anual.total?.utilidad_bruta?.real)}
              detail={anual.total?.utilidad_bruta?.margen_real !== null && anual.total?.utilidad_bruta?.margen_real !== undefined
                ? `${anual.total.utilidad_bruta.margen_real}% de margen` : 'Sin costo de ventas declarado'}
              tone={anual.total?.utilidad_bruta?.real === null ? 'neutral'
                : anual.total?.utilidad_bruta?.real < 0 ? 'danger' : 'success'} />
            <Kpi title="Utilidad neta acumulada" value={S(anual.total?.utilidad_neta?.real)}
              detail={anual.total?.utilidad_neta?.margen_real !== null && anual.total?.utilidad_neta?.margen_real !== undefined
                ? `${anual.total.utilidad_neta.margen_real}% de margen` : 'Sin costo de ventas declarado'}
              tone={anual.total?.utilidad_neta?.real === null ? 'neutral'
                : anual.total?.utilidad_neta?.real < 0 ? 'danger' : 'success'} />
            <Kpi title="Gastos operativos" value={S(anual.total?.gastos_operativos?.real)}
              detail={`Presupuestado ${S(anual.total?.gastos_operativos?.presupuestado)}`}
              tone={(anual.total?.gastos_operativos?.real || 0) > (anual.total?.gastos_operativos?.presupuestado || 0) ? 'warning' : 'neutral'} />
          </section>
        ) : null}

        {mes && tab === 'mes' ? (
          <section className="kpi-grid">
            <Kpi title="Ventas del mes" value={S(mes.ventas.real)}
              detail={mes.ventas.presupuestado > 0 ? `Meta ${S(mes.ventas.presupuestado)}` : 'Sin meta definida'}
              tone={mes.ventas.presupuestado > 0 && mes.ventas.real >= mes.ventas.presupuestado ? 'success' : 'neutral'} />
            <Kpi title="Utilidad bruta" value={S(mes.utilidad_bruta.real)}
              detail={mes.utilidad_bruta.margen_real !== null
                ? `${mes.utilidad_bruta.margen_real}% de margen`
                : (mes.utilidad_bruta.motivo || 'No calculable')}
              tone={mes.utilidad_bruta.real === null ? 'neutral' : mes.utilidad_bruta.real < 0 ? 'danger' : 'success'} />
            <Kpi title="Utilidad neta" value={S(mes.utilidad_neta.real)}
              detail={mes.utilidad_neta.margen_real !== null
                ? `${mes.utilidad_neta.margen_real}% de margen`
                : (mes.utilidad_neta.motivo || 'No calculable')}
              tone={mes.utilidad_neta.real === null ? 'neutral' : mes.utilidad_neta.real < 0 ? 'danger' : 'success'} />
            {equilibrio ? (
              <Kpi title="Punto de equilibrio" value={money(equilibrio.monto)}
                detail={equilibrio.alcanzado ? 'Alcanzado este mes' : 'Todavía no alcanzado'}
                tone={equilibrio.alcanzado ? 'success' : 'warning'} />
            ) : null}
          </section>
        ) : null}

        <div className="cash-tabs" style={{ margin: '10px 0' }}>
          {[['mes', 'Mes'], ['anual', 'Acumulado del año']].map(([k, l]) => (
            <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>

        {/* Líneas sin clasificar: bloquean una lectura correcta de la utilidad */}
        {tab === 'mes' && sinClasificar.length > 0 ? (
          <div style={{ border: '1px solid #fde68a', background: '#fef3c7', borderRadius: 10, padding: '12px 14px' }}>
            <div style={{ fontSize: 13, color: '#92400e', fontWeight: 600, marginBottom: 3 }}>
              {sinClasificar.length} línea{sinClasificar.length > 1 ? 's' : ''} sin clasificar
            </div>
            <div style={{ fontSize: 12, color: '#92400e', marginBottom: 10, lineHeight: 1.5 }}>
              Mientras falte clasificarlas no entran en el cálculo: una línea de materia prima contada
              como gasto operativo movería la utilidad bruta sin que se note.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {sinClasificar.map((l) => (
                <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 12.5, color: '#78350f' }}>{l.linea}</b>
                  <span style={{ fontSize: 12, color: '#92400e' }}>{money(l.presupuestado)}</span>
                  <Button size="sm" onClick={() => clasificar(l, 'costo_venta')}>Es costo de ventas</Button>
                  <Button size="sm" onClick={() => clasificar(l, 'gasto_operativo')}>Es gasto operativo</Button>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {error ? (
          <div style={{ border: '1px solid #fecaca', background: '#fee2e2', color: '#991b1b',
            borderRadius: 10, padding: '11px 14px', fontSize: 13 }}>{error}</div>
        ) : null}

        {cargando ? (
          <div style={{ padding: 30, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>Calculando…</div>
        ) : tab === 'mes' && mes ? (
          <MesTabla d={mes} />
        ) : tab === 'anual' && anual ? (
          <AnualTabla d={anual} />
        ) : null}
      </section>
    </>
  );
}

/* ── Tabla del mes ──────────────────────────────────────────────────────── */

function MesTabla({ d }) {
  const c = d.costeo || {};
  const gop = d.gastos_operativos || {};

  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, overflow: 'hidden', background: 'var(--panel)' }}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
          <thead>
            <tr>
              {['Línea', 'Presupuestado', 'Real', 'Diferencia', 'Avance'].map((h, i) => (
                <th key={h} style={{ textAlign: i === 0 || i === 4 ? 'left' : 'right', fontSize: 10, textTransform: 'uppercase',
                  letterSpacing: '.04em', color: 'var(--muted)', padding: '9px 10px',
                  borderBottom: '1px solid var(--line)', fontWeight: 700 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style={{ ...TD, fontWeight: 700 }}>VENTAS</td>
              <td style={{ ...NUM, fontWeight: 600 }}>{S(d.ventas.presupuestado)}</td>
              <td style={{ ...NUM, fontWeight: 600 }}>{S(d.ventas.real)}</td>
              <td style={NUM}>
                <Dif valor={d.ventas.presupuestado > 0 ? d.ventas.real - d.ventas.presupuestado : null} bueno_si_sube />
              </td>
              <td style={TD} />
            </tr>

            <FilaSeccion titulo="Costo de ventas" />
            {(d.costo_ventas.lineas || []).map((l) => <FilaLinea key={l.id} l={l} />)}
            {(d.costo_ventas.lineas || []).length === 0 ? (
              <tr><td colSpan={5} style={{ ...TD, paddingLeft: 26, color: 'var(--muted)', fontSize: 12.5 }}>
                Ninguna línea marcada como costo de ventas.
              </td></tr>
            ) : (
              <FilaSubtotal titulo="Subtotal" pres={d.costo_ventas.presupuestado} real={d.costo_ventas.real}
                dif={d.costo_ventas.real - d.costo_ventas.presupuestado} />
            )}

            <FilaUtilidad titulo="UTILIDAD BRUTA" u={d.utilidad_bruta} destacada />

            <FilaSeccion titulo="Gastos operativos" />
            {(gop.lineas || []).map((l) => <FilaLinea key={l.id} l={l} />)}
            {gop.caja_chica > 0 ? (
              <tr>
                <td style={{ ...TD, paddingLeft: 26, color: 'var(--muted)' }}>
                  Gastos pagados por caja <span style={{ fontSize: 11 }}>(caja chica)</span>
                </td>
                <td style={NUM}>—</td>
                <td style={NUM}>{money(gop.caja_chica)}</td>
                <td style={NUM} /><td style={TD} />
              </tr>
            ) : null}
            {gop.sin_linea > 0 ? (
              <tr>
                <td style={{ ...TD, paddingLeft: 26, color: 'var(--muted)' }}>Gastos sin línea asignada</td>
                <td style={NUM}>—</td>
                <td style={NUM}>{money(gop.sin_linea)}</td>
                <td style={NUM} /><td style={TD} />
              </tr>
            ) : null}
            <FilaSubtotal titulo="Subtotal" pres={gop.presupuestado} real={gop.real}
              dif={gop.real - gop.presupuestado} />

            <FilaUtilidad titulo="UTILIDAD NETA" u={d.utilidad_neta} destacada />
          </tbody>
        </table>
      </div>

      {/* Cruce contra el costo real de los lotes */}
      <div style={{ borderTop: '1px solid var(--line)', padding: '11px 14px', fontSize: 12.5,
        color: 'var(--muted)', lineHeight: 1.6, background: 'var(--panel-2, rgba(0,0,0,.015))' }}>
        {c.disponible ? (
          <>
            Contraste: costeando lo vendido con el precio pagado por cada <b>lote</b>, la utilidad bruta
            fue <b style={{ color: 'var(--fg, inherit)' }}>{money(c.utilidad_bruta)}</b> ({c.margen_pct}% de margen)
            sobre {money(c.ventas_con_costo)} costeados.
            {' '}<Badge tone="ok">cobertura {c.cobertura_pct}%</Badge>
          </>
        ) : c.cobertura_pct !== null && c.cobertura_pct > 0 ? (
          <>
            El costeo por lotes cubre solo el <b>{c.cobertura_pct}%</b> de lo vendido
            ({c.items_sin_costo} de {c.items} ítems sin costo de lote), así que no se muestra un margen
            que estaría calculado a medias. Carga el costo en los lotes al recepcionar la compra.
          </>
        ) : (
          <>
            No hay costo cargado en los lotes de este período, así que el margen real no se puede
            contrastar. El costo se registra al recepcionar la compra, y es por unidad de venta.
          </>
        )}
      </div>
    </div>
  );
}

/**
 * En qué se va cada sol vendido, mes a mes. La tabla dice cuánto; esto dice si
 * la estructura mejora o empeora, que es lo que no se ve leyendo cifras sueltas.
 * Las barras se escalan contra el mes de más venta, así se compara tamaño y
 * composición en la misma lectura.
 */
function Composicion({ meses }) {
  const tope = Math.max(...meses.map((m) => m.ventas.real || 0), 1);
  const TRAMOS = [
    ['costo_ventas', 'Costo de ventas', '#b3122e'],
    ['gastos_operativos', 'Gastos operativos', '#d97706'],
  ];

  return (
    <div style={{ padding: '14px 16px 4px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13 }}>En qué se va cada mes</b>
        <div style={{ display: 'flex', gap: 12, marginLeft: 'auto', flexWrap: 'wrap' }}>
          {[...TRAMOS, ['neta', 'Utilidad neta', '#15803d']].map(([k, txt, color]) => (
            <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--muted)' }}>
              <i style={{ width: 9, height: 9, borderRadius: 2, background: color, display: 'inline-block' }} />
              {txt}
            </span>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
        {meses.map((m) => {
          const v = m.ventas.real || 0;
          const ancho = (x) => `${Math.max(0, (x / tope) * 100)}%`;
          const neta = m.utilidad_neta.real;
          return (
            <div key={m.periodo} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 11.5, color: 'var(--muted)', width: 30, flex: 'none' }}>
                {MES_CORTO[Number(String(m.periodo).split('-')[1]) - 1]}
              </span>
              <div style={{ flex: 1, display: 'flex', height: 16, borderRadius: 4, overflow: 'hidden',
                background: 'var(--line)', minWidth: 120 }}>
                {TRAMOS.map(([k, txt, color]) => (
                  <div key={k} title={`${txt}: ${money(m[k].real || 0)}`}
                    style={{ width: ancho(m[k].real || 0), background: color }} />
                ))}
                {neta !== null && neta > 0 ? (
                  <div title={`Utilidad neta: ${money(neta)}`} style={{ width: ancho(neta), background: '#15803d' }} />
                ) : null}
              </div>
              <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums', width: 88, textAlign: 'right',
                flex: 'none', color: 'var(--muted)' }}>
                {money(v)}
              </span>
              <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums', width: 46, textAlign: 'right',
                flex: 'none', fontWeight: 600, color: neta !== null && neta < 0 ? '#b91c1c' : '#15803d' }}>
                {pct(m.utilidad_neta.margen_real)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Tabla del acumulado ────────────────────────────────────────────────── */

function AnualTabla({ d }) {
  const meses = (d.meses || []).filter((m) => m.con_datos);
  const t = d.total || {};

  if (!meses.length) {
    return (
      <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 30, textAlign: 'center',
        color: 'var(--muted)', fontSize: 13, background: 'var(--panel)' }}>
        Todavía no hay meses con movimiento en {d.anio}.
      </div>
    );
  }

  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, overflow: 'hidden', background: 'var(--panel)' }}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 680 }}>
          <thead>
            <tr>
              {['Mes', 'Ventas', 'Costo de ventas', 'Utilidad bruta', 'Gastos operativos', 'Utilidad neta', 'Margen'].map((h, i) => (
                <th key={h} style={{ textAlign: i === 0 ? 'left' : 'right', fontSize: 10, textTransform: 'uppercase',
                  letterSpacing: '.04em', color: 'var(--muted)', padding: '9px 10px',
                  borderBottom: '1px solid var(--line)', fontWeight: 700 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {meses.map((m) => {
              const mm = Number(String(m.periodo).split('-')[1]);
              return (
                <tr key={m.periodo}>
                  <td style={TD}>{MES_CORTO[mm - 1] || m.periodo}</td>
                  <td style={NUM}>{S(m.ventas.real)}</td>
                  <td style={NUM}>{S(m.costo_ventas.real)}</td>
                  <td style={{ ...NUM, fontWeight: 600 }}>{S(m.utilidad_bruta.real)}</td>
                  <td style={NUM}>{S(m.gastos_operativos.real)}</td>
                  <td style={{ ...NUM, fontWeight: 600,
                    color: m.utilidad_neta.real !== null && m.utilidad_neta.real < 0 ? '#b91c1c' : 'inherit' }}>
                    {S(m.utilidad_neta.real)}
                  </td>
                  <td style={{ ...NUM, color: 'var(--muted)', fontSize: 12 }}>{pct(m.utilidad_neta.margen_real)}</td>
                </tr>
              );
            })}
            <tr style={{ background: 'rgba(15,118,110,.07)' }}>
              {[
                `${d.anio} · ${meses.length} ${meses.length === 1 ? 'mes' : 'meses'}`,
                S(t.ventas?.real), S(t.costo_ventas?.real), S(t.utilidad_bruta?.real),
                S(t.gastos_operativos?.real), S(t.utilidad_neta?.real), pct(t.utilidad_neta?.margen_real),
              ].map((v, i) => (
                <td key={i} style={{ ...(i === 0 ? TD : NUM), fontWeight: 700,
                  borderTop: '2px solid var(--line)', borderBottom: 'none' }}>{v}</td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      <div style={{ borderTop: '1px solid var(--line)' }}>
        <Composicion meses={meses} />
      </div>

      <div style={{ borderTop: '1px solid var(--line)', padding: '11px 14px', fontSize: 12.5,
        color: 'var(--muted)', lineHeight: 1.6, background: 'var(--panel-2, rgba(0,0,0,.015))' }}>
        Solo se listan los meses con movimiento. Un mes sin cargar no aparece como pérdida:
        aparece como lo que es, un mes sin datos.
        {d.costeo?.cobertura_pct !== null && d.costeo?.cobertura_pct !== undefined
          ? ` El costeo por lotes cubre el ${d.costeo.cobertura_pct}% de lo vendido en el año.`
          : ''}
      </div>
    </div>
  );
}

export default EstadoResultadosView;
