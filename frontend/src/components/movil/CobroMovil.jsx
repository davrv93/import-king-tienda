// ══════════════════════════════════════════════════════════════════════════
// CobroMovil — la hoja de cobro del POS en un celular.
//
// Sustituye al modal centrado «Confirmar cobro» SOLO por debajo de 640px y
// sólo en pago simple (el pago dividido conserva su panel). Sigue la mesa
// «Cobro» del lienzo: importe grande, cuatro losetas de medio, «Recibí del
// cliente» con montos rápidos, el campo grande y, si falta, el aviso:
//
//     «Faltan S/ 3.40. No se puede cerrar una venta cobrando de menos.»
//
// Ese aviso ES la corrección del defecto E2E-BOT-008 (18-09-2026): el POS
// registraba la venta con menos efectivo del total porque el campo sólo servía
// para calcular el vuelto. Aquí el botón no se habilita hasta que lo recibido
// cubre el total. `confirmCharge` (POSView) conserva la misma comprobación
// como segunda red: si esta pantalla fallara, el cobro corto sigue sin salir.
//
// Todo el estado vive en POSView (medio, monto, entrega); esta hoja sólo lo
// enseña y lo cambia. Así el escritorio y el celular cobran por el MISMO
// camino y con la MISMA validación.
// ══════════════════════════════════════════════════════════════════════════
import React, { useMemo } from 'react';
import { Button, Field, HojaMovil } from '../ui.jsx';

const money = (v) => `S/ ${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const BILLETES = [10, 20, 50, 100, 200];

/** Los tres billetes con los que el cliente puede pagar ESTE total, de menor a mayor. */
export function billetesPara(total) {
  const t = r2(total);
  const que = BILLETES.filter((b) => b >= t - 0.001).slice(0, 3);
  let siguiente = Math.ceil(t / 100) * 100 || 100;
  while (que.length < 3) {
    if (!que.includes(siguiente) && siguiente >= t) que.push(siguiente);
    siguiente += 100;
  }
  return que;
}

/** Lo que falta o sobra según lo tecleado. Vacío significa «paga justo». */
export function cuadreEfectivo({ total, cashAmount, payMethod }) {
  const esEfectivo = payMethod === 'efectivo';
  const tecleado = String(cashAmount ?? '').trim() !== '';
  const recibido = tecleado ? (parseFloat(String(cashAmount).replace(',', '.')) || 0) : r2(total);
  const faltan = esEfectivo && tecleado ? Math.max(0, r2(r2(total) - r2(recibido))) : 0;
  const vuelto = esEfectivo ? Math.max(0, r2(r2(recibido) - r2(total))) : 0;
  return { esEfectivo, tecleado, recibido: r2(recibido), faltan, vuelto };
}

function Loseta({ opcion, activa, onClick, disabled }) {
  const marca = opcion.id === 'yape' || opcion.id === 'plin';
  return (
    <button
      type="button"
      className={`mv-cobro-medio${activa ? ' activa' : ''}${marca ? ` marca-${opcion.id}` : ''}`}
      aria-pressed={activa}
      onClick={onClick}
      disabled={disabled}
    >
      {marca ? <span className="mv-cobro-marca" aria-hidden="true" /> : <span className="mv-cobro-ico" aria-hidden="true">{opcion.icon}</span>}
      <span className="mv-cobro-medio-nombre">{opcion.label}</span>
    </button>
  );
}

export function CobroMovil({
  open,
  onClose,
  total,
  cartCount = 0,
  docLabel,
  payOpts = [],
  payMethod,
  onPayMethod,
  cashAmount,
  onCashAmount,
  dispatchOptions = [],
  dispatch,
  setDispatch,
  onConfirm,
  isCharging = false,
}) {
  const { esEfectivo, tecleado, faltan, vuelto } = cuadreEfectivo({ total, cashAmount, payMethod });
  const billetes = useMemo(() => billetesPara(total), [total]);
  const puedeCobrar = !!payMethod && faltan < 0.005 && !isCharging && Number(total) > 0;

  const escribir = (valor) => {
    // Sólo dígitos y un separador decimal: el teclado numérico del teléfono
    // manda coma en algunos idiomas y punto en otros.
    const limpio = String(valor ?? '').replace(',', '.').replace(/[^0-9.]/g, '');
    const partes = limpio.split('.');
    onCashAmount?.(partes.length > 2 ? `${partes[0]}.${partes.slice(1).join('')}` : limpio);
  };

  const titulo = (
    <span className="mv-cobro-cab">
      <span>Cobrar</span>
      <strong className="mv-cobro-total">{money(total)}</strong>
    </span>
  );

  return (
    <HojaMovil
      open={open}
      title={titulo}
      onClose={onClose}
      className="mv-cobro"
      footer={(
        <Button variant="primary" onClick={onConfirm} disabled={!puedeCobrar} data-testid="mv-cobro-confirmar">
          {isCharging ? 'Procesando…' : `Cobrar ${money(total)}`}
        </Button>
      )}
    >
      <p className="mv-cobro-resumen">
        {docLabel ? `${docLabel} · ` : ''}{cartCount} {cartCount === 1 ? 'producto' : 'productos'}
      </p>

      <div className="mv-cobro-medios" role="group" aria-label="Medio de pago">
        {payOpts.map((o) => (
          <Loseta key={o.id} opcion={o} activa={payMethod === o.id} onClick={() => onPayMethod?.(o.id)} disabled={isCharging} />
        ))}
      </div>

      {!payMethod && <p className="mv-cobro-pista">Elige cómo paga el cliente.</p>}

      {esEfectivo && (
        <div className="mv-cobro-recibido">
          <label htmlFor="mv-cobro-recibido" className="mv-cobro-etiqueta">Recibí del cliente</label>
          <div className="mv-cobro-rapidos">
            <button type="button" className={`mv-cobro-rapido${!tecleado ? ' activo' : ''}`} onClick={() => onCashAmount?.('')}>Exacto</button>
            {billetes.map((b) => (
              <button
                type="button"
                key={b}
                className={`mv-cobro-rapido${tecleado && r2(parseFloat(cashAmount)) === b ? ' activo' : ''}`}
                onClick={() => onCashAmount?.(String(b))}
              >S/ {b}</button>
            ))}
          </div>
          <div className={`mv-cobro-campo${faltan > 0 ? ' corto' : ''}`}>
            <span aria-hidden="true">S/</span>
            <input
              id="mv-cobro-recibido"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder={r2(total).toFixed(2)}
              value={cashAmount ?? ''}
              onChange={(e) => escribir(e.target.value)}
              aria-invalid={faltan > 0}
              aria-describedby={faltan > 0 ? 'mv-cobro-faltan' : undefined}
            />
          </div>
          {faltan > 0 && (
            <div className="mv-cobro-aviso corto" id="mv-cobro-faltan" role="alert">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.01" /></svg>
              <span>Faltan <strong>{money(faltan)}</strong>. No se puede cerrar una venta cobrando de menos.</span>
            </div>
          )}
          {faltan === 0 && vuelto > 0 && (
            <div className="mv-cobro-aviso vuelto" role="status">
              <span>Vuelto <strong>{money(vuelto)}</strong></span>
            </div>
          )}
        </div>
      )}

      {dispatchOptions.length > 1 && (
        <div className="mv-cobro-entrega">
          <span className="mv-cobro-etiqueta">Entrega</span>
          <div className="mv-cobro-rapidos">
            {dispatchOptions.map(([m, label]) => (
              <button
                type="button"
                key={m}
                className={`mv-cobro-rapido${dispatch?.method === m ? ' activo' : ''}`}
                onClick={() => setDispatch?.((d) => ({ ...d, method: m }))}
              >{label}</button>
            ))}
          </div>
          {dispatch?.method === 'delivery' && (
            <div className="mv-cobro-entrega-campos">
              <Field label="Dirección de entrega *">
                <input value={dispatch.address || ''} placeholder="Jr. Los Álamos 123, referencia…" onChange={(e) => setDispatch((d) => ({ ...d, address: e.target.value }))} />
              </Field>
              <Field label="Teléfono de contacto">
                <input value={dispatch.phone || ''} inputMode="tel" placeholder="999 888 777" onChange={(e) => setDispatch((d) => ({ ...d, phone: e.target.value }))} />
              </Field>
              <Field label="Cobro por delivery (S/)">
                <input type="number" min="0" step="0.50" value={dispatch.fee || ''} placeholder="0.00" onChange={(e) => setDispatch((d) => ({ ...d, fee: e.target.value }))} />
              </Field>
            </div>
          )}
          {dispatch?.method === 'recojo' && (
            <div className="mv-cobro-entrega-campos">
              <Field label="Quién recoge *">
                <input value={dispatch.pickupName || ''} placeholder="Nombre de quien recoge" onChange={(e) => setDispatch((d) => ({ ...d, pickupName: e.target.value }))} />
              </Field>
              <Field label="Hora aproximada">
                <input value={dispatch.pickupTime || ''} placeholder="Ej. 6:30 pm" onChange={(e) => setDispatch((d) => ({ ...d, pickupTime: e.target.value }))} />
              </Field>
            </div>
          )}
        </div>
      )}

      <p className="mv-cobro-nota">Se registra la venta, se descuenta el stock y se imprime el ticket. Sale primero el lote que vence antes.</p>
    </HojaMovil>
  );
}

export default CobroMovil;
