// ══════════════════════════════════════════════════════════════════════════
// InicioMovil — el día en una pantalla, para quien abre la app de pie.
//
// Sustituye al Dashboard SOLO por debajo de 640px (App.jsx lo elige con
// useEsMovil()). En escritorio no cambia nada. Sigue la mesa «Inicio» del
// lienzo «Botica Lima Móvil»: saludo, «Vendido hoy» con su origen, y
// «Necesita tu atención» con destino en cada tarjeta.
//
// CADA CIFRA DICE DE DÓNDE SALE. Todo viene de GET /reports/financial-dashboard
// —el mismo endpoint que el Dashboard de escritorio— y de lo que el armazón ya
// tiene en memoria (caja abierta, alertas DIGEMID). No se calcula nada que el
// backend no calcule ya, salvo dos sumas que se explican en pantalla:
//   · ticket promedio = vendido hoy / tickets de hoy
//   · «en riesgo»     = Σ stock × costo de los lotes que vencen en 30 días
//
// Y NADA DE CEROS DE RELLENO. Un día sin ventas no dice «S/ 0.00»: dice que
// todavía no hay ventas y qué hacer.
// ══════════════════════════════════════════════════════════════════════════
import '../../styles/vistas/inicio-movil.css';
import React, { useEffect, useMemo, useState } from 'react';
import { apiFetch, apiCopiaGuardada } from '../../core/shared.jsx';
import { marcarVistaLista } from '../../core/vistaLista.js';

const money = (v) => `S/ ${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const entero = (v) => Number(v || 0).toLocaleString('es-PE');

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];

function saludo(fecha) {
  const h = fecha.getHours();
  if (h < 12) return 'Buen día';
  if (h < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

function horaDe(valor) {
  if (!valor) return null;
  const d = new Date(String(valor).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Línea del gráfico: los totales por hora del día, a una escala común. */
function Tendencia({ puntos }) {
  const vals = puntos.map((p) => Number(p.total || 0));
  if (vals.length < 2 || vals.every((v) => v === 0)) return null;
  const max = Math.max(...vals);
  const W = 320, H = 44, pad = 2;
  const x = (i) => (i / (vals.length - 1)) * W;
  const y = (v) => H - pad - (v / max) * (H - pad * 2);
  const linea = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const area = `${linea} L${W} ${H} L0 ${H} Z`;
  return (
    <svg className="mv-inicio-tendencia" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={area} className="mv-inicio-tendencia-area" />
      <path d={linea} className="mv-inicio-tendencia-linea" />
    </svg>
  );
}

function Atencion({ icono, tono, titulo, detalle, onClick }) {
  return (
    <button type="button" className={`mv-inicio-atencion tono-${tono}`} onClick={onClick}>
      <span className="mv-inicio-atencion-ico" aria-hidden="true">{icono}</span>
      <span className="mv-inicio-atencion-texto">
        <span className="mv-inicio-atencion-titulo">{titulo}</span>
        {detalle && <span className="mv-inicio-atencion-detalle">{detalle}</span>}
      </span>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
    </button>
  );
}

export function InicioMovil({ currentUser, cashSession, digemidAlerts = [], navigate, activeCompany }) {
  const [estado, setEstado] = useState('cargando'); // cargando | copia | listo | error
  const [datos, setDatos] = useState(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vivo = true;
    let fresco = false;
    setEstado('cargando');
    // O6: la última copia guardada mientras llegan las cifras frescas.
    if (intento === 0) {
      apiCopiaGuardada('/reports/financial-dashboard').then((copia) => {
        if (!vivo || fresco || !copia || typeof copia !== 'object') return;
        setDatos(copia);
        setEstado('copia');
      });
    }
    // Cifras (o el error) en pantalla: abre la puerta de la precarga en
    // segundo plano si el inicio es la vista de aterrizaje (core/vistaLista.js).
    const pintado = () => requestAnimationFrame(() => setTimeout(() => marcarVistaLista('dashboard'), 0));
    apiFetch('/reports/financial-dashboard')
      .then((r) => { fresco = true; if (vivo) { setDatos(r || {}); setEstado('listo'); } })
      .catch(() => { fresco = true; if (vivo) setEstado((e) => (e === 'copia' ? 'copia' : 'error')); })
      .finally(pintado);
    return () => { vivo = false; };
  }, [intento]);

  const ahora = new Date();
  const nombre = String(currentUser?.name || '').trim().split(' ')[0];
  const fechaLarga = `${DIAS[ahora.getDay()]} ${ahora.getDate()} de ${MESES[ahora.getMonth()]}`;
  const fechaTexto = fechaLarga.charAt(0).toUpperCase() + fechaLarga.slice(1);

  const cajaAbierta = cashSession?.status === 'open';
  const desde = horaDe(cashSession?.openedAt || cashSession?.opened_at);

  const hoy = datos?.periods?.today || null;
  const vendido = Number(hoy?.sales_total || 0);
  const tickets = Number(hoy?.tickets || 0);
  const promedio = tickets > 0 ? vendido / tickets : null;
  // Utilidad = venta − costo de lo vendido (el costo sale de la ficha de cada producto;
  // sin costo cargado cuenta como 0, por eso la utilidad sale alta hasta completarlos).
  const utilHoy = Number(hoy?.gross_profit || 0);
  const mes = datos?.periods?.month || null;
  const ventasMes = Number(mes?.sales_total || 0);
  const utilMes = Number(mes?.gross_profit || 0);
  const costoMes = Number(mes?.cogs || 0);
  const margenMes = Number(mes?.gross_margin_pct || 0);
  const ticketsMes = Number(mes?.tickets || 0);
  const pctCosto = ventasMes > 0 ? Math.min(100, Math.max(0, (costoMes / ventasMes) * 100)) : 0;
  const tendencia = Array.isArray(datos?.lists?.sales_trend_day) ? datos.lists.sales_trend_day : [];

  // Ayer: el penúltimo día de la tendencia semanal, si el backend la manda.
  // Sin dos puntos no hay comparación, y entonces no se pinta ninguna.
  const variacion = useMemo(() => {
    const sem = Array.isArray(datos?.lists?.sales_trend_week) ? datos.lists.sales_trend_week : [];
    if (sem.length < 2) return null;
    const ayer = Number(sem[sem.length - 2]?.total || 0);
    if (ayer <= 0) return null;
    return Math.round(((vendido - ayer) / ayer) * 100);
  }, [datos, vendido]);

  const vencen = Array.isArray(datos?.lists?.expiring_30) ? datos.lists.expiring_30 : [];
  const enRiesgo = vencen.reduce((acc, l) => acc + Number(l.stock || 0) * Number(l.cost || 0), 0);
  const sinStock = Number(datos?.alerts?.out_stock_count || 0);
  const alertasDigemid = Array.isArray(digemidAlerts) ? digemidAlerts.length : 0;

  const atenciones = [];
  if (alertasDigemid > 0) atenciones.push({ icono: '🚨', tono: 'danger', titulo: alertasDigemid === 1 ? 'Alerta DIGEMID activa' : `${alertasDigemid} alertas DIGEMID activas`, detalle: 'Revisa qué lotes afectan a tu stock', vista: 'digemid' });
  if (vencen.length > 0) atenciones.push({ icono: '⏳', tono: 'warning', titulo: `${entero(vencen.length)} ${vencen.length === 1 ? 'lote vence' : 'lotes vencen'} en 30 días`, detalle: enRiesgo > 0 ? `${money(enRiesgo)} al costo` : null, vista: 'inventory' });
  if (sinStock > 0) atenciones.push({ icono: '📦', tono: 'info', titulo: `${entero(sinStock)} ${sinStock === 1 ? 'producto sin stock' : 'productos sin stock'}`, detalle: 'Stock físico en cero', vista: 'inventory' });
  if (!cajaAbierta) atenciones.push({ icono: '💰', tono: 'muted', titulo: 'La caja está cerrada', detalle: 'Ábrela para poder vender', vista: 'cash' });

  const ir = (vista) => { if (typeof navigate === 'function') navigate(vista); };
  const iniciales = nombre ? nombre.slice(0, 2).toUpperCase() : '·';
  const sede = activeCompany?.nombre_comercial || activeCompany?.name || '';

  return (
    <div className="mv-inicio" data-estado={estado}>
      <header className="mv-inicio-cab">
        <span className="mv-inicio-sede" title={sede}>{sede || 'Inicio'}</span>
        <button type="button" className="mv-inicio-avatar" aria-label="Mi cuenta" onClick={() => ir('settings')}>{iniciales}</button>
      </header>

      <div className="mv-inicio-saludo">
        <h1>{saludo(ahora)}{nombre ? `, ${nombre}` : ''}</h1>
        <p>{fechaTexto} · {cajaAbierta ? (desde ? `caja abierta desde las ${desde}` : 'caja abierta') : 'caja cerrada'}</p>
      </div>

      <section className="mv-inicio-tarjeta" aria-busy={estado === 'cargando'}>
        <div className="mv-inicio-etiqueta">
          Vendido hoy
          {estado === 'copia' && <> <span className="badge info" role="status">Copia guardada · actualizando…</span></>}
        </div>
        {estado === 'cargando' && (
          <div className="mv-inicio-esqueleto" aria-hidden="true"><i style={{ width: '58%' }} /><i style={{ width: '100%', height: 44 }} /><i style={{ width: '40%' }} /></div>
        )}
        {estado === 'error' && (
          <div className="mv-inicio-fallo">
            <strong>No se pudo cargar el resumen del día</strong>
            <p>El servidor no respondió. Nada se perdió: es solo la lectura.</p>
            <button type="button" className="btn primary" onClick={() => setIntento((n) => n + 1)}>Reintentar</button>
          </div>
        )}
        {(estado === 'listo' || estado === 'copia') && tickets === 0 && vendido === 0 && (
          <div className="mv-inicio-vacio">
            <strong>Todavía no hay ventas hoy</strong>
            <p>{cajaAbierta ? 'En cuanto cobres la primera, aquí aparece el total y cómo va el día.' : 'Abre la caja para empezar a vender.'}</p>
            <button type="button" className="btn primary" onClick={() => ir(cajaAbierta ? 'pos' : 'cash')}>{cajaAbierta ? 'Ir a vender' : 'Abrir caja'}</button>
          </div>
        )}
        {(estado === 'listo' || estado === 'copia') && (tickets > 0 || vendido > 0) && (
          <>
            <div className="mv-inicio-cifra-fila">
              <div className="mv-inicio-cifra">{money(vendido)}</div>
              {variacion !== null && (
                <span className={`mv-inicio-variacion ${variacion >= 0 ? 'sube' : 'baja'}`} title="Frente a ayer, misma hora del cierre de datos">
                  {variacion >= 0 ? '↑' : '↓'} {Math.abs(variacion)}%
                </span>
              )}
            </div>
            <Tendencia puntos={tendencia} />
            <div className="mv-inicio-pie">
              <div><strong>{entero(tickets)}</strong><span>{tickets === 1 ? 'ticket' : 'tickets'}</span></div>
              <div><strong>{promedio !== null ? money(promedio) : '—'}</strong><span>ticket promedio</span></div>
              <div><strong className={utilHoy < 0 ? 'mv-neg' : 'mv-pos'}>{money(utilHoy)}</strong><span>utilidad</span></div>
            </div>
          </>
        )}
      </section>

      {(estado === 'listo' || estado === 'copia') && ventasMes > 0 && (
        <section className="mv-inicio-tarjeta mv-inicio-mes" aria-label="Este mes">
          <div className="mv-inicio-etiqueta">Este mes · {MESES[ahora.getMonth()]}</div>
          <dl className="mv-mes-cifras">
            <div><dt>Ventas</dt><dd>{money(ventasMes)}</dd><small>{entero(ticketsMes)} {ticketsMes === 1 ? 'venta' : 'ventas'}</small></div>
            <div><dt>Utilidad bruta</dt><dd className={utilMes < 0 ? 'mv-neg' : 'mv-pos'}>{money(utilMes)}</dd><small>margen {margenMes.toLocaleString('es-PE', { maximumFractionDigits: 1 })}%</small></div>
          </dl>
          <div className="mv-mes-barra" role="img" aria-label={`Costo ${Math.round(pctCosto)}% y utilidad ${Math.round(100 - pctCosto)}% de lo vendido`}>
            <i className="costo" style={{ width: `${pctCosto}%` }} /><i className="util" style={{ width: `${Math.max(0, 100 - pctCosto)}%` }} />
          </div>
          <div className="mv-mes-ley"><span><b className="costo" />{costoMes > 0 ? `Costo ${money(costoMes)}` : 'Sin costos cargados: la utilidad aún no es real'}</span><button type="button" className="mv-mes-link" onClick={() => ir('profitability')}>Ver rentabilidad →</button></div>
        </section>
      )}

      <section className="mv-inicio-seccion">
        <div className="mv-inicio-seccion-cab">
          <h2>Necesita tu atención</h2>
          {atenciones.length > 0 && <span>{atenciones.length}</span>}
        </div>
        {estado === 'cargando' && atenciones.length === 0 && (
          <div className="mv-inicio-esqueleto" aria-hidden="true"><i style={{ height: 64 }} /><i style={{ height: 64 }} /></div>
        )}
        {estado !== 'cargando' && atenciones.length === 0 && (
          <div className="mv-inicio-tranquilo">Nada urgente por ahora: sin productos en cero ni alertas pendientes.</div>
        )}
        {atenciones.map((a) => (
          <Atencion key={a.titulo} icono={a.icono} tono={a.tono} titulo={a.titulo} detalle={a.detalle} onClick={() => ir(a.vista)} />
        ))}
      </section>
    </div>
  );
}

export default InicioMovil;
