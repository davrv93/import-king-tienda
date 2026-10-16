import React, { useCallback, useEffect, useState } from 'react';
import { Badge, Button, DataTable, Field, money, useToast } from '../core/shared.jsx';
import { Kpi, Modal } from '../components/ui.jsx';
// Hoja del módulo (antes vivía en styles.css). ANTES de creditos.css: así se
// conserva el orden de cascada que tenían en la hoja global.
import '../styles/frigo-creditos.css';
import '../styles/creditos.css';
import { fetchCreditos, cobrarCredito, fetchCreditoDetalle, abonarCredito } from '../services/frigoReportsService.js';

// Ventas al crédito: listado filtrable por estado y cobro con emisión del
// comprobante. Al cobrar, la Nota de Venta se CONVIERTE en Boleta o Factura
// (no se crea un documento nuevo: la venta ocurrió una sola vez, duplicarla
// inflaría los reportes). El número original queda en las notas del crédito.
const ESTADOS = [
  { id: '',          label: 'Todos' },
  { id: 'pendiente', label: 'Por cobrar' },
  { id: 'vencido',   label: 'Vencidos' },
  { id: 'cobrado',   label: 'Cobrados' },
];

const TONO = { cobrado: 'success', vencido: 'danger', parcial: 'warning', pendiente: 'info' };
const ETIQUETA = { cobrado: 'Cobrado', vencido: 'Vencido', parcial: 'Parcial', pendiente: 'Por cobrar' };
const tipoDoc = (t) => ({ nota: 'Nota de venta', nota_venta: 'Nota de venta', boleta: 'Boleta', factura: 'Factura' }[t] || t || '—');

export function FrigoCreditosView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [estado, setEstado] = useState('pendiente');
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [cobro, setCobro] = useState(null);      // fila seleccionada
  const [form, setForm] = useState({ document_type: 'boleta', method: 'efectivo' });
  const [guardando, setGuardando] = useState(false);
  const [detalle, setDetalle] = useState(null);  // crédito abierto en el detalle
  const [cargandoDet, setCargandoDet] = useState(false);
  const [abono, setAbono] = useState({ amount: '', method: 'efectivo' });
  const [abonando, setAbonando] = useState(false);

  // Abono PARCIAL: reduce el saldo y deja el crédito abierto. Distinto de
  // "Cobrar", que cancela todo el saldo y cierra el crédito.
  const registrarAbono = async () => {
    if (!detalle) return;
    const monto = Number(abono.amount);
    if (!(monto > 0)) { toast('Ingresa un monto mayor a cero.', 'warning'); return; }
    if (monto > detalle.saldo) { toast(`El abono no puede superar el saldo (${money(detalle.saldo)}).`, 'warning'); return; }
    setAbonando(true);
    try {
      await abonarCredito(detalle.id, { amount: monto, method: abono.method });
      toast(`Abono de ${money(monto)} registrado.`, 'success');
      setAbono({ amount: '', method: 'efectivo' });
      setDetalle(await fetchCreditoDetalle(detalle.id));
      await load(estado, search);
    } catch (err) {
      toast(err.message || 'No se pudo registrar el abono.', 'warning');
    } finally { setAbonando(false); }
  };

  const verDetalle = async (row) => {
    setCargandoDet(true);
    setDetalle({ id: row.id });
    try { setDetalle(await fetchCreditoDetalle(row.id)); }
    catch (err) { toast(err.message || 'No se pudo cargar el detalle.', 'warning'); setDetalle(null); }
    finally { setCargandoDet(false); }
  };

  const load = useCallback(async (e = estado, s = search) => {
    setLoading(true);
    try { setData(await fetchCreditos({ estado: e, search: s })); }
    catch (err) { toast(err.message || 'No se pudieron cargar los créditos.', 'warning'); }
    finally { setLoading(false); }
  }, [estado, search, toast]);
  useEffect(() => { load(estado, search); }, [estado]); // eslint-disable-line react-hooks/exhaustive-deps

  const abrirCobro = (row) => {
    // Factura solo si el cliente tiene RUC (11 dígitos); si no, boleta.
    const esRuc = String(row.documento_cliente || '').replace(/\D/g, '').length === 11;
    setForm({ document_type: esRuc ? 'factura' : 'boleta', method: 'efectivo' });
    setCobro(row);
  };

  const confirmarCobro = async () => {
    if (!cobro) return;
    setGuardando(true);
    try {
      const r = await cobrarCredito(cobro.id, form);
      toast(
        r.convertido
          ? `Cobrado. ${tipoDoc(r.document_type)} ${r.comprobante} emitida (antes ${r.numero_anterior}).`
          : `Cobrado. ${tipoDoc(r.document_type)} ${r.comprobante} queda cancelada.`,
        'success',
      );
      setCobro(null);
      await load(estado, search);
    } catch (err) {
      toast(err.message || 'No se pudo cobrar el crédito.', 'warning');
    } finally { setGuardando(false); }
  };

  const rows = data?.rows || [];
  const tot = data?.totales || {};

  const columns = [
    { key: 'fecha', label: 'Fecha' },
    { key: 'comprobante', label: 'Comprobante', render: (r) => (
      <button type="button" className="fc-link" onClick={() => verDetalle(r)} title="Ver documento y abonos">
        <strong>{r.comprobante || '—'}</strong><small>{tipoDoc(r.document_type)}</small>
      </button>
    ) },
    // El comprobante abre ESTE documento; el nombre del cliente abre SU
    // histórico completo. Son dos preguntas distintas, por eso dos accesos.
    { key: 'cliente', label: 'Cliente', render: (r) => (
      r.customer_id
        ? <button type="button" className="fc-link"
            onClick={() => navigate?.('credito_cliente_detalle', { id: r.customer_id })}
            title="Ver todas sus compras al crédito">
            <strong>{r.cliente}</strong><small>{r.documento_cliente || '—'}</small>
          </button>
        : <><strong>{r.cliente}</strong><small>{r.documento_cliente || '—'}</small></>
    ) },
    { key: 'vence', label: 'Vence', render: (r) => r.vence || '—' },
    { key: 'monto', label: 'Monto', render: (r) => money(r.monto) },
    { key: 'pagado', label: 'Pagado', render: (r) => money(r.pagado) },
    { key: 'saldo', label: 'Saldo', render: (r) => <strong>{money(r.saldo)}</strong> },
    { key: 'estado', label: 'Estado', render: (r) => <Badge type={TONO[r.estado] || 'info'}>{ETIQUETA[r.estado] || r.estado}</Badge> },
    { key: 'acc', label: '', render: (r) => (
      <div className="fc-acts">
        <Button size="sm" onClick={() => verDetalle(r)}>Ver</Button>
        {r.saldo > 0 && <Button size="sm" variant="primary" onClick={() => abrirCobro(r)}>Cobrar</Button>}
      </div>
    ) },
  ];

  return (
    <section className="panel span-12 frigo-creditos">
      <div className="fc-head">
        <p className="muted">
          {data?.credito_modo === 'comprobante'
            ? 'La boleta o factura se emite al entregar; aquí solo se registra el cobro del saldo.'
            : 'Seguimiento de cobranza. Al cobrar, la nota de venta se convierte en boleta o factura.'}
        </p>
        {data?.credito_modo && (
          <span className={`fc-modo ${data.credito_modo}`}>
            {data.credito_modo === 'comprobante' ? '✅ Modo estándar' : '⚠️ Modo nota de venta'}
          </span>
        )}
      </div>

      <div className="kpi-grid">
        <Kpi title="Por cobrar" value={money(tot.pendiente)} detail="saldo pendiente" tone="warning" />
        <Kpi title="Vencido" value={money(tot.vencido)} detail="venció sin cobrar" tone="danger" />
        <Kpi title="Cobrado" value={money(tot.cobrado)} detail="del periodo" tone="success" />
      </div>

      <div className="fc-toolbar">
        <div className="fc-tabs">
          {ESTADOS.map((e) => (
            <button key={e.id} type="button" className={estado === e.id ? 'on' : ''} onClick={() => setEstado(e.id)}>{e.label}</button>
          ))}
        </div>
        <div className="fc-search">
          <input value={search} placeholder="Cliente, RUC/DNI o comprobante…"
            onChange={(ev) => setSearch(ev.target.value)}
            onKeyDown={(ev) => ev.key === 'Enter' && load(estado, search)} />
          <Button onClick={() => load(estado, search)} disabled={loading}>Buscar</Button>
        </div>
      </div>

      {loading ? <p className="muted" style={{ padding: 20 }}>Cargando…</p>
        : <DataTable
            movil={{ tituloCol: 'cliente', subCol: 'comprobante', valorCol: 'saldo', valorEtiqueta: 'saldo', bordeCol: 'estado' }} rows={rows} columns={columns} pageSize={15} searchable={false} />}

      <Modal open={!!detalle} title={`Crédito ${detalle?.comprobante || ''}`} width="lg" onClose={() => setDetalle(null)}>
        {cargandoDet ? <p className="muted">Cargando…</p> : detalle?.comprobante && (
          <div className="fc-det">
            <div className="fc-det-cab">
              <div><span className="l">Documento</span><b>{detalle.comprobante} · {tipoDoc(detalle.document_type)}</b></div>
              <div><span className="l">Cliente</span><b>{detalle.cliente} · {detalle.documento_cliente || '—'}</b></div>
              <div><span className="l">Emitido</span><b>{detalle.venta_fecha}</b></div>
              <div><span className="l">Vence</span><b>{detalle.vence || '—'}</b></div>
            </div>

            <div className="fc-det-tot">
              <div><span className="l">Monto</span><b>{money(detalle.monto)}</b></div>
              <div><span className="l">Abonado</span><b style={{ color: '#15803d' }}>{money(detalle.pagado)}</b></div>
              <div><span className="l">Saldo</span><b style={{ color: detalle.saldo > 0 ? '#b45309' : '#15803d' }}>{money(detalle.saldo)}</b></div>
            </div>

            {!!(detalle.items || []).length && (
              <>
                <h4 className="fc-det-h">Detalle del documento</h4>
                <table className="fc-det-tbl">
                  <thead><tr><th>Producto</th><th className="r">Cantidad</th><th className="r">Precio</th><th className="r">Total</th></tr></thead>
                  <tbody>
                    {detalle.items.map((i, k) => (
                      <tr key={k}>
                        <td>{i.producto}</td><td className="r">{i.cantidad}</td>
                        <td className="r">{money(i.precio)}</td><td className="r">{money(i.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            <h4 className="fc-det-h">Abonos ({(detalle.abonos || []).length})</h4>
            {(detalle.abonos || []).length === 0
              ? <p className="muted" style={{ fontSize: 13, margin: 0 }}>Todavía no se registran abonos para este crédito.</p>
              : (
                <table className="fc-det-tbl">
                  <thead><tr><th>Fecha</th><th>Método</th><th>Usuario</th><th>Caja</th><th className="r">Monto</th></tr></thead>
                  <tbody>
                    {detalle.abonos.map((a) => (
                      <tr key={a.id}>
                        <td>{a.fecha}</td>
                        <td style={{ textTransform: 'capitalize' }}>{a.metodo}</td>
                        <td>{a.usuario}</td>
                        <td>{a.caja || '—'}</td>
                        <td className="r"><strong>{money(a.monto)}</strong></td>
                      </tr>
                    ))}
                    <tr className="fc-det-sum">
                      <td colSpan={4}>Total abonado</td>
                      <td className="r"><strong>{money(detalle.pagado)}</strong></td>
                    </tr>
                  </tbody>
                </table>
              )}

            {detalle.saldo > 0 && (
              <div className="fc-abono">
                <div className="fc-abono-h">Registrar abono parcial</div>
                <div className="fc-abono-row">
                  <Field label="Monto (S/)">
                    <input type="number" min="0" step="0.01" max={detalle.saldo} value={abono.amount}
                      placeholder={String(detalle.saldo)}
                      onChange={(e) => setAbono((a) => ({ ...a, amount: e.target.value }))} />
                  </Field>
                  <Field label="Método">
                    <select value={abono.method} onChange={(e) => setAbono((a) => ({ ...a, method: e.target.value }))}>
                      <option value="efectivo">Efectivo</option>
                      <option value="transferencia">Transferencia</option>
                      <option value="yape">Yape</option>
                      <option value="plin">Plin</option>
                      <option value="tarjeta">Tarjeta</option>
                    </select>
                  </Field>
                  <Button onClick={registrarAbono} disabled={abonando}>
                    {abonando ? 'Guardando…' : 'Abonar'}
                  </Button>
                </div>
                <p className="fc-abono-n">El abono entra a la caja abierta y el crédito queda con el saldo restante. Para cerrarlo del todo usa <b>Cobrar</b>.</p>
              </div>
            )}

            {detalle.notas && <p className="fc-det-notas">🧾 {detalle.notas}</p>}

            <div className="fc-modal-acts">
              <Button onClick={() => setDetalle(null)}>Cerrar</Button>
              {detalle.saldo > 0 && (
                <Button variant="primary" onClick={() => { const d = detalle; setDetalle(null); abrirCobro({ ...d, id: d.id }); }}>
                  Cobrar todo {money(detalle.saldo)}
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!cobro} title="Cobrar y emitir comprobante" onClose={() => !guardando && setCobro(null)}>
        {cobro && (
          <div className="fc-modal">
            <div className="fc-modal-sum">
              <div><span className="l">Cliente</span><b>{cobro.cliente}</b></div>
              <div><span className="l">Documento actual</span><b>{cobro.comprobante} · {tipoDoc(cobro.document_type)}</b></div>
              <div><span className="l">Saldo a cobrar</span><b style={{ fontSize: 19 }}>{money(cobro.saldo)}</b></div>
            </div>

            <div className="fc-modal-grid">
              {!cobro.ya_facturado && (
                <Field label="Comprobante a emitir">
                  <select value={form.document_type} onChange={(e) => setForm((f) => ({ ...f, document_type: e.target.value }))}>
                    <option value="boleta">Boleta</option>
                    <option value="factura">Factura (requiere RUC)</option>
                  </select>
                </Field>
              )}
              <Field label="Forma de pago">
                <select value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
                  <option value="efectivo">Efectivo</option>
                  <option value="transferencia">Transferencia</option>
                  <option value="yape">Yape</option>
                  <option value="plin">Plin</option>
                  <option value="tarjeta">Tarjeta</option>
                </select>
              </Field>
            </div>

            {cobro.ya_facturado ? (
              <p className="fc-aviso ok">
                La {tipoDoc(cobro.document_type).toLowerCase()} <b>{cobro.comprobante}</b> ya fue emitida al momento de la entrega,
                así que <b>no se emite ningún documento nuevo</b>. Solo se registra el pago: el cobro entra a la caja abierta
                y el crédito queda como <b>cobrado</b>.
              </p>
            ) : (
              <p className="fc-aviso">
                La nota de venta <b>{cobro.comprobante}</b> pasará a ser {form.document_type === 'factura' ? 'una factura' : 'una boleta'} con
                número nuevo de su serie. El cobro entra a la caja abierta y el crédito queda como <b>cobrado</b>.
              </p>
            )}

            <div className="fc-modal-acts">
              <Button onClick={() => setCobro(null)} disabled={guardando}>Cancelar</Button>
              <Button variant="primary" onClick={confirmarCobro} disabled={guardando}>
                {guardando ? 'Procesando…' : `Cobrar ${money(cobro.saldo)}`}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}

