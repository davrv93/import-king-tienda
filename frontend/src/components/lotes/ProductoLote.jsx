// Ficha de un perfume dentro del lote (panel «Ver»), en el formato que pidió Henrry
// (26-11-2026): primero las cuatro cantidades grandes —ingresaron, vendidas, merma,
// disponibles— y debajo los montos agrupados en Dinero y Ganancia. La lista del
// celular sigue siendo la tarjeta de DataTable: a Henrry le gusta como está.
// Las cifras llegan calculadas del backend (LoteFinanzas): aquí solo se ordenan.

import React from 'react';
import { asArray, intFmt, money } from '../../core/shared.jsx';
import { fechaCorta, tonoSigno } from '../../core/lotes.js';

const Und = ({ n }) => <>{intFmt(n)} <small>und.</small></>;

/** Las cuatro cantidades. En un borrador todavía no hay ventas: muestra lo que va a entrar. */
function Cantidades({ item, borrador }) {
  if (borrador) {
    return (
      <dl className="lt-prod-cant">
        <div><dt>Van a ingresar</dt><dd><Und n={item.unidades_ingresadas} /></dd></div>
        <div><dt>Precio de venta</dt><dd>{money(item.precio_esperado)}</dd></div>
      </dl>
    );
  }
  return (
    <dl className="lt-prod-cant">
      <div><dt>Ingresaron</dt><dd><Und n={item.unidades_ingresadas} /></dd></div>
      <div><dt>Vendidas</dt><dd><Und n={item.vendidas} /></dd></div>
      <div className={item.merma_qty > 0 ? 'lt-tono-neg' : ''}><dt>Merma</dt><dd><Und n={item.merma_qty} /></dd></div>
      <div className={item.stock > 0 ? 'lt-tono-pos' : ''}><dt>Disponibles</dt><dd><Und n={item.stock} /></dd></div>
    </dl>
  );
}

function Filas({ filas, titulo }) {
  return (
    <section className="lt-prod-sec">
      {titulo && <h5>{titulo}</h5>}
      <dl className="lt-dl">
        {filas.filter(Boolean).map(([k, v, tono, nota]) => (
          <div key={k}><dt>{k}{nota && <small> · {nota}</small>}</dt><dd className={tono ? `lt-tono-${tono}` : ''}>{v}</dd></div>
        ))}
      </dl>
    </section>
  );
}

function Cabecera({ item, borrador, Titulo = 'h4' }) {
  return (
    <header className="lt-prod-cab">
      <div>
        <Titulo>{item.producto}</Titulo>
        <small>SKU {item.sku}{item.capas > 1 ? ` · ${item.capas} ingresos` : ''}</small>
      </div>
      <span className="lt-chip">{borrador ? 'Borrador' : 'PEPS'}</span>
    </header>
  );
}

/** Contenido del panel «Ver»: el mismo arranque que la tarjeta, con todo el detalle ordenado. */
export function ProductoFicha({ item, borrador, capas, acciones }) {
  const ajustes = [];
  if (item.unidades_adicionales > 0) ajustes.push(`${intFmt(item.unidades_iniciales)} iniciales + ${intFmt(item.unidades_adicionales)} adicionales`);
  if (item.otros_ajustes) ajustes.push(`ajustes ${item.otros_ajustes > 0 ? '+' : ''}${intFmt(item.otros_ajustes)}`);
  const capasDe = asArray(capas).filter((c) => c.product_id === item.product_id);
  return (
    <div className="lt-prod lt-prod-ficha">
      <Cabecera item={item} borrador={borrador} Titulo="h3" />
      <Cantidades item={item} borrador={borrador} />
      {ajustes.length > 0 && <p className="lt-nota">{ajustes.join(' · ')}</p>}
      {!borrador && item.diferencia_conciliacion !== 0 && (
        <p className="lt-banda lt-tono-neg"><b>Descuadre de {item.diferencia_conciliacion > 0 ? '+' : ''}{item.diferencia_conciliacion} und.</b> El stock no cuadra con los movimientos registrados.</p>
      )}
      <Filas titulo="Dinero" filas={borrador ? [
        ['Costo unitario', money(item.costo_unitario)],
        ['Precio de venta esperado', money(item.precio_esperado)],
        ['Inversión', money(item.inversion_total)],
        ['Venta esperada', money(item.venta_total_esperada)],
      ] : [
        ['Costo unitario', money(item.costo_unitario), null, item.costos_distintos ? 'próximo en salir' : null],
        ['Precio de venta esperado', money(item.precio_esperado)],
        ['Inversión', money(item.inversion_total)],
        ['Monto vendido', money(item.ventas_netas)],
        ['Costo de lo vendido (PEPS)', money(item.costo_vendido)],
        ['Valor restante', money(item.valor_restante), null, 'al costo'],
        ['Venta pendiente', money(item.venta_pendiente), null, 'a precio esperado'],
        ['Costo de merma', money(item.merma_costo), item.merma_costo > 0 ? 'neg' : null],
      ]} />
      <Filas titulo="Ganancia" filas={borrador ? [
        ['Ganancia esperada', money(item.ganancia_total_esperada), tonoSigno(item.ganancia_total_esperada)],
      ] : [
        ['Ganancia actual', money(item.ganancia_actual), tonoSigno(item.ganancia_actual)],
        ['Ganancia pendiente', money(item.ganancia_pendiente), null, 'si vendes lo que queda'],
      ]} />
      {capasDe.length > 0 && (
        <section className="lt-prod-sec">
          <h5>Ingresos de este perfume (capas PEPS)</h5>
          <ul className="lt-capas">
            {capasDe.map((c) => (
              <li key={c.id}>
                <b>{c.capa}</b> · {c.origen === 'adicional' ? 'ingreso adicional' : 'ingreso inicial'}{c.ingresado_at ? ` del ${fechaCorta(c.ingresado_at)}` : ''}
                <span>{intFmt(c.unidades_ingresadas)} und. a {money(c.costo_unitario)} · quedan {intFmt(c.stock)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {acciones && <div className="lt-prod-acc">{acciones}</div>}
    </div>
  );
}
