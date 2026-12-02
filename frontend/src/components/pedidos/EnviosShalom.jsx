// ═══════════════════════════════════════════════════════════════════════════
// ENVÍOS SHALOM — las órdenes pagadas que salen por Shalom y aún no se
// entregan, listas para despachar: rótulos A4 para pegar en cada paquete y un
// Excel con los datos de envío.
//
// Cada orden llega de la tienda con la sede que escogió el cliente en el mapa
// («Agencia Shalom: <sede> — <dirección>») más su DNI y su celular, así que aquí
// no se pregunta nada: se marca qué sale hoy y se imprime.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, asArray, Button, getTicketCfg, intFmt, Modal, money } from '../../core/shared.jsx';
import { descargarXlsx } from '../../utils/xlsxMini.js';
import { buildOrdenTicketHTML } from '../../core/impresion.js';

/** «Agencia Shalom: Shalom Jr. Leoncio Prado — Jr. Leoncio Prado 1175, Tarapoto» → { nombre, direccion }. */
export function agenciaDe(o) {
  const t = String(o?.direccion_texto || '').replace(/^Agencia Shalom:\s*/i, '').trim();
  const [nombre, ...resto] = t.split(' — ');
  return { nombre: (nombre || '').trim(), direccion: resto.join(' — ').trim() };
}

/** 51987654321 → 987 654 321 */
export function celularDe(numero) {
  const d = String(numero || '').replace(/\D/g, '').replace(/^51(?=9\d{8}$)/, '');
  return d.length === 9 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : d;
}

export const mapaDe = (o) => (o?.lat != null && o?.lng != null ? `https://www.google.com/maps/search/?api=1&query=${o.lat},${o.lng}` : null);

const unidades = (o) => asArray(o.items).reduce((a, it) => a + Number(it.qty || 0), 0);

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Rótulos por hoja A4 (194 × 281 mm útiles con 8 mm de margen). Henrry pidió
   media hoja (20-11-2026): una hoja entera por paquete desperdicia papel. El
   factor k escala letras y rellenos para que el rótulo llene su recuadro.
   «1» es una hoja por orden: arriba el rótulo, abajo el ticket del pedido. */
export const ROTULOS_POR_HOJA = {
  1: { cols: 1, alto: 140, k: 1.7, etiqueta: '1 por hoja: rótulo + pedido', conPedido: true },
  2: { cols: 1, alto: 140, k: 1.7, etiqueta: '2 por hoja (media hoja)' },
  4: { cols: 2, alto: 140, k: 1.15, etiqueta: '4 por hoja' },
  6: { cols: 2, alto: 93, k: 1.05, etiqueta: '6 por hoja' },
  8: { cols: 2, alto: 70, k: 1, etiqueta: '8 por hoja' },
};
const CLAVE_POR_HOJA = 'ik_shalom_rotulos_por_hoja';
const POR_HOJA_DEFECTO = 2;
function porHojaGuardado() {
  try { const n = Number(localStorage.getItem(CLAVE_POR_HOJA)); return ROTULOS_POR_HOJA[n] ? n : POR_HOJA_DEFECTO; } catch { return POR_HOJA_DEFECTO; }
}

// Comprobante de la orden: el emitido aquí o el de Tumisoft («convertido allí en NV01-32»).
const comprobanteDe = (o) => o.comprobante_numero || (/convertido allí en ([A-Z0-9]+-\d+)/.exec(String(o.nota || '')) || [])[1] || '';

/* Ticket del pedido en la mitad inferior: mismo HTML que «Ticket» de la orden,
   con estilos acotados a .pedido para no chocar con los del rótulo. */
const PEDIDO_ANCHO_MM = 150;
const PEDIDO_ALTO_MM = 141 - 6 - 4; // media hoja menos su relleno y un respiro
function pedidoCSS(cfg) {
  const font = cfg.fuenteTicket === 'sans-serif' ? 'Inter, Arial, sans-serif' : 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  return `
  .pagina { height: 281mm; display: grid; grid-template-rows: 140mm 141mm; break-after: page; }
  .pagina:last-child { break-after: auto; }
  .pedido { padding-top: 6mm; overflow: hidden; }
  .pedido .ticket { width: ${PEDIDO_ANCHO_MM}mm; margin: 0 auto; zoom: var(--ajuste, 1); font: 13px/1.35 ${font}; color: #111; }
  .pedido .ticket.dos-columnas { width: 186mm; column-count: 2; column-gap: 8mm; column-rule: 1px dashed #ccc; }
  .pedido .ticket.dos-columnas tr, .pedido .ticket.dos-columnas .center { break-inside: avoid; }
  .pedido .ticket.dos-columnas tr.items:nth-child(odd) { break-after: avoid; } /* nombre del producto junto a su precio */
  .pedido .center { text-align: center; } .pedido .right { text-align: right; } .pedido .bold { font-weight: 700; }
  .pedido .big { font-size: 18px; font-weight: 800; }
  .pedido .small { font-size: 11px; }
  .pedido .line { border: none; border-top: 1px dashed #333; margin: 5px 0; }
  .pedido table { width: 100%; border-collapse: collapse; }
  .pedido td, .pedido th { padding: 1px 0; vertical-align: top; }
  .pedido th { text-align: left; font-weight: 700; }
  .pedido .items td { padding: 2px 0; }
  .pedido .total-row td { font-weight: 800; font-size: 16px; padding-top: 3px; }
  .pedido .badge-tipo { display: inline-block; border: 1px solid #111; padding: 1px 6px; font-weight: 800; letter-spacing: .5px; font-size: 12px; margin: 2px 0; }
  .pedido .no-print { display: none !important; }`;
}
// Si el pedido no cabe en su media hoja: dos columnas y, si aún no, zoom (mínimo 50 %).
const PEDIDO_AJUSTE_JS = `(function(){
  function ajustar(){
    [].forEach.call(document.querySelectorAll('.pedido .ticket'), function(t){
      t.style.setProperty('--ajuste','1'); t.classList.remove('dos-columnas');
      var mm=t.getBoundingClientRect().height*25.4/96;
      if(mm>${PEDIDO_ALTO_MM}/0.8){ t.classList.add('dos-columnas'); mm=t.getBoundingClientRect().height*25.4/96; }
      var z=mm>${PEDIDO_ALTO_MM}?Math.max(0.5,${PEDIDO_ALTO_MM}/mm):1;
      t.style.setProperty('--ajuste',String(Math.floor(z*1000)/1000));
    });
  }
  ajustar(); window.addEventListener('load',ajustar); window.addEventListener('beforeprint',ajustar);
})();`;

export function rotulosHTML(ordenes, cfg, porHoja = POR_HOJA_DEFECTO) {
  const f = ROTULOS_POR_HOJA[porHoja] || ROTULOS_POR_HOJA[POR_HOJA_DEFECTO];
  const remitente = [cfg.nombreComercial || cfg.razonSocial, cfg.ruc ? `RUC ${cfg.ruc}` : '', cfg.telefono ? `Cel. ${cfg.telefono}` : '']
    .filter(Boolean).join(' · ');
  const uno = (o) => {
    const ag = agenciaDe(o);
    return `<section class="r">
      <div class="cab"><span>Destinatario</span><span class="ord">${escHtml(o.codigo || `#${o.id}`)}</span></div>
      <div class="nom">${escHtml(o.nombre || 'Sin nombre')}</div>
      <div class="dat">DNI <b>${escHtml(o.doc_cliente || '________')}</b> · Cel. <b>${escHtml(celularDe(o.numero))}</b></div>
      <div class="ag"><span>Recoge en agencia Shalom</span><b>${escHtml(ag.nombre || '—')}</b>${ag.direccion ? `<small>${escHtml(ag.direccion)}</small>` : ''}</div>
      <div class="pie">${intFmt(unidades(o))} ${unidades(o) === 1 ? 'producto' : 'productos'}${remitente ? ` · <span>Remite:</span> ${escHtml(remitente)}` : ''}</div>
    </section>`;
  };
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Rótulos Shalom</title>
<style>
  /* Hoja aparte para imprimir: blanco y negro, sin los temas del sistema. */
  @page { size: A4; margin: 8mm; }
  :root { --k: ${f.k}; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 12px/1.35 Inter, Arial, sans-serif; color: #000; }
  .hoja { display: grid; grid-template-columns: repeat(${f.cols}, 1fr); grid-auto-rows: ${f.alto}mm; }
  .r { border: 1px dashed #777; padding: calc(5mm * var(--k)) calc(5.5mm * var(--k)); display: grid; grid-template-rows: auto auto auto 1fr auto; gap: calc(2.2mm * var(--k)); overflow: hidden; break-inside: avoid; }
  .cab { display: flex; justify-content: space-between; font-size: calc(9px * var(--k)); letter-spacing: .14em; text-transform: uppercase; }
  .ord { font-weight: 700; letter-spacing: .04em; }
  .nom { font-size: calc(17px * var(--k)); font-weight: 800; text-transform: uppercase; line-height: 1.15; }
  .dat { font-size: calc(13px * var(--k)); }
  .ag { border: 1.5px solid #000; padding: calc(2.5mm * var(--k)) calc(3mm * var(--k)); display: grid; gap: calc(1mm * var(--k)); align-content: start; }
  .ag span { font-size: calc(9px * var(--k)); letter-spacing: .14em; text-transform: uppercase; }
  .ag b { font-size: calc(14px * var(--k)); }
  .ag small { font-size: calc(11px * var(--k)); }
  .pie { font-size: calc(10px * var(--k)); color: #333; }
  .pie span { text-transform: uppercase; letter-spacing: .1em; font-size: calc(9px * var(--k)); }${f.conPedido ? pedidoCSS(cfg) : ''}
  @media screen { body { background: #eee; } .hoja { width: 194mm; margin: 8mm auto; background: #fff; } }
</style></head><body>${f.conPedido
    ? ordenes.map((o) => `<div class="pagina hoja">${uno(o)}<div class="pedido">${buildOrdenTicketHTML(o, cfg, { comprobante: comprobanteDe(o), urlOrden: o.url_orden || '' })}</div></div>`).join('')
      + `<script>${PEDIDO_AJUSTE_JS}<\/script>`
    : `<main class="hoja">${ordenes.map(uno).join('')}</main>`}
<script>setTimeout(function () { window.print(); }, 350);<\/script></body></html>`;
}

export default function EnviosShalom({ open, onClose, aviso, dialog, onCambio }) {
  // Dos pestañas: «Por despachar» (pagadas) y «Entregadas» (para deshacer una entrega marcada por error).
  const [vista, setVista] = useState('pendientes');
  const [ordenes, setOrdenes] = useState([]);
  const [cargando, setCargando] = useState(false);
  // Marcadas: en «Por despachar» todas de entrada; en «Entregadas», ninguna (deshacer es la excepción).
  const [sel, setSel] = useState(() => new Set());
  // Marcar entregadas: por defecto SIN WhatsApp. Cerrar de golpe órdenes viejas mandaría un
  // «tu pedido fue entregado» a cada cliente, semanas después y desde el número de la tienda.
  const [avisar, setAvisar] = useState(false);
  const [trabajando, setTrabajando] = useState(null);    // id de la orden en curso o 'todas'
  const pendientes = vista === 'pendientes';
  // Cuántos rótulos van en cada hoja A4; se recuerda en este navegador.
  const [porHoja, setPorHoja] = useState(porHojaGuardado);
  const cambiarPorHoja = (n) => { setPorHoja(n); try { localStorage.setItem(CLAVE_POR_HOJA, String(n)); } catch { /* sin almacenamiento: vale para esta sesión */ } };

  // `aviso` llega nuevo en cada render del padre (refresco de 60 s): por ref, para que la lista
  // solo se recargue al abrir, al cambiar de pestaña y tras entregar o deshacer.
  const avisoRef = useRef(aviso);
  avisoRef.current = aviso;
  const cargar = useCallback(async (cual) => {
    setCargando(true);
    try {
      const r = await apiFetch(`/botica/wa-pedidos?estado=${cual === 'pendientes' ? 'g_pagado' : 'g_entregado'}&per_page=2000`);
      let lista = asArray(r?.items).filter((x) => x.modalidad === 'shalom' && !x.archivado);
      // Entregadas: las de los últimos 60 días, la más reciente primero.
      if (cual !== 'pendientes') {
        const desde = Date.now() - 60 * 864e5;
        lista = lista.filter((x) => !x.actualizado_at || new Date(String(x.actualizado_at).replace(' ', 'T')).getTime() >= desde)
          .sort((a, b) => String(b.actualizado_at || '').localeCompare(String(a.actualizado_at || '')));
      }
      setOrdenes(lista);
      setSel(cual === 'pendientes' ? new Set(lista.map((o) => o.id)) : new Set());
    } catch (e) {
      setOrdenes([]); setSel(new Set());
      avisoRef.current?.(e.message || 'No se pudo cargar las órdenes.', 'danger');
    } finally { setCargando(false); }
  }, []);

  useEffect(() => { if (open) cargar(vista); }, [open, vista, cargar]);
  useEffect(() => { if (!open) setVista('pendientes'); }, [open]);

  // Entregar o deshacer una orden (botón de su fila) o todas las marcadas.
  const cambiarEstado = async (lista, entregar) => {
    if (!lista.length || trabajando) return;
    const n = lista.length;
    const quien = n === 1 ? (lista[0].codigo || 'la orden') : `${intFmt(n)} órdenes`;
    const ok = await dialog?.confirm(entregar ? {
      title: `¿Marcar ${quien} como entregada${n === 1 ? '' : 's'}?`,
      text: avisar
        ? `Pasa${n === 1 ? '' : 'n'} a «Entregadas» y ${n === 1 ? 'el cliente recibe' : 'cada cliente recibe'} la confirmación por WhatsApp. Se puede deshacer.`
        : `Pasa${n === 1 ? '' : 'n'} a «Entregadas». No se le avisa al cliente. Se puede deshacer.`,
    } : {
      title: `¿Marcar ${quien} como NO entregada${n === 1 ? '' : 's'}?`,
      text: `Vuelve${n === 1 ? '' : 'n'} a «Pagado» y a «Por despachar». No se le avisa al cliente.`,
    });
    if (!ok) return;
    setTrabajando(n === 1 ? lista[0].id : 'todas');
    let hechas = 0;
    for (const o of lista) {
      try {
        await apiFetch(`/botica/wa-pedidos/${o.id}/${entregar ? 'entregado' : 'no-entregado'}`, { method: 'POST', body: entregar ? { avisar } : {} });
        hechas += 1;
      } catch { /* la que falla se queda en la lista */ }
    }
    setTrabajando(null);
    const verbo = entregar ? 'entregada' : 'devuelta a «Por despachar»';
    aviso?.(hechas === n ? (n === 1 ? `Orden ${verbo}.` : `${intFmt(hechas)} órdenes ${entregar ? 'entregadas' : 'devueltas a «Por despachar»'}.`)
      : `Se cambiaron ${intFmt(hechas)} de ${intFmt(n)}. Las demás siguen en la lista.`, hechas === n ? 'success' : 'warning');
    await cargar(vista);
    onCambio?.();
  };

  const marcadas = useMemo(() => ordenes.filter((o) => sel.has(o.id)), [ordenes, sel]);
  const sinDni = pendientes ? marcadas.filter((o) => !o.doc_cliente).length : 0;
  const alternar = (id) => setSel((prev) => { const s = new Set(prev); if (s.has(id)) s.delete(id); else s.add(id); return s; });
  const todas = ordenes.length > 0 && marcadas.length === ordenes.length;

  const imprimir = async () => {
    const w = window.open('', '_blank');
    if (!w) {
      await dialog?.alert({ icon: '🖨️', title: 'El navegador bloqueó la ventana de los rótulos', text: 'Permite las ventanas emergentes de esta página y vuelve a imprimir.' });
      return;
    }
    w.document.write(rotulosHTML(marcadas, getTicketCfg(), porHoja));
    w.document.close();
  };

  const excel = () => {
    descargarXlsx([{
      nombre: 'Envíos Shalom',
      columnas: [
        { titulo: 'Orden', tipo: 'texto', ancho: 14 },
        { titulo: 'Destinatario', tipo: 'texto', ancho: 32 },
        { titulo: 'DNI', tipo: 'texto', ancho: 12 },
        { titulo: 'Celular', tipo: 'texto', ancho: 13 },
        { titulo: 'Agencia Shalom de destino', tipo: 'texto', ancho: 34 },
        { titulo: 'Dirección de la agencia', tipo: 'texto', ancho: 46 },
        { titulo: 'Productos', tipo: 'entero', ancho: 10 },
        { titulo: 'Total', tipo: 'dinero', ancho: 12 },
        { titulo: 'Mapa', tipo: 'texto', ancho: 30 },
      ],
      filas: marcadas.map((o) => {
        const ag = agenciaDe(o);
        return [o.codigo || `#${o.id}`, o.nombre || '', o.doc_cliente || '', celularDe(o.numero), ag.nombre, ag.direccion, unidades(o), Number(o.total || 0), mapaDe(o) || ''];
      }),
      estilo: (fila, i) => (i === 2 && !fila[2] ? 'alerta' : null),
    }], `envios-shalom_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  return (
    <Modal open={open} width="lg" title="Envíos Shalom" onClose={onClose}
      footer={<div className="shl-pie">
        <span className="muted">{intFmt(marcadas.length)} de {intFmt(ordenes.length)} {ordenes.length === 1 ? 'orden' : 'órdenes'}</span>
        {pendientes && (
          <label className="shl-avisar" title="Manda «Tu pedido fue entregado» por WhatsApp a cada cliente">
            <input type="checkbox" checked={avisar} onChange={(e) => setAvisar(e.target.checked)} /> Avisar por WhatsApp
          </label>
        )}
        <span className="shl-espacio" />
        <Button onClick={() => cambiarEstado(marcadas, pendientes)} disabled={!marcadas.length || !!trabajando}>
          {trabajando === 'todas' ? 'Guardando…' : `${pendientes ? 'Marcar entregadas' : 'Marcar no entregadas'} (${intFmt(marcadas.length)})`}
        </Button>
        {pendientes && <Button onClick={excel} disabled={!marcadas.length}>Descargar Excel</Button>}
        {pendientes && (
          <label className="shl-por-hoja">Rótulos
            <select value={porHoja} onChange={(e) => cambiarPorHoja(Number(e.target.value))} aria-label="Rótulos por hoja A4">
              {Object.entries(ROTULOS_POR_HOJA).map(([n, x]) => <option key={n} value={n}>{x.etiqueta}</option>)}
            </select>
          </label>
        )}
        {pendientes && <Button variant="primary" onClick={imprimir} disabled={!marcadas.length}>Imprimir rótulos</Button>}
      </div>}>
      <div className="shl-tabs" role="tablist" aria-label="Envíos Shalom">
        <button type="button" role="tab" aria-selected={pendientes} className={pendientes ? 'on' : ''} onClick={() => setVista('pendientes')} disabled={!!trabajando}>Por despachar</button>
        <button type="button" role="tab" aria-selected={!pendientes} className={!pendientes ? 'on' : ''} onClick={() => setVista('entregadas')} disabled={!!trabajando}>Entregadas</button>
      </div>
      <p className="muted shl-intro">{pendientes
        ? 'Órdenes pagadas que van por Shalom y aún no se entregan, con la agencia que escogió el cliente. Desmarca las que no salen hoy.'
        : 'Órdenes por Shalom marcadas como entregadas en los últimos 60 días. Si alguna no salió, márcala como no entregada y vuelve a «Por despachar».'}</p>
      {sinDni > 0 && <p className="shl-alerta">{intFmt(sinDni)} {sinDni === 1 ? 'orden marcada no tiene' : 'órdenes marcadas no tienen'} DNI: Shalom lo pide para entregar. El rótulo sale con la línea en blanco.</p>}
      {cargando ? (
        <p className="muted">Cargando órdenes…</p>
      ) : ordenes.length === 0 ? (
        <div className="shl-vacio">
          <strong>{pendientes ? 'Nada por enviar' : 'Ninguna entregada en los últimos 60 días'}</strong>
          <p className="muted">{pendientes
            ? 'Cuando confirmes el pago de una orden con envío por Shalom, aparece aquí lista para su rótulo.'
            : 'Las órdenes por Shalom que marques como entregadas aparecen aquí, por si hay que deshacer alguna.'}</p>
        </div>
      ) : (
        <div className="shl-tabla">
          <table className="std-table">
            <thead>
              <tr>
                <th className="shl-check"><input type="checkbox" aria-label="Marcar todas" checked={todas} onChange={() => setSel(todas ? new Set() : new Set(ordenes.map((o) => o.id)))} /></th>
                <th>Orden</th><th>Destinatario</th><th>Agencia Shalom</th><th style={{ textAlign: 'right' }}>Total</th>
                <th className="shl-accion"><span className="sr-only">{pendientes ? 'Entregar' : 'Deshacer'}</span></th>
              </tr>
            </thead>
            <tbody>
              {ordenes.map((o) => {
                const ag = agenciaDe(o);
                const mapa = mapaDe(o);
                return (
                  <tr key={o.id} className={pendientes && !sel.has(o.id) ? 'shl-fuera' : ''}>
                    <td className="shl-check"><input type="checkbox" aria-label={`Incluir ${o.codigo || o.id}`} checked={sel.has(o.id)} onChange={() => alternar(o.id)} /></td>
                    <td className="ord-mono">{o.codigo || `#${o.id}`}</td>
                    <td>
                      <strong>{o.nombre || 'Sin nombre'}</strong>
                      <div className="muted">{o.doc_cliente ? `DNI ${o.doc_cliente}` : <span className="shl-falta">Falta DNI</span>} · {celularDe(o.numero)}</div>
                    </td>
                    <td>
                      <strong>{ag.nombre || '—'}</strong>
                      {ag.direccion && <div className="muted">{ag.direccion}</div>}
                      {mapa && <a className="shl-mapa" href={mapa} target="_blank" rel="noopener noreferrer">Ver en el mapa</a>}
                    </td>
                    <td style={{ textAlign: 'right' }}>{money(o.total)}</td>
                    <td className="shl-accion">
                      <Button size="sm" onClick={() => cambiarEstado([o], pendientes)} disabled={!!trabajando}
                        title={pendientes ? 'Marcar esta orden como entregada' : 'No se entregó: vuelve a «Por despachar»'}>
                        {trabajando === o.id ? '…' : pendientes ? 'Entregada' : 'No entregada'}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
