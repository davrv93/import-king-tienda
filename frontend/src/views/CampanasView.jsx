// ═══════════════════════════════════════════════════════════════════════════
// CAMPAÑAS — campañas de marca sobre las órdenes (app «campanas» del Hub).
//
// Import King vende por campañas que llegan en fechas distintas (Armaf esta
// semana, Hawas la siguiente). Aquí se crean, se cierran, se marca cuál es la
// «actual» y se ve cuánto rindió cada una. La asignación automática la hace el
// backend al crear cada orden (Campanas::alCrear); aquí solo se corrige en
// masa. Sin la app instalada esta pantalla no aparece en el menú.
// ═══════════════════════════════════════════════════════════════════════════

import '../styles/vistas/campanas.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, Field, intFmt, Modal, money, useDialog, useToast } from '../core/shared.jsx';
import { usePermission } from '../core/permissions.js';
import { CAMPANA_COLORES, CAMPANA_COLOR_ETIQUETAS, claseColor, estadoCampana, etiquetaOpcion, etiquetaRango } from '../core/campanas.js';
import CampanaPill from '../components/campanas/CampanaPill.jsx';

const hoyIso = () => new Date().toISOString().slice(0, 10);
const FORM_VACIO = () => ({ nombre: '', marca: '', fecha_inicio: hoyIso(), fecha_fin: '', color: 'primary', notas: '', actual: false });

export default function CampanasView({ toast: toastProp, currentUser }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();
  const puede = usePermission(currentUser).can('wa:validar');

  const [items, setItems] = useState([]);
  const [sinCampana, setSinCampana] = useState(0);
  const [vigenteId, setVigenteId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sinTabla, setSinTabla] = useState(false);

  const [form, setForm] = useState(null);          // alta/edición: {id?, ...campos}
  const [guardando, setGuardando] = useState(false);
  const [asignar, setAsignar] = useState(null);    // asignación masiva
  const [previa, setPrevia] = useState(null);
  const [rango, setRango] = useState({ desde: '', hasta: '' });
  const [comparativa, setComparativa] = useState(null);
  const [comparando, setComparando] = useState(false);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch('/botica/campanas');
      setItems(asArray(r?.items)); setSinCampana(Number(r?.sin_campana || 0));
      setVigenteId(r?.vigente_id ?? null); setSinTabla(!!r?.sin_tabla);
    } catch (e) { aviso(e.message || 'No se pudieron cargar las campañas.', 'danger'); }
    finally { setLoading(false); }
  }, [aviso]);
  useEffect(() => { cargar(); }, [cargar]);

  const abiertas = useMemo(() => items.filter((c) => c.estado === 'abierta'), [items]);

  // ── Alta / edición ──
  const guardar = async () => {
    if (!form.nombre.trim()) { aviso('Escribe el nombre de la campaña.', 'warning'); return; }
    if (form.fecha_fin && form.fecha_fin < form.fecha_inicio) { aviso('La fecha de cierre no puede ser anterior a la de inicio.', 'warning'); return; }
    setGuardando(true);
    try {
      const body = { nombre: form.nombre.trim(), marca: form.marca.trim(), fecha_inicio: form.fecha_inicio, fecha_fin: form.fecha_fin || '', color: form.color, notas: form.notas };
      if (form.id) await apiFetch(`/botica/campanas/${form.id}`, { method: 'PUT', body });
      else await apiFetch('/botica/campanas', { method: 'POST', body: { ...body, actual: !!form.actual } });
      aviso(form.id ? `Campaña «${body.nombre}» guardada.` : `Campaña «${body.nombre}» creada: las órdenes nuevas de esas fechas caerán ahí.`, 'success');
      setForm(null); cargar();
    } catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
    finally { setGuardando(false); }
  };

  const accion = async (c, ruta, exito) => {
    try {
      await apiFetch(`/botica/campanas/${c.id}/${ruta}`, { method: 'POST', body: {} });
      aviso(exito, 'success'); cargar();
    } catch (e) { aviso(e.message || 'No se pudo completar.', 'danger'); }
  };
  const cerrar = async (c) => {
    const ok = await dialog.confirm({
      title: `¿Cerrar la campaña «${c.nombre}»?`,
      text: 'Deja de recibir órdenes nuevas. Las que ya tiene se quedan tal cual y puedes reabrirla cuando quieras.',
      confirmText: 'Cerrar campaña',
    });
    if (ok) accion(c, 'cerrar', `Campaña «${c.nombre}» cerrada.`);
  };
  const eliminar = async (c) => {
    const ok = await dialog.confirm({
      title: `¿Eliminar la campaña «${c.nombre}»?`,
      text: 'Solo se puede eliminar una campaña sin órdenes. No se puede deshacer.',
      danger: true, confirmText: 'Eliminar',
    });
    if (!ok) return;
    try { await apiFetch(`/botica/campanas/${c.id}`, { method: 'DELETE' }); aviso(`Campaña «${c.nombre}» eliminada.`, 'success'); cargar(); }
    catch (e) { aviso(e.message || 'No se pudo eliminar.', 'danger'); }
  };

  // ── Asignación masiva ──
  const marcaDe = (id) => (items.find((c) => String(c.id) === String(id))?.marca || '').trim();
  const abrirAsignar = (c = null) => {
    setPrevia(null);
    const campana_id = c ? String(c.id) : (abiertas[0] ? String(abiertas[0].id) : '');
    setAsignar({ campana_id, por_marca: !!marcaDe(campana_id), desde: '', hasta: '', solo_sin_campana: true });
  };
  const cuerpoAsignar = () => ({
    campana_id: asignar.campana_id === '' ? null : Number(asignar.campana_id),
    por_marca: !!asignar.por_marca,
    desde: asignar.desde || '', hasta: asignar.hasta || '', solo_sin_campana: !!asignar.solo_sin_campana,
  });
  const verPrevia = async () => {
    if (!asignar.por_marca && !asignar.desde && !asignar.hasta && !asignar.solo_sin_campana) { aviso('Elige un rango de fechas o marca «solo las órdenes sin campaña».', 'warning'); return; }
    try { setPrevia(await apiFetch('/botica/campanas/asignar', { method: 'POST', body: { ...cuerpoAsignar(), previa: true } })); }
    catch (e) { aviso(e.message || 'No se pudo calcular.', 'danger'); }
  };
  const confirmarAsignar = async () => {
    if (!previa) { await verPrevia(); return; }
    if (!previa.n) { aviso('No hay órdenes que cumplan ese criterio.', 'warning'); return; }
    const destino = asignar.campana_id === '' ? null : items.find((c) => String(c.id) === asignar.campana_id);
    const ok = await dialog.confirm({
      title: destino ? `¿Pasar ${intFmt(previa.n)} ${previa.n === 1 ? 'orden' : 'órdenes'} a «${destino.nombre}»?` : `¿Quitar la campaña a ${intFmt(previa.n)} ${previa.n === 1 ? 'orden' : 'órdenes'}?`,
      text: `Suman ${money(previa.total)}.${previa.ya_en_otra ? ` ${intFmt(previa.ya_en_otra)} ya estaban en otra campaña y cambiarán.` : ''} Puedes volver a moverlas después.`,
      confirmText: destino ? 'Asignar' : 'Quitar campaña',
    });
    if (!ok) return;
    setGuardando(true);
    try {
      const r = await apiFetch('/botica/campanas/asignar', { method: 'POST', body: cuerpoAsignar() });
      aviso(destino ? `${intFmt(r?.n || 0)} órdenes pasaron a «${destino.nombre}».` : `${intFmt(r?.n || 0)} órdenes quedaron sin campaña.`, 'success');
      setAsignar(null); setPrevia(null); cargar();
    } catch (e) { aviso(e.message || 'No se pudo asignar.', 'danger'); }
    finally { setGuardando(false); }
  };

  // ── Comparar en un rango ──
  const comparar = async () => {
    if (!rango.desde && !rango.hasta) { aviso('Elige al menos una fecha del rango.', 'warning'); return; }
    setComparando(true);
    try {
      const qs = new URLSearchParams(); if (rango.desde) qs.set('desde', rango.desde); if (rango.hasta) qs.set('hasta', rango.hasta);
      setComparativa(await apiFetch(`/botica/campanas/resumen?${qs}`));
    } catch (e) { aviso(e.message || 'No se pudo comparar.', 'danger'); }
    finally { setComparando(false); }
  };

  return (
    <section className="panel span-12">
      {dialogEl}
      <div className="cmp-cab">
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <h2>Campañas</h2>
          <p className="muted">Cada marca que llega es una campaña: las órdenes nuevas caen en la abierta y aquí ves cuánto rindió cada una.</p>
        </div>
        {puede && (
          <div className="cmp-acciones">
            <Button size="sm" onClick={() => abrirAsignar()} disabled={!items.length}>Asignar órdenes…</Button>
            <Button size="sm" variant="primary" onClick={() => setForm(FORM_VACIO())}>Nueva campaña</Button>
          </div>
        )}
      </div>

      {sinTabla && (
        <div style={{ border: '1.5px solid var(--danger-border)', background: 'var(--danger-bg)', borderRadius: 'var(--radius-sm)', padding: '10px 14px', marginBottom: 12, fontSize: 12.5 }}>
          La app aún no está instalada en esta instancia (falta la migración de campañas).
        </div>
      )}

      {loading ? (
        <p className="muted" style={{ padding: 18 }}>Cargando campañas…</p>
      ) : items.length === 0 ? (
        <div className="cmp-vacio">
          <strong>Todavía no hay campañas</strong>
          <p className="muted">Una campaña agrupa las órdenes de una marca que llega en una fecha (por ejemplo «Armaf octubre»). Así la de Armaf y la de Hawas no se mezclan en la misma hoja aunque se vendan la misma semana.</p>
          <ol>
            <li>Crea la campaña con la marca y la fecha en que empieza (y, si la sabes, en la que cierra).</li>
            <li>Desde ese día, cada orden nueva de la tienda web o de WhatsApp cae sola en ella.</li>
            <li>Si tienes dos abiertas a la vez, marca cuál es la «actual»: esa recibe las órdenes.</li>
            <li>En Órdenes, filtra o agrupa por campaña; aquí ves lo vendido, lo pendiente y la utilidad.</li>
          </ol>
          {puede && <Button variant="primary" onClick={() => setForm(FORM_VACIO())}>Crear la primera campaña</Button>}
        </div>
      ) : (
        <div className="cmp-lista">
          {items.map((c) => {
            const m = c.metricas || {};
            const est = estadoCampana(c);
            return (
              <article key={c.id} className={`cmp-card ${claseColor(c.color)}${c.actual ? ' actual' : ''}`}>
                <div className="cmp-card-top">
                  <div className="cmp-card-titulo">
                    <b><CampanaPill campana={c} grande /> <Badge type={est.tone}>{est.label}</Badge>{vigenteId === c.id && <span className="muted" style={{ fontWeight: 600 }}>· recibe las órdenes de hoy</span>}</b>
                    <span>{[c.marca, etiquetaRango(c)].filter(Boolean).join(' · ')}</span>
                  </div>
                  {puede && (
                    <div className="cmp-card-acc">
                      {c.estado === 'abierta' && !c.actual && abiertas.length > 1 && <Button size="sm" onClick={() => accion(c, 'actual', `«${c.nombre}» es ahora la campaña actual.`)}>Marcar actual</Button>}
                      <Button size="sm" onClick={() => abrirAsignar(c)}>Asignar órdenes</Button>
                      <Button size="sm" onClick={() => setForm({ id: c.id, nombre: c.nombre, marca: c.marca || '', fecha_inicio: c.fecha_inicio, fecha_fin: c.fecha_fin || '', color: c.color || 'primary', notas: c.notas || '' })}>Editar</Button>
                      {c.estado === 'abierta'
                        ? <Button size="sm" onClick={() => cerrar(c)}>Cerrar</Button>
                        : <Button size="sm" onClick={() => accion(c, 'reabrir', `Campaña «${c.nombre}» reabierta.`)}>Reabrir</Button>}
                      {!m.ordenes && <Button size="sm" variant="danger" onClick={() => eliminar(c)}>Eliminar</Button>}
                    </div>
                  )}
                </div>
                {m.ordenes ? (
                  <div className="cmp-cifras">
                    <Cifra label="Órdenes" valor={intFmt(m.ordenes)} nota={m.rechazadas ? `${intFmt(m.rechazadas)} rechazadas` : null} />
                    <Cifra label="Vendido" valor={money(m.total_vendido)} nota={`${intFmt(m.vendidas)} ${m.vendidas === 1 ? 'orden' : 'órdenes'} · ${intFmt(m.unidades)} und.`} />
                    <Cifra label="Pendiente" valor={money(m.pendiente)} nota={`${intFmt(m.pendientes)} por confirmar`} />
                    <Cifra label="Ticket promedio" valor={m.ticket_promedio != null ? money(m.ticket_promedio) : '—'} />
                    <Cifra label="Utilidad" valor={m.utilidad != null ? money(m.utilidad) : '—'} nota={m.items_sin_costo ? `${intFmt(m.items_sin_costo)} líneas sin costo` : 'precio − costo de ficha'} />
                  </div>
                ) : (
                  <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>Sin órdenes todavía. {c.estado === 'abierta' ? 'Las nuevas de estas fechas caerán aquí; también puedes asignarle órdenes pasadas.' : 'Reábrela para que reciba órdenes.'}</p>
                )}
                {c.notas && <p className="cmp-notas">{c.notas}</p>}
              </article>
            );
          })}
          {sinCampana > 0 && (
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
              Hay {intFmt(sinCampana)} {sinCampana === 1 ? 'orden' : 'órdenes'} sin campaña. {puede ? 'Usa «Asignar órdenes…» para repartirlas por fechas.' : ''}
            </p>
          )}

          {/* Comparar campañas en un mismo rango de fechas */}
          <div className="cmp-rango">
            <Field label="Comparar desde"><input type="date" value={rango.desde} onChange={(e) => setRango({ ...rango, desde: e.target.value })} /></Field>
            <Field label="Hasta"><input type="date" value={rango.hasta} onChange={(e) => setRango({ ...rango, hasta: e.target.value })} /></Field>
            <Button size="sm" onClick={comparar} disabled={comparando}>{comparando ? '…' : 'Comparar'}</Button>
            {comparativa && <Button size="sm" onClick={() => setComparativa(null)}>Quitar</Button>}
          </div>
          {comparativa && (
            <div style={{ overflowX: 'auto' }}>
              <table className="std-table cmp-tabla" style={{ minWidth: 640 }}>
                <thead><tr><th>Campaña</th><th>Órdenes</th><th>Und.</th><th>Vendido</th><th>Pendiente</th><th>Rechazadas</th><th>Ticket prom.</th><th>Utilidad</th></tr></thead>
                <tbody>
                  {[...asArray(comparativa.items).map((f) => ({ ...f, nombre: <CampanaPill campana={f.campana} /> })), { ...comparativa.sin_campana, nombre: <span className="muted">Sin campaña</span> }].map((f, i) => (
                    <tr key={i}>
                      <td>{f.nombre}</td><td>{intFmt(f.ordenes)}</td><td>{intFmt(f.unidades)}</td><td>{money(f.total_vendido)}</td>
                      <td>{money(f.pendiente)}</td><td>{intFmt(f.rechazadas)}</td><td>{f.ticket_promedio != null ? money(f.ticket_promedio) : '—'}</td><td>{f.utilidad != null ? money(f.utilidad) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted" style={{ margin: '6px 0 0', fontSize: 11.5 }}>Solo órdenes creadas entre {comparativa.rango?.desde || 'el inicio'} y {comparativa.rango?.hasta || 'hoy'}; las archivadas no cuentan.</p>
            </div>
          )}
        </div>
      )}

      {/* ── Alta / edición ── */}
      <Modal open={!!form} width="md" title={form?.id ? `Editar «${form.nombre}»` : 'Nueva campaña'} onClose={guardando ? undefined : () => setForm(null)}
        footer={<div className="cmp-pie">
          <Button onClick={() => setForm(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : form?.id ? 'Guardar' : 'Crear campaña'}</Button>
        </div>}>
        {form && (
          <div className="cmp-form">
            <div className="cmp-form-2">
              <Field label="Nombre *" hint="Como la vas a reconocer: marca y mes, o el lanzamiento.">
                <input value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Armaf octubre" maxLength={120} autoFocus />
              </Field>
              <Field label="Marca o proveedor">
                <input value={form.marca} onChange={(e) => setForm({ ...form, marca: e.target.value })} placeholder="Armaf" maxLength={120} />
              </Field>
            </div>
            <div className="cmp-form-2">
              <Field label="Empieza *"><input type="date" value={form.fecha_inicio} onChange={(e) => setForm({ ...form, fecha_inicio: e.target.value })} /></Field>
              <Field label="Cierra" hint="Déjalo vacío si no sabes cuándo; podrás cerrarla a mano."><input type="date" value={form.fecha_fin} min={form.fecha_inicio} onChange={(e) => setForm({ ...form, fecha_fin: e.target.value })} /></Field>
            </div>
            <Field label="Color de la etiqueta">
              <div className="cmp-paleta" role="radiogroup" aria-label="Color de la etiqueta">
                {CAMPANA_COLORES.map((k) => (
                  <button key={k} type="button" role="radio" aria-checked={form.color === k} aria-label={CAMPANA_COLOR_ETIQUETAS[k]} title={CAMPANA_COLOR_ETIQUETAS[k]}
                    className={`cmp-muestra ${claseColor(k)}${form.color === k ? ' on' : ''}`} onClick={() => setForm({ ...form, color: k })} />
                ))}
              </div>
            </Field>
            <Field label="Notas"><textarea rows={2} value={form.notas} onChange={(e) => setForm({ ...form, notas: e.target.value })} placeholder="Llega el 25; precio mayorista desde 6 unidades…" maxLength={1000} /></Field>
            {!form.id && abiertas.length > 0 && (
              <label className="cmp-check">
                <input type="checkbox" checked={!!form.actual} onChange={(e) => setForm({ ...form, actual: e.target.checked })} />
                Marcarla como la campaña actual (recibe las órdenes nuevas aunque haya otras abiertas)
              </label>
            )}
          </div>
        )}
      </Modal>

      {/* ── Asignación masiva ── */}
      <Modal open={!!asignar} width="md" title="Asignar órdenes a una campaña" onClose={guardando ? undefined : () => setAsignar(null)}
        footer={<div className="cmp-pie">
          <Button onClick={() => setAsignar(null)} disabled={guardando}>Cancelar</Button>
          <Button onClick={verPrevia} disabled={guardando}>Ver cuántas</Button>
          <Button variant="primary" onClick={confirmarAsignar} disabled={guardando || !previa}>{guardando ? 'Asignando…' : 'Asignar'}</Button>
        </div>}>
        {asignar && (
          <div className="cmp-form">
            <Field label="Campaña de destino">
              <select value={asignar.campana_id} onChange={(e) => { setAsignar({ ...asignar, campana_id: e.target.value, por_marca: !!marcaDe(e.target.value) }); setPrevia(null); }} aria-label="Campaña de destino">
                <option value="">Quitar la campaña (dejarlas sin campaña)</option>
                {items.map((c) => <option key={c.id} value={String(c.id)}>{etiquetaOpcion(c)}</option>)}
              </select>
            </Field>
            {!!marcaDe(asignar.campana_id) && (
              <label className="cmp-check">
                <input type="checkbox" checked={!!asignar.por_marca} onChange={(e) => { setAsignar({ ...asignar, por_marca: e.target.checked }); setPrevia(null); }} />
                Solo las órdenes con perfumes de {marcaDe(asignar.campana_id)}
              </label>
            )}
            <div className="cmp-form-2">
              <Field label="Órdenes creadas desde"><input type="date" value={asignar.desde} onChange={(e) => { setAsignar({ ...asignar, desde: e.target.value }); setPrevia(null); }} /></Field>
              <Field label="Hasta"><input type="date" value={asignar.hasta} onChange={(e) => { setAsignar({ ...asignar, hasta: e.target.value }); setPrevia(null); }} /></Field>
            </div>
            <label className="cmp-check">
              <input type="checkbox" checked={!!asignar.solo_sin_campana} onChange={(e) => { setAsignar({ ...asignar, solo_sin_campana: e.target.checked }); setPrevia(null); }} />
              Solo las órdenes que no tienen campaña
            </label>
            {previa ? (
              <div className="cmp-previa">
                <b>{previa.n ? `Se moverán ${intFmt(previa.n)} ${previa.n === 1 ? 'orden' : 'órdenes'} por ${money(previa.total)}.` : 'Ninguna orden cumple ese criterio.'}</b>
                {!!previa.ya_en_otra && <span className="muted">{intFmt(previa.ya_en_otra)} ya están en otra campaña y cambiarán.</span>}
                {!!previa.mixtas && <span className="muted">{intFmt(previa.mixtas)} llevan también otras marcas y entran completas.</span>}
              </div>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>Pulsa «Ver cuántas» para saber a cuántas órdenes afecta antes de confirmar. Nada se mueve hasta que confirmes.</p>
            )}
          </div>
        )}
      </Modal>
    </section>
  );
}

function Cifra({ label, valor, nota }) {
  return (
    <div className="cmp-cifra">
      <span>{label}</span>
      <b>{valor}</b>
      {nota && <small>{nota}</small>}
    </div>
  );
}
