// ══════════════════════════════════════════════════════════════════════════
// CajaMovil — la caja del turno en un celular.
//
// Sustituye a la pestaña «Turno» de CashView SOLO por debajo de 640px. Sigue
// la mesa «Caja» del lienzo: el efectivo que debería haber en el cajón como
// protagonista, con la resta que lo produce escrita debajo; los últimos
// movimientos como lista; y dos acciones fijas abajo.
//
// NINGUNA aritmética propia. Las cifras llegan ya calculadas de CashView, que
// las deriva de `conciliation` del backend (la misma fuente que el arqueo):
//   esperado = fondo + ventas en efectivo + movimientos en efectivo aprobados
// Aquí sólo se ordenan y se pintan. Sin turno abierto manda abrirlo.
// ══════════════════════════════════════════════════════════════════════════
import React, { useMemo } from 'react';
import { Badge, Button, Field } from '../ui.jsx';
import { EsqueletoLista, VacioMovil } from './Estados.jsx';

const money = (v) => `S/ ${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const entero = (v) => Number(v || 0).toLocaleString('es-PE');
const hora = (v) => {
  const s = String(v || '');
  const m = s.match(/(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
};
const DOC = { factura: 'Factura', boleta: 'Boleta', nota_venta: 'Nota de venta', ticket: 'Ticket' };
const FUERA = ['anulado', 'devuelto', 'nota_credito_total'];

/** Cifra grande con los céntimos más pequeños, como la mesa. */
function Importe({ valor }) {
  const [ent, dec] = Number(valor || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).split('.');
  return <span className="mv-caja-importe">S/ {ent}<small>.{dec}</small></span>;
}

/** Ventas y movimientos del turno en una sola lista, lo último primero. */
export function rastroDelTurno({ ventas = [], movimientos = [], tipos = {}, medios = {} }) {
  const filas = [];
  for (const v of ventas) {
    const metodo = String(v.payment_method || v.method || 'efectivo');
    const fuera = FUERA.includes(String(v.status || ''));
    filas.push({
      id: `v-${v.id}`,
      cuando: v.created_at || v.issued_at || '',
      titulo: `${DOC[String(v.document_type || 'boleta')] || 'Comprobante'} ${v.number || v.id}`,
      detalle: `${hora(v.created_at)} · ${medios[metodo] || metodo}${metodo !== 'efectivo' && !fuera ? ' · no suma al efectivo' : ''}`,
      monto: Number(v.total || 0),
      tono: fuera ? 'anulada' : metodo === 'efectivo' ? 'entra' : 'neutro',
      signo: fuera ? '' : metodo === 'efectivo' ? '+' : '',
      icono: '↓',
      anulada: fuera,
    });
  }
  for (const m of movimientos) {
    const monto = Number(m.amount || 0);
    const pendiente = String(m.approval_status || '') === 'pending';
    filas.push({
      id: `m-${m.id || m.code}`,
      cuando: m.created_at || '',
      titulo: tipos[m.type] || m.type || 'Movimiento',
      detalle: `${hora(m.created_at)} · ${medios[m.method] || m.method || 'efectivo'}${m.reason ? ` · ${m.reason}` : ''}`,
      monto: Math.abs(monto),
      tono: monto < 0 ? 'sale' : 'entra',
      signo: monto < 0 ? '−' : '+',
      icono: monto < 0 ? '↑' : '↓',
      pendiente,
    });
  }
  return filas.sort((a, b) => String(b.cuando).localeCompare(String(a.cuando)));
}

export function CajaMovil({
  isOpen,
  current = {},
  loading = false,
  fondoInicial = 0,
  ventasEfectivo = 0,
  movsEfectivoNeto = 0,
  efectivoEsperado = 0,
  rows = [],
  movsDelTurno = [],
  ventas = [],
  ultimoCierre = null,
  tipos = {},
  medios = {},
  abrir = {},
  onRetiro,
  onCerrar,
  onHistorial,
}) {
  const efectivo = rows.find((r) => r.id === 'efectivo') || {};
  const nVentasEfectivo = Number(efectivo.transactions || 0);
  const movsEfectivo = movsDelTurno.filter((m) => String(m.method || 'efectivo') === 'efectivo' && !['pending', 'rejected'].includes(String(m.approval_status || '')));
  const nRetiros = movsEfectivo.filter((m) => Number(m.amount || 0) < 0).length;
  const nIngresos = movsEfectivo.filter((m) => Number(m.amount || 0) > 0).length;

  const rastro = useMemo(
    () => rastroDelTurno({ ventas, movimientos: movsDelTurno, tipos, medios }).slice(0, 8),
    [ventas, movsDelTurno, tipos, medios],
  );

  const cargandoTurno = loading && !current?.id && isOpen;

  return (
    <div className="mv-caja" data-abierta={isOpen ? '1' : '0'}>
      <header className="mv-caja-cab">
        <h1>Caja</h1>
        <button type="button" className="mv-caja-historial" aria-label="Historial de cierres" onClick={onHistorial}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
        </button>
      </header>

      {isOpen ? (
        <>
          <div className="mv-caja-banda">
            <span className="mv-caja-punto" aria-hidden="true" />
            <span>Abierta · turno de {current.opened_by_name || 'un cajero'}</span>
            <span className="mv-caja-banda-dcha">{hora(current.opened_at)}</span>
          </div>

          <section className="mv-caja-tarjeta" aria-busy={cargandoTurno}>
            <div className="mv-caja-etiqueta">Debería haber en caja</div>
            {cargandoTurno ? <EsqueletoLista filas={1} /> : (
              <>
                <Importe valor={efectivoEsperado} />
                <div className="mv-caja-cuenta">
                  <div><span>Fondo de apertura</span><strong>{money(fondoInicial)}</strong></div>
                  {(nVentasEfectivo > 0 || ventasEfectivo !== 0) && (
                    <div>
                      <span>Ventas en efectivo{nVentasEfectivo > 0 && <small> · {entero(nVentasEfectivo)}</small>}</span>
                      <strong className="entra">+ {money(ventasEfectivo)}</strong>
                    </div>
                  )}
                  {movsEfectivoNeto !== 0 && (
                    <div>
                      <span>{movsEfectivoNeto < 0 ? 'Retiros' : 'Ingresos'}{(nRetiros + nIngresos) > 0 && <small> · {entero(movsEfectivoNeto < 0 ? nRetiros : nIngresos)}</small>}</span>
                      <strong className={movsEfectivoNeto < 0 ? 'sale' : 'entra'}>{movsEfectivoNeto < 0 ? '−' : '+'} {money(Math.abs(movsEfectivoNeto))}</strong>
                    </div>
                  )}
                  {nVentasEfectivo === 0 && ventasEfectivo === 0 && movsEfectivoNeto === 0 && (
                    <p className="mv-caja-nota">Todavía no entró ni salió efectivo. Lo que hay es el fondo con el que abriste.</p>
                  )}
                </div>
              </>
            )}
          </section>

          <section className="mv-caja-seccion">
            <h2>Últimos movimientos</h2>
            {loading && rastro.length === 0 && <EsqueletoLista filas={3} />}
            {!loading && rastro.length === 0 && (
              <VacioMovil compacto titulo="Todavía no hay movimientos en este turno" texto="Cada venta, retiro o ingreso aparece aquí con su hora." />
            )}
            {rastro.length > 0 && (
              <div className="mv-caja-lista">
                {rastro.map((f) => (
                  <div className={`mv-caja-fila tono-${f.tono}`} key={f.id}>
                    <span className="mv-caja-fila-ico" aria-hidden="true">{f.icono}</span>
                    <span className="mv-caja-fila-texto">
                      <span className="mv-caja-fila-titulo">{f.titulo}{f.pendiente && <> <Badge type="warning">Espera aprobación</Badge></>}</span>
                      <span className="mv-caja-fila-detalle">{f.detalle}</span>
                    </span>
                    <span className={`mv-caja-fila-monto${f.anulada ? ' tachado' : ''}`}>{f.signo ? `${f.signo} ` : ''}{money(f.monto)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <footer className="mv-caja-pie">
            <Button onClick={onRetiro}>Registrar retiro</Button>
            <Button variant="primary" onClick={onCerrar}>Cerrar caja</Button>
          </footer>
        </>
      ) : (
        <>
          <section className="mv-caja-tarjeta">
            <VacioMovil
              icono="💰"
              titulo="No hay turno abierto"
              texto="El punto de venta no puede cobrar hasta que abras uno. Abre el turno con el efectivo con el que arrancas."
            />
            <div className="mv-caja-abrir">
              <Field label="Turno">
                <select value={abrir.shift} onChange={(e) => abrir.setShift?.(e.target.value)}>
                  <option>Mañana</option><option>Tarde</option><option>Noche</option><option>24 horas</option>
                </select>
              </Field>
              <Field label="Terminal">
                <input value={abrir.terminalCode || ''} onChange={(e) => abrir.setTerminalCode?.(e.target.value)} />
              </Field>
              <Field label="Fondo inicial S/">
                <input type="number" inputMode="decimal" step="0.01" value={abrir.openingAmount ?? ''} onChange={(e) => abrir.setOpeningAmount?.(e.target.value)} />
              </Field>
              <Button variant="primary" onClick={abrir.openCash} disabled={!!abrir.openingCash}>
                {abrir.openingCash ? 'Abriendo…' : 'Abrir turno'}
              </Button>
            </div>
          </section>

          {ultimoCierre && (
            <section className="mv-caja-tarjeta mv-caja-ultimo">
              <div className="mv-caja-etiqueta">Último turno cerrado</div>
              <strong>{ultimoCierre.shift || 'Turno'} · {ultimoCierre.opened_by_name || 'Usuario'}</strong>
              <small>{ultimoCierre.code}</small>
              <div className="mv-caja-cuenta">
                <div><span>Diferencia</span><strong className={Number(ultimoCierre.difference || 0) === 0 ? 'entra' : 'sale'}>{money(ultimoCierre.difference || 0)}</strong></div>
                <div><span>Dejó en caja</span><strong>{money(ultimoCierre.opening_amount || 0)}</strong></div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

export default CajaMovil;
