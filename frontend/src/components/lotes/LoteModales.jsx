// ═══════════════════════════════════════════════════════════════════════════
// Formularios del inventario por lotes (PEPS): nuevo lote, agregar stock,
// merma, ajuste, gasto, nueva meta y simulación de venta.
//
// Las vistas previas («stock anterior → nuevo stock», «costo de la merma»,
// «qué capas saldrán») las calcula el SERVIDOR con las mismas reglas que la
// operación real (POST /lotes-ingreso/simular). Aquí no se repite ninguna
// fórmula: si el backend cambia, la vista previa cambia con él.
//
// Reglas de los formularios (auditoría impeccable, 26-11-2026):
//   · cada campo tiene una etiqueta visible y asociada (también en el celular);
//   · ningún placeholder imita un dato («0», «0.00» parecían valores cargados);
//   · los importes aceptan coma o punto decimal (el teclado peruano trae coma);
//   · el botón de guardar no se apaga sin explicación: al pulsarlo con datos
//     incompletos dice qué falta y marca el campo.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { apiFetch, asArray, Button, intFmt, Modal, money, SearchableSelect } from '../../core/shared.jsx';
import { claveIdempotencia, conSigno, diasEntre, fechaCorta, hoyIso, pct } from '../../core/lotes.js';
import Icono from './Iconos.jsx';

/** Vista previa del servidor, con espera de 300 ms entre teclas. */
function useSimulacion(cuerpo, activo) {
  const [res, setRes] = useState(null);
  const [cargando, setCargando] = useState(false);
  const clave = JSON.stringify(cuerpo);
  useEffect(() => {
    if (!activo) { setRes(null); return undefined; }
    let vivo = true;
    setCargando(true);
    const t = setTimeout(async () => {
      try {
        const r = await apiFetch('/lotes-ingreso/simular', { method: 'POST', body: cuerpo });
        if (vivo) setRes(r);
      } catch { if (vivo) setRes(null); }
      finally { if (vivo) setCargando(false); }
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave, activo]);
  return [res, cargando];
}

/** Catálogo de perfumes (una sola vez por modal). */
function useProductos(abierto) {
  const [lista, setLista] = useState([]);
  useEffect(() => {
    if (!abierto) return;
    let vivo = true;
    apiFetch('/products').then((r) => { if (vivo) setLista(asArray(r?.data ?? r)); }).catch(() => {});
    return () => { vivo = false; };
  }, [abierto]);
  return [lista, setLista];
}

/**
 * Campo con etiqueta asociada. Con un input/select/textarea nativo la etiqueta
 * apunta a él (htmlFor + id); el buscador (SearchableSelect) la recibe por
 * ariaLabelledby. La ayuda o el error quedan enlazados con aria-describedby.
 */
function Campo({ label, hint, error, children, className = '' }) {
  const id = useId();
  const idMsg = `${id}-msg`;
  const hijo = React.Children.only(children);
  const nativo = typeof hijo.type === 'string' && ['input', 'select', 'textarea'].includes(hijo.type);
  const msg = error || hint;
  return (
    <div className={`field lt-campo${error ? ' field-error' : ''}${className ? ` ${className}` : ''}`}>
      {nativo ? <label htmlFor={id}>{label}</label> : <label id={`${id}-tit`}>{label}</label>}
      {nativo
        ? React.cloneElement(hijo, { id, 'aria-describedby': msg ? idMsg : undefined, 'aria-invalid': error ? true : undefined })
        : hijo.type === SearchableSelect
          ? React.cloneElement(hijo, { ariaLabelledby: `${id}-tit` })
          : <div role="group" aria-labelledby={`${id}-tit`} aria-describedby={msg ? idMsg : undefined}>{hijo}</div>}
      {msg ? <small className={`field-msg${error ? ' field-msg-error' : ''}`} id={idMsg}>{msg}</small> : null}
    </div>
  );
}

/** Celda de una línea (perfume, gasto, venta): su etiqueta se ve en el celular; en PC la nombra la cabecera. */
function Celda({ titulo, children, invalido, grupo = false }) {
  const id = useId();
  if (grupo) {
    return (
      <div className="lt-celda">
        <span className="lt-celda-tit" id={`${id}-t`}>{titulo}</span>
        {React.cloneElement(React.Children.only(children), { ariaLabelledby: `${id}-t` })}
      </div>
    );
  }
  return (
    <label className={`lt-celda${invalido ? ' lt-invalido' : ''}`}>
      <span className="lt-celda-tit">{titulo}</span>
      {React.cloneElement(React.Children.only(children), { 'aria-invalid': invalido ? true : undefined })}
    </label>
  );
}

function Quitar({ etiqueta, onClick }) {
  return <button type="button" className="lt-quitar" aria-label={etiqueta} onClick={onClick}><Icono nombre="cerrar" tam={16} /></button>;
}

function Agregar({ children, onClick }) {
  return <Button size="sm" className="lt-agregar" onClick={onClick}><Icono nombre="mas" tam={15} />{children}</Button>;
}

/** Qué falta para guardar. Solo aparece después de intentar guardar. */
function Falta({ visible, faltas }) {
  if (!visible || !faltas.length) return null;
  return <p className="lt-falta" role="alert">Para guardar falta: {faltas.join(' · ')}.</p>;
}

function Previa({ titulo = 'Vista previa', filas, cargando, vacio }) {
  return (
    <div className="lt-previa" aria-live="polite">
      <div className="lt-previa-tit">{titulo}{cargando && <span className="lt-girando" aria-hidden="true" />}</div>
      {filas ? (
        <dl>
          {filas.filter(Boolean).map(([k, v, tono]) => (
            <div key={k} className={tono ? `lt-tono-${tono}` : ''}><dt>{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      ) : <p className="muted">{vacio || 'Completa los datos para ver el cálculo.'}</p>}
    </div>
  );
}

const entero = (v) => /^\d+$/.test(String(v ?? '').trim()) && Number(v) > 0;
const montoOk = (v) => String(v ?? '').trim() !== '' && Number(v) > 0 && /^\d+(\.\d{1,2})?$/.test(String(v).trim());
/** Deja solo dígitos y un punto decimal; convierte la coma del teclado en punto; máximo 2 decimales. */
const decimal = (v) => {
  let s = String(v ?? '').replace(/,/g, '.').replace(/[^\d.]/g, '');
  const i = s.indexOf('.');
  if (i >= 0) s = s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, '').slice(0, 2);
  return s;
};
const soloDigitos = (v) => String(v ?? '').replace(/\D/g, '');
const nuevaClave = () => Math.random().toString(36).slice(2);

async function crearPerfume({ nombre, dialog, aviso }) {
  const precio = await dialog.prompt({ title: `Nuevo perfume: ${nombre}`, label: 'Precio de venta (S/)', type: 'number', placeholder: 'Ej.: 120' });
  if (precio === null) return null;
  try {
    const p = await apiFetch('/products', { method: 'POST', body: { name: nombre.trim(), price: Number(String(precio).replace(',', '.')) || 0, cost: 0, stock: 0, igv_condition: 'gravado' } });
    if (p?.id) aviso(`Perfume «${nombre}» creado en el catálogo.`, 'success');
    return p?.id ? p : null;
  } catch (e) { aviso(e.message || 'No se pudo crear el perfume.', 'danger'); return null; }
}

// ── Nuevo lote ─────────────────────────────────────────────────────────────

const lineaVacia = () => ({ k: nuevaClave(), product_id: '', cantidad: '', costo_unitario: '', precio_esperado: '' });

export function NuevoLoteModal({ open, onClose, onCreado, aviso, dialog }) {
  const [productos, setProductos] = useProductos(open);
  const [f, setF] = useState(null);
  const [intento, setIntento] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const idem = useRef(claveIdempotencia());
  useEffect(() => {
    if (open) {
      idem.current = claveIdempotencia();
      setIntento(false);
      setF({ nombre: '', fecha_ingreso: hoyIso(), proveedor_texto: '', documento_tipo: 'Factura', documento_numero: '', observaciones: '', items: [lineaVacia()], gastos: [] });
    }
  }, [open]);
  if (!f) return null;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setItem = (i, k, v) => setF((x) => ({ ...x, items: x.items.map((it, j) => (j === i ? { ...it, [k]: v } : it)) }));
  const setGasto = (i, k, v) => setF((x) => ({ ...x, gastos: x.gastos.map((g, j) => (j === i ? { ...g, [k]: v } : g)) }));
  const usados = new Set(f.items.map((i) => String(i.product_id)).filter(Boolean));
  const nombreDe = (id) => productos.find((p) => String(p.id) === String(id))?.name || 'un perfume';

  const lineasOk = f.items.filter((i) => i.product_id);
  const faltas = [];
  if (!f.fecha_ingreso) faltas.push('la fecha de ingreso');
  if (!lineasOk.length) faltas.push('al menos un perfume');
  lineasOk.forEach((i) => {
    if (!entero(i.cantidad)) faltas.push(`la cantidad de ${nombreDe(i.product_id)}`);
    if (!montoOk(i.costo_unitario)) faltas.push(`el costo de ${nombreDe(i.product_id)}`);
  });
  f.gastos.forEach((g) => { if (!montoOk(g.monto)) faltas.push('el monto de un gasto (o quítalo)'); });

  const guardar = async () => {
    if (faltas.length) { setIntento(true); return; }
    setGuardando(true);
    try {
      const r = await apiFetch('/lotes-ingreso', {
        method: 'POST',
        body: {
          idempotency_key: idem.current,
          nombre: f.nombre.trim() || null, fecha_ingreso: f.fecha_ingreso, proveedor_texto: f.proveedor_texto.trim() || null,
          documento_tipo: f.documento_tipo || null, documento_numero: f.documento_numero.trim() || null, observaciones: f.observaciones.trim() || null,
          items: lineasOk.map((i) => ({ product_id: Number(i.product_id), cantidad: Number(i.cantidad), costo_unitario: Number(i.costo_unitario), precio_esperado: i.precio_esperado === '' ? null : Number(i.precio_esperado) })),
          gastos: f.gastos.map((g) => ({ tipo: g.tipo, monto: Number(g.monto), descripcion: g.descripcion || null, de_adquisicion: true })),
        },
      });
      aviso(r?.message || 'Lote creado.', 'success');
      onCreado?.(r?.id);
    } catch (e) { aviso(e.message || 'No se pudo crear el lote.', 'danger'); }
    finally { setGuardando(false); }
  };

  return (
    <Modal open={open} title="Nuevo lote" width="lg" className="lt-modal" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar borrador'}</Button></>}>
      <p className="lt-ayuda">Un lote es una compra completa. Queda como <b>borrador</b>: el stock entra a la venta cuando lo confirmes.</p>
      <div className="lt-form-grid">
        <Campo label="Nombre o descripción"><input value={f.nombre} onChange={(e) => set('nombre', e.target.value)} placeholder="Ej.: Importación Dubai noviembre" maxLength={160} /></Campo>
        <Campo label="Fecha de ingreso" hint="Ordena las salidas PEPS: lo que entró antes sale antes." error={intento && !f.fecha_ingreso ? 'Pon la fecha de ingreso.' : null}>
          <input type="date" value={f.fecha_ingreso} max={hoyIso()} onChange={(e) => set('fecha_ingreso', e.target.value)} />
        </Campo>
        <Campo label="Proveedor"><input value={f.proveedor_texto} onChange={(e) => set('proveedor_texto', e.target.value)} maxLength={160} autoComplete="organization" /></Campo>
        <Campo label="Documento de compra">
          <div className="lt-doc">
            <select aria-label="Tipo de documento" value={f.documento_tipo} onChange={(e) => set('documento_tipo', e.target.value)}>
              {['Factura', 'Boleta', 'DUA', 'Guía', 'Invoice', 'Otro'].map((t) => <option key={t}>{t}</option>)}
            </select>
            <input aria-label="Serie y número del documento" value={f.documento_numero} onChange={(e) => set('documento_numero', e.target.value)} placeholder="Serie y número" maxLength={60} />
          </div>
        </Campo>
      </div>

      <h4 className="lt-sub">Perfumes del lote</h4>
      <div className="lt-lineas">
        <div className="lt-linea lt-linea-cab" aria-hidden="true"><span>Perfume</span><span>Cantidad</span><span>Costo unit. (S/)</span><span>Precio esperado (S/)</span><span /></div>
        {f.items.map((it, i) => {
          const elegido = !!it.product_id;
          return (
            <div className="lt-linea" key={it.k}>
              <Celda titulo={`Perfume ${f.items.length > 1 ? i + 1 : ''}`.trim()} grupo>
                <SearchableSelect value={it.product_id} onChange={(v) => { setItem(i, 'product_id', v); const p = productos.find((x) => String(x.id) === String(v)); if (p && it.precio_esperado === '') setItem(i, 'precio_esperado', String(p.price ?? '')); }}
                  options={productos.filter((p) => !usados.has(String(p.id)) || String(p.id) === String(it.product_id))}
                  getMeta={(p) => (p.price ? money(p.price) : '')} placeholder="Busca el perfume…"
                  onCreate={async (q) => { const p = await crearPerfume({ nombre: q, dialog, aviso }); if (p) { setProductos((l) => [...l, p]); setItem(i, 'product_id', p.id); if (Number(p.price) > 0) setItem(i, 'precio_esperado', String(p.price)); } }}
                  createLabel={(q) => `Crear «${q}» en el catálogo`} />
              </Celda>
              <Celda titulo="Cantidad" invalido={intento && elegido && !entero(it.cantidad)}>
                <input inputMode="numeric" enterKeyHint="next" value={it.cantidad} onChange={(e) => setItem(i, 'cantidad', soloDigitos(e.target.value))} />
              </Celda>
              <Celda titulo="Costo c/u (S/)" invalido={intento && elegido && !montoOk(it.costo_unitario)}>
                <input inputMode="decimal" enterKeyHint="next" value={it.costo_unitario} onChange={(e) => setItem(i, 'costo_unitario', decimal(e.target.value))} />
              </Celda>
              <Celda titulo="Precio venta (S/)">
                <input inputMode="decimal" enterKeyHint="next" value={it.precio_esperado} onChange={(e) => setItem(i, 'precio_esperado', decimal(e.target.value))} />
              </Celda>
              <Quitar etiqueta={`Quitar ${elegido ? nombreDe(it.product_id) : 'esta línea'}`} onClick={() => setF((x) => ({ ...x, items: x.items.length > 1 ? x.items.filter((_, j) => j !== i) : [lineaVacia()] }))} />
            </div>
          );
        })}
        <Agregar onClick={() => setF((x) => ({ ...x, items: [...x.items, lineaVacia()] }))}>Otro perfume</Agregar>
      </div>

      <h4 className="lt-sub">Gastos de la compra <span className="muted">(transporte, courier, comisiones…)</span></h4>
      <div className="lt-lineas">
        {f.gastos.length > 0 && <div className="lt-linea lt-linea-gasto lt-linea-cab" aria-hidden="true"><span>Tipo</span><span>Detalle</span><span>Monto (S/)</span><span /></div>}
        {f.gastos.map((g, i) => (
          <div className="lt-linea lt-linea-gasto" key={g.k}>
            <Celda titulo="Tipo de gasto">
              <select value={g.tipo} onChange={(e) => setGasto(i, 'tipo', e.target.value)}>
                {[['transporte', 'Transporte'], ['courier', 'Courier'], ['comision', 'Comisión'], ['aduana', 'Aduana / impuestos'], ['otro', 'Otro']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Celda>
            <Celda titulo="Detalle (opcional)">
              <input value={g.descripcion} onChange={(e) => setGasto(i, 'descripcion', e.target.value)} maxLength={200} />
            </Celda>
            <Celda titulo="Monto (S/)" invalido={intento && !montoOk(g.monto)}>
              <input inputMode="decimal" value={g.monto} onChange={(e) => setGasto(i, 'monto', decimal(e.target.value))} />
            </Celda>
            <Quitar etiqueta="Quitar este gasto" onClick={() => setF((x) => ({ ...x, gastos: x.gastos.filter((_, j) => j !== i) }))} />
          </div>
        ))}
        <Agregar onClick={() => setF((x) => ({ ...x, gastos: [...x.gastos, { k: nuevaClave(), tipo: 'courier', descripcion: '', monto: '' }] }))}>Gasto</Agregar>
      </div>
      <Campo label="Observaciones"><textarea rows={2} value={f.observaciones} onChange={(e) => set('observaciones', e.target.value)} maxLength={2000} /></Campo>
      <Falta visible={intento} faltas={faltas} />
    </Modal>
  );
}

// ── Agregar stock ──────────────────────────────────────────────────────────

export function AgregarStockModal({ open, lote, productoInicial, onClose, onHecho, aviso, dialog }) {
  const [productos, setProductos] = useProductos(open);
  const [f, setF] = useState(null);
  const [intento, setIntento] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const idem = useRef(claveIdempotencia());
  useEffect(() => {
    if (open) {
      idem.current = claveIdempotencia();
      setIntento(false);
      const it = productoInicial ? (lote?.items || []).find((x) => x.product_id === productoInicial) : null;
      setF({ product_id: productoInicial || '', cantidad: '', costo_unitario: it ? String(it.costo_unitario ?? '') : '', precio_esperado: it ? String(it.precio_esperado ?? '') : '', fecha: hoyIso(), documento: '', gasto_adicional: '', observaciones: '', actualizar_precio: false });
    }
  }, [open, productoInicial, lote]);
  const valido = !!f && !!f.product_id && entero(f.cantidad) && montoOk(f.costo_unitario);
  const [prev, cargando] = useSimulacion(f ? { accion: 'ingreso', lote_id: lote?.id, product_id: Number(f.product_id) || null, cantidad: Number(f.cantidad) || 0,
    costo_unitario: Number(f.costo_unitario) || 0, precio_esperado: f.precio_esperado === '' ? null : Number(f.precio_esperado), gasto_adicional: Number(f.gasto_adicional) || 0 } : {}, open && valido);
  if (!f || !lote) return null;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const borrador = lote.estado === 'pendiente';
  const otraCompra = valido && !borrador && diasEntre(lote.fecha_ingreso, f.fecha) > 7;
  const item = (lote.items || []).find((x) => String(x.product_id) === String(f.product_id));
  const producto = productos.find((p) => String(p.id) === String(f.product_id));
  const nombre = producto?.name || item?.producto || 'el perfume';
  const precioCatalogo = producto ? Number(producto.price) : null;
  // El Punto de venta y la tienda cobran un solo precio por perfume: si el nuevo es distinto, se ofrece cambiarlo.
  const precioDistinto = !borrador && precioCatalogo !== null && montoOk(f.precio_esperado) && Number(f.precio_esperado) !== precioCatalogo;
  const faltas = [];
  if (!f.product_id) faltas.push('el perfume');
  if (!entero(f.cantidad)) faltas.push('la cantidad');
  if (!montoOk(f.costo_unitario)) faltas.push('el costo unitario');

  const guardar = async () => {
    if (faltas.length) { setIntento(true); return; }
    const cambiaPrecio = precioDistinto && f.actualizar_precio;
    const ok = await dialog.confirm({
      title: borrador ? 'Agregar al borrador' : 'Confirmar entrada',
      text: borrador
        ? `Se agregan ${f.cantidad} unidades de ${nombre} al borrador ${lote.codigo}.`
        : `Entran ${f.cantidad} unidades de ${nombre} a ${money(f.costo_unitario)} c/u como un ingreso aparte del lote ${lote.codigo}. Las unidades anteriores conservan su costo y se venden primero.${cambiaPrecio ? ` El precio de venta pasa de ${money(precioCatalogo)} a ${money(f.precio_esperado)} en el Punto de venta y la tienda.` : ''}`,
      confirmText: borrador ? 'Sí, agregar' : 'Registrar entrada',
    });
    if (!ok) return;
    setGuardando(true);
    try {
      await apiFetch(`/lotes-ingreso/${lote.id}/stock`, {
        method: 'POST',
        body: { idempotency_key: idem.current, product_id: Number(f.product_id), cantidad: Number(f.cantidad), costo_unitario: Number(f.costo_unitario),
          precio_esperado: f.precio_esperado === '' ? null : Number(f.precio_esperado), fecha: f.fecha || null, documento: f.documento.trim() || null,
          gasto_adicional: Number(f.gasto_adicional) || null, observaciones: f.observaciones.trim() || null, actualizar_precio: cambiaPrecio },
      });
      aviso(cambiaPrecio ? 'Entrada registrada y precio de venta actualizado.' : (borrador ? 'Perfume agregado al borrador.' : 'Entrada registrada.'), 'success');
      onHecho?.();
    } catch (e) { aviso(e.message || 'No se pudo registrar la entrada.', 'danger'); }
    finally { setGuardando(false); }
  };

  return (
    <Modal open={open} title={borrador ? 'Agregar perfume al borrador' : 'Registrar entrada'} width="lg" className="lt-modal" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : (borrador ? 'Agregar al borrador' : 'Registrar entrada')}</Button></>}>
      <div className="lt-modal-cols">
        <div>
          {!borrador && <p className="lt-ayuda">Unidades que llegan a este lote. Si te las vendieron a otro costo, entran como un ingreso aparte: las anteriores conservan su costo y se venden primero (PEPS).</p>}
          <div className="lt-form-grid">
            <Campo label="Lote"><input value={`${lote.codigo}${lote.nombre ? ` · ${lote.nombre}` : ''}`} readOnly /></Campo>
            <Campo label="Perfume" hint={item ? `En este lote quedan ${intFmt(item.stock)} unidades a ${money(item.costo_unitario)}.` : 'Elige uno del catálogo o créalo.'} error={intento && !f.product_id ? 'Elige el perfume.' : null}>
              <SearchableSelect value={f.product_id} onChange={(v) => { set('product_id', v); const it = (lote.items || []).find((x) => String(x.product_id) === String(v)); const p = productos.find((x) => String(x.id) === String(v)); set('precio_esperado', String(it?.precio_esperado ?? p?.price ?? '')); if (it) set('costo_unitario', String(it.costo_unitario ?? '')); }}
                options={productos} getMeta={(p) => (p.price ? money(p.price) : '')} placeholder="Busca el perfume…"
                onCreate={async (q) => { const p = await crearPerfume({ nombre: q, dialog, aviso }); if (p) { setProductos((l) => [...l, p]); set('product_id', p.id); if (Number(p.price) > 0) set('precio_esperado', String(p.price)); } }}
                createLabel={(q) => `Crear «${q}» en el catálogo`} />
            </Campo>
            <Campo label="Cantidad que entra" error={intento && !entero(f.cantidad) ? 'Escribe cuántos frascos entran.' : null}>
              <input inputMode="numeric" value={f.cantidad} onChange={(e) => set('cantidad', soloDigitos(e.target.value))} />
            </Campo>
            <Campo label="Costo por unidad (S/)" hint={item && !borrador ? 'Si te subieron el precio, escribe el costo nuevo.' : null} error={intento && !montoOk(f.costo_unitario) ? 'Escribe el costo por frasco (mayor a 0).' : null}>
              <input inputMode="decimal" value={f.costo_unitario} onChange={(e) => set('costo_unitario', decimal(e.target.value))} />
            </Campo>
            <Campo label="Precio de venta (S/)"><input inputMode="decimal" value={f.precio_esperado} onChange={(e) => set('precio_esperado', decimal(e.target.value))} /></Campo>
            {!borrador && <Campo label="Fecha de ingreso"><input type="date" value={f.fecha} max={hoyIso()} onChange={(e) => set('fecha', e.target.value)} /></Campo>}
            {!borrador && <Campo label="Proveedor"><input value={lote.proveedor || '—'} readOnly /></Campo>}
            {!borrador && <Campo label="Documento de compra"><input value={f.documento} onChange={(e) => set('documento', e.target.value)} maxLength={60} placeholder="Serie y número" /></Campo>}
            {!borrador && <Campo label="Gastos adicionales (S/)" hint="Flete o courier de esta entrada. Suman a la inversión del lote."><input inputMode="decimal" value={f.gasto_adicional} onChange={(e) => set('gasto_adicional', decimal(e.target.value))} /></Campo>}
          </div>
          {precioDistinto && (
            <label className="lt-check">
              <input type="checkbox" checked={f.actualizar_precio} onChange={(e) => set('actualizar_precio', e.target.checked)} />
              <span><b>Cobrar desde hoy {money(f.precio_esperado)}</b> (ahora se cobra {money(precioCatalogo)}) en el Punto de venta y la tienda web. Vale para todas las unidades de {nombre}, también las que quedan de antes.</span>
            </label>
          )}
          <Campo label="Observaciones"><textarea rows={2} value={f.observaciones} onChange={(e) => set('observaciones', e.target.value)} maxLength={500} /></Campo>
          {otraCompra && <p className="lt-aviso">Esta fecha está a más de una semana de la del lote ({fechaCorta(lote.fecha_ingreso)}). Si es una compra aparte, crea un lote nuevo: así cada compra muestra su propia ganancia.</p>}
          <Falta visible={intento} faltas={faltas} />
        </div>
        <Previa cargando={cargando} filas={prev && !prev.message ? [
          ['Stock anterior', intFmt(prev.stock_anterior)],
          ['Entran', `+${intFmt(prev.cantidad)}`],
          ['Nuevo stock', intFmt(prev.nuevo_stock), 'fuerte'],
          ['Costo de esta entrada', money(prev.costo_ingreso)],
          ['Nueva inversión del lote', money(prev.nueva_inversion)],
          ['Venta potencial adicional', money(prev.venta_potencial_adicional)],
          ['Ganancia potencial adicional', money(prev.ganancia_potencial_adicional), Number(prev.ganancia_potencial_adicional) >= 0 ? 'pos' : 'neg'],
        ] : null} />
      </div>
    </Modal>
  );
}

// ── Salida: merma, muestra o regalo, devolución al proveedor ──────────────

const MOTIVOS_MERMA_DEF = { danado: 'Producto dañado', filtracion: 'Filtración', rotura: 'Rotura', robo: 'Robo', extravio: 'Extravío', vencimiento: 'Vencimiento', faltante: 'Faltante físico', otro: 'Otro' };
const MOTIVOS_DEV_DEF = { defectuoso: 'Producto defectuoso', equivocado: 'Producto equivocado', acuerdo: 'Acuerdo con el proveedor', otro: 'Otro' };
const CLASES_SALIDA = [
  ['merma', 'Merma o pérdida', 'danado'],
  ['muestra', 'Muestra o regalo', 'muestra'],
  ['devolucion', 'Devolución al proveedor', 'defectuoso'],
];

export function SalidaModal({ open, lote, productoInicial, motivos, onClose, onHecho, aviso, dialog }) {
  const [f, setF] = useState(null);
  const [foto, setFoto] = useState(null);
  const [intento, setIntento] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const idem = useRef(claveIdempotencia());
  useEffect(() => {
    if (open) { idem.current = claveIdempotencia(); setFoto(null); setIntento(false); setF({ clase: 'merma', product_id: productoInicial || '', capa_id: '', cantidad: '', motivo: 'danado', fecha: hoyIso(), observaciones: '' }); }
  }, [open, productoInicial]);
  const item = f ? (lote?.items || []).find((x) => String(x.product_id) === String(f.product_id)) : null;
  const esDev = f?.clase === 'devolucion';
  const [prev, cargando] = useSimulacion(f ? { accion: esDev ? 'devolucion_proveedor' : 'merma', lote_id: lote?.id, product_id: Number(f.product_id) || null, cantidad: Number(f.cantidad) || 0 } : {}, open && !!f?.product_id && entero(f?.cantidad));
  if (!f || !lote) return null;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const capas = (lote.capas || []).filter((c) => String(c.product_id) === String(f.product_id) && c.stock > 0);
  const motivosMerma = Object.fromEntries(Object.entries(motivos?.merma || MOTIVOS_MERMA_DEF).filter(([k]) => k !== 'muestra'));
  const lista = esDev ? (motivos?.devolucion_proveedor || MOTIVOS_DEV_DEF) : motivosMerma;
  const clase = CLASES_SALIDA.find(([k]) => k === f.clase);
  const excede = item && Number(f.cantidad) > item.stock;
  const faltas = [];
  if (!f.product_id) faltas.push('el perfume');
  if (!entero(f.cantidad)) faltas.push('la cantidad');
  if (excede) faltas.push(`una cantidad de hasta ${item.stock}`);

  const guardar = async () => {
    if (faltas.length) { setIntento(true); return; }
    const quien = item?.producto || 'este perfume';
    const texto = {
      merma: `Salen ${f.cantidad} unidades de ${quien} por «${lista[f.motivo]}». Es una pérdida, no una venta.`,
      muestra: `Salen ${f.cantidad} unidades de ${quien} como muestra o regalo. No hay cobro: su costo cuenta como merma.`,
      devolucion: `Regresan ${f.cantidad} unidades de ${quien} al proveedor. Su costo deja de contar en la inversión del lote.`,
    }[f.clase];
    const ok = await dialog.confirm({ title: 'Registrar salida', danger: f.clase === 'merma', confirmText: 'Registrar salida', text: `${texto} Queda en el historial.` });
    if (!ok) return;
    setGuardando(true);
    try {
      const fd = new FormData();
      fd.append('idempotency_key', idem.current);
      fd.append('tipo', esDev ? 'devolucion_proveedor' : 'merma');
      fd.append('product_id', String(f.product_id));
      if (f.capa_id) fd.append('capa_id', String(f.capa_id));
      fd.append('cantidad', String(f.cantidad));
      fd.append('motivo', f.clase === 'muestra' ? 'muestra' : f.motivo);
      fd.append('fecha', f.fecha);
      if (f.observaciones.trim()) fd.append('observaciones', f.observaciones.trim());
      if (foto) fd.append('evidencia', foto);
      await apiFetch(`/lotes-ingreso/${lote.id}/ajustes`, { method: 'POST', body: fd });
      aviso('Salida registrada.', 'success');
      onHecho?.();
    } catch (e) { aviso(e.message || 'No se pudo registrar la salida.', 'danger'); }
    finally { setGuardando(false); }
  };

  return (
    <Modal open={open} title="Registrar salida" width="lg" className="lt-modal" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant={f.clase === 'merma' ? 'danger' : 'primary'} disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Registrar salida'}</Button></>}>
      <div className="lt-modal-cols">
        <div>
          <div className="lt-seg" role="radiogroup" aria-label="Tipo de salida">
            {CLASES_SALIDA.map(([v, l, motivo]) => (
              <button key={v} type="button" role="radio" aria-checked={f.clase === v} onClick={() => { setIntento(false); setF((x) => ({ ...x, clase: v, motivo })); }}>{l}</button>
            ))}
          </div>
          <p className="lt-ayuda">{{
            merma: 'Frascos que se rompieron, se filtraron, se perdieron o faltan. Es una pérdida: no cuenta como venta.',
            muestra: 'Frascos que salen sin cobro: muestras, regalos, uso propio. Su costo cuenta como merma.',
            devolucion: 'Frascos que regresan al proveedor. No es una pérdida: reduce la inversión del lote.',
          }[f.clase]}</p>
          <div className="lt-form-grid">
            <Campo label="Perfume" error={intento && !f.product_id ? 'Elige el perfume.' : null}>
              <select value={f.product_id} onChange={(e) => { set('product_id', e.target.value); set('capa_id', ''); }}>
                <option value="">Elige…</option>
                {(lote.items || []).filter((i) => i.stock > 0).map((i) => <option key={i.product_id} value={i.product_id}>{i.producto} · {intFmt(i.stock)} u</option>)}
              </select>
            </Campo>
            <Campo label="Cantidad que sale" error={excede ? `Solo hay ${item.stock} unidades.` : (intento && !entero(f.cantidad) ? 'Escribe cuántos frascos salen.' : null)}>
              <input inputMode="numeric" value={f.cantidad} onChange={(e) => set('cantidad', soloDigitos(e.target.value))} />
            </Campo>
            {clase[0] !== 'muestra' && (
              <Campo label="Motivo">
                <select value={f.motivo} onChange={(e) => set('motivo', e.target.value)}>{Object.entries(lista).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              </Campo>
            )}
            <Campo label="De qué ingreso" hint={capas.length < 2 ? 'Este perfume tiene un solo ingreso en el lote.' : 'Si no sabes, se toma el más antiguo (PEPS).'}>
              <select value={f.capa_id} onChange={(e) => set('capa_id', e.target.value)} disabled={capas.length < 2}>
                <option value="">El más antiguo (PEPS)</option>
                {capas.map((c) => <option key={c.id} value={c.id}>{c.capa} · {money(c.costo_unitario)} · {intFmt(c.stock)} u</option>)}
              </select>
            </Campo>
            <Campo label="Fecha"><input type="date" value={f.fecha} max={hoyIso()} onChange={(e) => set('fecha', e.target.value)} /></Campo>
            {f.clase === 'merma' && <Campo label="Foto de evidencia (opcional)"><input type="file" accept="image/*" capture="environment" onChange={(e) => setFoto(e.target.files?.[0] || null)} /></Campo>}
          </div>
          <Campo label="Observaciones"><textarea rows={2} value={f.observaciones} onChange={(e) => set('observaciones', e.target.value)} maxLength={500} placeholder={f.clase === 'muestra' ? 'Ej.: regalo a cliente frecuente' : ''} /></Campo>
          <Falta visible={intento} faltas={faltas} />
        </div>
        <Previa cargando={cargando} filas={prev && !prev.message ? (esDev ? [
          ['Stock anterior', intFmt(prev.stock_anterior)],
          ['Regresan al proveedor', intFmt(prev.cantidad)],
          ['Costo que se recupera', money(prev.costo), 'pos'],
          ['Stock restante', intFmt(prev.nuevo_stock), 'fuerte'],
        ] : [
          ['Costo que se pierde', money(prev.costo), 'neg'],
          ['Venta potencial perdida', money(prev.venta_potencial_perdida), 'neg'],
          ['Impacto en la ganancia proyectada', conSigno(-Number(prev.impacto_ganancia || 0), money), 'neg'],
          ['Stock restante', intFmt(prev.nuevo_stock), 'fuerte'],
          prev.capas?.length ? ['Sale de', prev.capas.map((c) => `${c.capa} (${c.cantidad} u a ${money(c.costo_unitario)})`).join(' · ')] : null,
          prev.faltante > 0 ? ['Falta stock', `${prev.faltante} u`, 'neg'] : null,
        ]) : null} />
      </div>
    </Modal>
  );
}

// ── Corregir conteo (el saldo nunca se edita a mano) ───────────────────────

export function AjusteModal({ open, lote, productoInicial, motivos, onClose, onHecho, aviso, dialog }) {
  const [f, setF] = useState(null);
  const [intento, setIntento] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const idem = useRef(claveIdempotencia());
  useEffect(() => {
    if (open) { idem.current = claveIdempotencia(); setIntento(false); setF({ product_id: productoInicial || '', cantidad_fisica: '', motivo: 'conteo', fecha: hoyIso(), observaciones: '' }); }
  }, [open, productoInicial]);
  const numeroOk = /^\d+$/.test(String(f?.cantidad_fisica ?? ''));
  const [prev, cargando] = useSimulacion(f ? { accion: 'ajuste', lote_id: lote?.id, product_id: Number(f.product_id) || null, cantidad_fisica: Number(f.cantidad_fisica) } : {}, open && !!f?.product_id && numeroOk);
  if (!f || !lote) return null;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const lista = motivos?.correccion || {};
  const sinDiferencia = prev && prev.diferencia === 0;
  const faltas = [];
  if (!f.product_id) faltas.push('el perfume');
  if (!numeroOk) faltas.push('la cantidad que contaste');
  if (sinDiferencia) faltas.push('una diferencia (el conteo coincide con el sistema)');
  if (f.observaciones.trim().length < 3) faltas.push('explicar el ajuste');

  const guardar = async () => {
    if (faltas.length) { setIntento(true); return; }
    const texto = `El sistema tiene ${prev?.stock_anterior ?? '?'} y contaste ${f.cantidad_fisica}. Se registra un ${prev?.diferencia > 0 ? 'ajuste positivo' : 'ajuste negativo'} de ${Math.abs(prev?.diferencia || 0)} unidades.`;
    if (!(await dialog.confirm({ title: 'Confirmar corrección', text: texto, confirmText: 'Registrar' }))) return;
    setGuardando(true);
    try {
      await apiFetch(`/lotes-ingreso/${lote.id}/ajustes`, {
        method: 'POST',
        body: { idempotency_key: idem.current, tipo: 'correccion', product_id: Number(f.product_id), motivo: f.motivo, fecha: f.fecha, observaciones: f.observaciones.trim() || null, cantidad_fisica: Number(f.cantidad_fisica) },
      });
      aviso('Conteo corregido.', 'success');
      onHecho?.();
    } catch (e) { aviso(e.message || 'No se pudo registrar el ajuste.', 'danger'); }
    finally { setGuardando(false); }
  };

  return (
    <Modal open={open} title="Corregir conteo" width="lg" className="lt-modal" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Registrar ajuste'}</Button></>}>
      <div className="lt-modal-cols">
        <div>
          <p className="lt-ayuda">Cuenta los frascos y escribe lo que encontraste. El sistema calcula la diferencia y deja el movimiento en el historial. El saldo nunca se edita a mano.</p>
          <div className="lt-form-grid">
            <Campo label="Perfume" error={intento && !f.product_id ? 'Elige el perfume.' : null}>
              <select value={f.product_id} onChange={(e) => set('product_id', e.target.value)}>
                <option value="">Elige…</option>
                {(lote.items || []).map((i) => <option key={i.product_id} value={i.product_id}>{i.producto} · {intFmt(i.stock)} u</option>)}
              </select>
            </Campo>
            <Campo label="Cantidad física encontrada" error={intento && !numeroOk ? 'Escribe cuántos frascos contaste (0 si no hay).' : (sinDiferencia ? 'Coincide con el sistema: no hay nada que ajustar.' : null)}>
              <input inputMode="numeric" value={f.cantidad_fisica} onChange={(e) => set('cantidad_fisica', soloDigitos(e.target.value))} />
            </Campo>
            <Campo label="Motivo"><select value={f.motivo} onChange={(e) => set('motivo', e.target.value)}>{Object.entries(lista).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Campo>
            <Campo label="Fecha"><input type="date" value={f.fecha} max={hoyIso()} onChange={(e) => set('fecha', e.target.value)} /></Campo>
          </div>
          <Campo label="Explica el ajuste (obligatorio)" error={intento && f.observaciones.trim().length < 3 ? 'Cuenta en pocas palabras por qué ajustas.' : null}>
            <textarea rows={2} value={f.observaciones} onChange={(e) => set('observaciones', e.target.value)} maxLength={500} placeholder="Ej.: conteo del 26-11 con Henrry" />
          </Campo>
          <Falta visible={intento} faltas={faltas} />
        </div>
        <Previa cargando={cargando} filas={prev && !prev.message ? [
          ['Cantidad anterior', intFmt(prev.stock_anterior)],
          ['Cantidad física encontrada', intFmt(prev.cantidad_fisica)],
          ['Diferencia', `${prev.diferencia > 0 ? '+' : ''}${intFmt(prev.diferencia)}`, prev.diferencia > 0 ? 'pos' : prev.diferencia < 0 ? 'neg' : null],
          ['Tipo de ajuste', prev.tipo],
          ['Costo asociado', money(prev.costo_asociado)],
        ] : null} />
      </div>
    </Modal>
  );
}

// ── Gasto del lote ─────────────────────────────────────────────────────────

export function GastoModal({ open, lote, tipos, onClose, onHecho, aviso }) {
  const [f, setF] = useState(null);
  const [intento, setIntento] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const idem = useRef(claveIdempotencia());
  useEffect(() => { if (open) { idem.current = claveIdempotencia(); setIntento(false); setF({ tipo: 'transporte', monto: '', descripcion: '', de_adquisicion: true, fecha: hoyIso() }); } }, [open]);
  if (!f || !lote) return null;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const faltas = montoOk(f.monto) ? [] : ['el monto'];
  const guardar = async () => {
    if (faltas.length) { setIntento(true); return; }
    setGuardando(true);
    try {
      await apiFetch(`/lotes-ingreso/${lote.id}/gastos`, { method: 'POST', body: { idempotency_key: idem.current, ...f, monto: Number(f.monto), descripcion: f.descripcion.trim() || null } });
      aviso('Gasto registrado.', 'success');
      onHecho?.();
    } catch (e) { aviso(e.message || 'No se pudo registrar el gasto.', 'danger'); }
    finally { setGuardando(false); }
  };
  return (
    <Modal open={open} title={`Gasto del lote ${lote.codigo}`} className="lt-modal" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Registrar gasto'}</Button></>}>
      <div className="lt-form-grid">
        <Campo label="Tipo"><select value={f.tipo} onChange={(e) => set('tipo', e.target.value)}>{Object.entries(tipos || {}).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Campo>
        <Campo label="Monto (S/)" error={intento && faltas.length ? 'Escribe el monto (mayor a 0).' : null}><input inputMode="decimal" value={f.monto} onChange={(e) => set('monto', decimal(e.target.value))} /></Campo>
        <Campo label="Detalle (opcional)"><input value={f.descripcion} onChange={(e) => set('descripcion', e.target.value)} maxLength={200} /></Campo>
        <Campo label="Fecha"><input type="date" value={f.fecha} max={hoyIso()} onChange={(e) => set('fecha', e.target.value)} /></Campo>
      </div>
      <label className="lt-check">
        <input type="checkbox" checked={f.de_adquisicion} onChange={(e) => set('de_adquisicion', e.target.checked)} />
        <span><b>Es parte de la compra</b> (flete, courier, aduana): suma a la inversión del lote. Si lo desmarcas es un gasto operativo (publicidad, comisión de venta): no suma a la inversión, pero resta de la ganancia neta.</span>
      </label>
    </Modal>
  );
}

// ── Nueva versión de la meta ───────────────────────────────────────────────

export function MetaModal({ open, lote, onClose, onHecho, aviso }) {
  const [nota, setNota] = useState('');
  const [ganancia, setGanancia] = useState('');
  const [guardando, setGuardando] = useState(false);
  const idem = useRef(claveIdempotencia());
  useEffect(() => { if (open) { idem.current = claveIdempotencia(); setNota(''); setGanancia(''); } }, [open]);
  if (!lote) return null;
  const m = lote.metricas || {};
  const guardar = async () => {
    setGuardando(true);
    try {
      await apiFetch(`/lotes-ingreso/${lote.id}/metas`, { method: 'POST', body: { idempotency_key: idem.current, nota: nota.trim() || null, ganancia_esperada: ganancia === '' ? null : Number(ganancia) } });
      aviso('Nueva proyección guardada. La meta original se conserva.', 'success');
      onHecho?.();
    } catch (e) { aviso(e.message || 'No se pudo guardar la proyección.', 'danger'); }
    finally { setGuardando(false); }
  };
  return (
    <Modal open={open} title="Nueva proyección de ganancia" className="lt-modal" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar versión'}</Button></>}>
      <p className="lt-ayuda">La meta original ({money(m.ganancia_esperada_original ?? 0)}) no se borra. Esta versión parte de lo vendido más lo que queda a su precio esperado: hoy la proyección es <b>{money(m.ganancia_final_proyectada)}</b>.</p>
      <Campo label="Ganancia esperada (S/)" hint={`Déjalo vacío para usar la proyección actual (${money(m.ganancia_final_proyectada)}).`}>
        <input inputMode="decimal" value={ganancia} onChange={(e) => setGanancia(decimal(e.target.value))} />
      </Campo>
      <Campo label="¿Por qué cambia?"><input value={nota} onChange={(e) => setNota(e.target.value)} maxLength={255} placeholder="Ej.: subimos el precio de Beach Party" /></Campo>
    </Modal>
  );
}

// ── Simular venta (vista previa PEPS antes de vender en el POS) ────────────

const lineaVenta = () => ({ k: nuevaClave(), product_id: '', cantidad: '1', precio: '', descuento: '' });

export function SimularVentaModal({ open, onClose, onIrAlPos }) {
  const [productos] = useProductos(open);
  const [lineas, setLineas] = useState([]);
  useEffect(() => { if (open) setLineas([lineaVenta()]); }, [open]);
  const items = lineas.filter((l) => l.product_id && entero(l.cantidad)).map((l) => ({ product_id: Number(l.product_id), cantidad: Number(l.cantidad), precio: l.precio === '' ? null : Number(l.precio), descuento: Number(l.descuento) || 0 }));
  const [prev, cargando] = useSimulacion({ accion: 'venta', items }, open && items.length > 0);
  const set = (i, k, v) => setLineas((x) => x.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const porId = useMemo(() => Object.fromEntries((prev?.lineas || []).map((l) => [l.product_id, l])), [prev]);
  return (
    <Modal open={open} title="Simular venta (PEPS)" width="lg" className="lt-modal" onClose={onClose}
      footer={<><Button onClick={onClose}>Cerrar</Button><Button variant="primary" onClick={onIrAlPos}>Ir al Punto de venta</Button></>}>
      <p className="lt-ayuda">Mira de qué lotes saldrá cada frasco y cuánto ganas antes de cobrar. La venta se registra en el <b>Punto de venta</b>, que emite el comprobante, cuadra la caja y lleva el crédito; allí se aplica este mismo orden PEPS.</p>
      <div className="lt-lineas">
        {lineas.length > 0 && <div className="lt-linea lt-linea-sim lt-linea-cab" aria-hidden="true"><span>Perfume</span><span>Cantidad</span><span>Precio (S/)</span><span>Descuento (S/)</span><span /></div>}
        {lineas.map((l, i) => {
          const r = porId[Number(l.product_id)];
          return (
            <div key={l.k} className="lt-sim-linea">
              <div className="lt-linea lt-linea-sim">
                <Celda titulo="Perfume" grupo>
                  <SearchableSelect value={l.product_id} onChange={(v) => { set(i, 'product_id', v); const p = productos.find((x) => String(x.id) === String(v)); if (p && l.precio === '') set(i, 'precio', String(p.price ?? '')); }}
                    options={productos} getMeta={(p) => `${intFmt(p.stock)} u`} placeholder="Busca el perfume…" />
                </Celda>
                <Celda titulo="Cantidad"><input inputMode="numeric" value={l.cantidad} onChange={(e) => set(i, 'cantidad', soloDigitos(e.target.value))} /></Celda>
                <Celda titulo="Precio (S/)"><input inputMode="decimal" value={l.precio} onChange={(e) => set(i, 'precio', decimal(e.target.value))} /></Celda>
                <Celda titulo="Descuento (S/)"><input inputMode="decimal" value={l.descuento} onChange={(e) => set(i, 'descuento', decimal(e.target.value))} /></Celda>
                <Quitar etiqueta="Quitar esta línea" onClick={() => setLineas((x) => (x.length > 1 ? x.filter((_, j) => j !== i) : [lineaVenta()]))} />
              </div>
              {r && (
                <div className="lt-sim-capas">
                  {r.capas.map((c, j) => <span key={j} className="lt-chip">{c.lote} · {c.cantidad} u a {money(c.costo_unitario)}</span>)}
                  {r.faltante > 0 && <span className="lt-chip lt-tono-neg">Faltan {r.faltante} u</span>}
                  <span className="muted">Stock {intFmt(r.stock)} · costo {money(r.costo_peps)} · ganancia {money(r.ganancia_bruta)}</span>
                </div>
              )}
            </div>
          );
        })}
        <Agregar onClick={() => setLineas((x) => [...x, lineaVenta()])}>Otro perfume</Agregar>
      </div>
      <Previa titulo="Resultado" cargando={cargando} vacio="Elige un perfume para ver el cálculo." filas={prev && items.length ? [
        ['Importe de venta', money(prev.venta_total), 'fuerte'],
        ['Descuentos', money(prev.descuentos)],
        ['Costo PEPS', money(prev.costo_peps)],
        ['Ganancia bruta', money(prev.ganancia_bruta), Number(prev.ganancia_bruta) >= 0 ? 'pos' : 'neg'],
        ['Margen', pct(prev.margen_pct)],
        prev.hay_faltantes ? ['Atención', 'No alcanza el stock para alguna línea', 'neg'] : null,
      ] : null} />
    </Modal>
  );
}
