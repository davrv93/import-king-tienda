// Emisión de Guía de Remisión Electrónica (GRE, tipo 09).
//
// Rediseño compacto (2026-08): formulario denso a la izquierda + panel de
// resumen/acciones fijo a la derecha. Los selects largos usan SearchableSelect
// (combobox con buscador que abre hacia abajo). Novedad: ASOCIAR un comprobante
// emitido (factura/boleta), que rellena solo el destinatario y los ítems.
//
// Notas de negocio:
//  · La sección de Transporte es CONDICIONAL a la modalidad: público (01) →
//    transportista; privado (02) → conductor + vehículo del propio remitente.
//  · El envío a SUNAT es ASÍNCRONO: devuelve un ticket y el CDR se consulta
//    después; por eso el banner de estado permite "Consultar estado".

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, Badge, Button, downloadApiFile, SearchableSelect, useDialog, useToast } from '../core/shared.jsx';

const CSS = `
.gr { display: flex; flex-direction: column; gap: 12px; padding: 4px 2px 40px; }
.gr-hd { display: flex; align-items: center; gap: 12px; }
.gr-hd .ic { width: 34px; height: 34px; border-radius: 9px; background: var(--primary-bg, rgba(6,122,111,.1)); display: grid; place-items: center; color: var(--primary, #067a6f); flex: none; }
.gr-hd h2 { margin: 0; font-size: 16px; font-weight: 800; letter-spacing: -.01em; }
.gr-body { display: grid; grid-template-columns: minmax(0,1fr) 300px; gap: 14px; align-items: start; }
@media (max-width: 900px) { .gr-body { grid-template-columns: minmax(0,1fr); } }
.gr-col { display: flex; flex-direction: column; gap: 12px; }
.gr-card { background: var(--panel, #fff); border: 1px solid var(--line, #dde4ec); border-radius: 12px; box-shadow: var(--shadow-sm, 0 1px 3px rgba(15,23,42,.04)); padding: 14px 15px; display: flex; flex-direction: column; gap: 11px; }
.gr-eyebrow { font-size: 10.5px; font-weight: 800; letter-spacing: .06em; color: var(--muted-2, #94a3b8); text-transform: uppercase; }
.gr-grid { display: grid; gap: 10px; }
.gr-fld { display: flex; flex-direction: column; min-width: 0; gap: 3px; }
.gr-fld > label { font-size: 10px; font-weight: 700; letter-spacing: .04em; color: var(--muted, #64748b); text-transform: uppercase; }
.gr-inp { width: 100%; height: 34px; box-sizing: border-box; border: 1px solid var(--line, #dde4ec); border-radius: 8px; padding: 0 10px; font: 13px var(--font, Inter, sans-serif); color: var(--text, #0f172a); background: var(--panel, #fff); }
.gr-inp:focus { outline: none; border-color: var(--primary, #067a6f); box-shadow: 0 0 0 3px rgba(6,122,111,.12); }
.gr-inp[readonly] { background: var(--panel-2, #f4f7fa); color: var(--muted-2, #94a3b8); }
.gr-side { display: flex; flex-direction: column; gap: 12px; position: sticky; top: 10px; }
.gr-row { display: flex; justify-content: space-between; font-size: 12.5px; gap: 10px; }
.gr-row span { color: var(--muted, #64748b); }
.gr-row b { font-variant-numeric: tabular-nums; text-align: right; }
.gr-items-hd { display: grid; grid-template-columns: 1fr 90px 96px 34px; gap: 8px; }
.gr-items-hd span { font-size: 10px; font-weight: 700; letter-spacing: .04em; color: var(--muted, #64748b); text-transform: uppercase; }
.gr-item { display: grid; grid-template-columns: 1fr 90px 96px 34px; gap: 8px; align-items: center; }
.gr-del { height: 34px; border: 1px solid #f0d4d9; background: #fff; color: #b3122e; border-radius: 7px; cursor: pointer; display: grid; place-items: center; }
.gr-del:hover { background: #fdf2f4; }
.gr-tip { background: rgba(6,122,111,.05); border: 1px solid rgba(6,122,111,.15); border-radius: 10px; padding: 11px 13px; display: flex; gap: 9px; font-size: 11.5px; color: var(--text-2, #334155); line-height: 1.5; }
.gr-status { border-top: 1px solid var(--panel-3, #eef2f6); padding-top: 10px; display: flex; align-items: center; gap: 8px; font-size: 12px; }
.gr-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }

/* Overlay de envío (spinner) */
.gr-load { position: fixed; inset: 0; z-index: 60; background: rgba(24,10,14,.5); backdrop-filter: blur(3px); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; }
.gr-spin { width: 62px; height: 62px; border-radius: 50%; border: 5px solid rgba(255,255,255,.28); border-top-color: #fff; animation: gr-sp 1s linear infinite; }
@keyframes gr-sp { to { transform: rotate(360deg); } }
.gr-load-t { color: #fff; font-weight: 800; font-size: 16px; letter-spacing: -.01em; }
.gr-load-s { color: rgba(255,255,255,.82); font-size: 12.5px; margin-top: -8px; }
.gr-load-bar { width: 240px; height: 5px; border-radius: 999px; background: rgba(255,255,255,.22); overflow: hidden; }
.gr-load-bar i { display: block; height: 100%; width: 42%; border-radius: 999px; background: #fff; animation: gr-slide 1.25s ease-in-out infinite; }
@keyframes gr-slide { 0% { margin-left: -42%; } 100% { margin-left: 100%; } }

/* Modal de resultado */
.gr-veil { position: fixed; inset: 0; z-index: 61; background: rgba(24,10,14,.46); backdrop-filter: blur(2px); display: flex; align-items: center; justify-content: center; padding: 20px; }
.gr-modal { width: 560px; max-width: 100%; background: var(--panel, #fff); border-radius: 14px; box-shadow: var(--shadow-lg, 0 28px 80px rgba(140,20,40,.16)); overflow: hidden; animation: gr-pop .28s cubic-bezier(.2,.9,.3,1.1); max-height: calc(100vh - 40px); display: flex; flex-direction: column; }
@keyframes gr-pop { from { opacity: 0; transform: translateY(10px) scale(.98); } to { opacity: 1; transform: none; } }
.gr-m-head { display: flex; gap: 14px; align-items: center; padding: 20px 22px 16px; }
.gr-m-badge { width: 46px; height: 46px; border-radius: 50%; flex: none; display: grid; place-items: center; color: #fff; }
.gr-m-title { font-size: 18px; font-weight: 800; letter-spacing: -.01em; }
.gr-m-sub { font-size: 12.5px; color: var(--muted, #7d6469); margin-top: 2px; }
.gr-m-body { padding: 4px 22px; overflow-y: auto; }
.gr-rep { background: var(--panel-2, #faf5f5); border: 1px solid var(--line, #ecdcde); border-radius: 12px; padding: 15px 16px; margin: 8px 0 12px; }
.gr-rep-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding-bottom: 12px; margin-bottom: 12px; border-bottom: 1px solid var(--line, #ecdcde); }
.gr-rep-k { font-size: 10.5px; font-weight: 800; letter-spacing: .06em; color: var(--muted-2, #a89296); text-transform: uppercase; }
.gr-rep-doc { font-size: 22px; font-weight: 800; letter-spacing: -.02em; font-variant-numeric: tabular-nums; margin-top: 2px; }
.gr-pill { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border-radius: 999px; font-size: 11.5px; font-weight: 700; white-space: nowrap; }
.gr-pill .d { width: 7px; height: 7px; border-radius: 50%; }
.gr-rep-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 9px 22px; }
@media (max-width: 520px) { .gr-rep-grid { grid-template-columns: 1fr; } }
.gr-rr { display: flex; justify-content: space-between; gap: 10px; font-size: 12.5px; }
.gr-rr span { color: var(--muted, #7d6469); }
.gr-rr b { font-weight: 600; text-align: right; }
.gr-cdr { display: flex; align-items: center; gap: 8px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line, #ecdcde); font-size: 12px; color: var(--text-2, #4a3438); }
.gr-cdr .tag { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 6px; background: var(--primary-bg, rgba(179,18,46,.07)); border: 1px solid var(--primary-border, rgba(179,18,46,.22)); color: var(--primary, #b3122e); font-weight: 700; font-size: 11px; }
.gr-reason { border-radius: 12px; padding: 13px 15px; display: flex; gap: 11px; margin: 4px 0 6px; }
.gr-reason .msg { font-size: 13px; color: var(--text-2, #4a3438); line-height: 1.5; }
.gr-m-foot { display: flex; align-items: center; gap: 8px; padding: 14px 22px 20px; flex-wrap: wrap; }
.gr-m-foot .spacer { flex: 1; }
`;

const MOTIVOS_FALLBACK = [
  { code: '01', label: 'Venta' }, { code: '02', label: 'Compra' },
  { code: '04', label: 'Traslado entre establecimientos de la misma empresa' },
  { code: '08', label: 'Importación' }, { code: '09', label: 'Exportación' },
  { code: '13', label: 'Otros' }, { code: '14', label: 'Venta sujeta a confirmación' },
  { code: '18', label: 'Traslado emisor itinerante CP' },
];
const MODALIDADES = [{ code: '01', label: 'Transporte público' }, { code: '02', label: 'Transporte privado' }];
const TIPOS_DOC = [{ code: '6', label: 'RUC' }, { code: '1', label: 'DNI' }, { code: '7', label: 'Pasaporte' }, { code: '4', label: 'Carné ext.' }];
const UNIDADES = [{ code: 'NIU', label: 'NIU · unidad' }, { code: 'KGM', label: 'KGM · kilo' }, { code: 'BX', label: 'BX · caja' }, { code: 'ZZ', label: 'ZZ · servicio' }];
const hoyISO = () => new Date().toLocaleDateString('en-CA');

export function GuiaRemisionView({ toast: toastProp }) {
  const ft = useToast();
  const toast = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState({
    series: 'T001', fechaEmision: hoyISO(), fechaTraslado: hoyISO(),
    destTipoDoc: '6', destNumero: '', destRazon: '',
    motivo: '01', motivoDescripcion: '', modalidad: '02',
    unidadPeso: 'KGM', pesoTotal: '', bultos: '', ordenPedido: '', observaciones: '',
    partidaUbigeo: '', partidaDireccion: '', llegadaUbigeo: '', llegadaDireccion: '',
    transTipoDoc: '6', transNumero: '', transRazon: '', transMtc: '',
    condTipoDoc: '1', condNumero: '', condNombres: '', condApellidos: '', condLicencia: '',
    placa: '',
  });
  const [items, setItems] = useState([{ descripcion: '', cantidad: '1', unidad: 'NIU' }]);
  const [factura, setFactura] = useState(null);          // comprobante asociado
  const [comprobantes, setComprobantes] = useState([]);
  const [guardando, setGuardando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [guia, setGuia] = useState(null);                // {id, numero, estado, ticket, cdr_disponible, mensaje}
  const [modo, setModo] = useState('nueva');             // 'nueva' | 'lista'
  const [guias, setGuias] = useState(null);
  const [resultado, setResultado] = useState(null);      // resultado del envío para el modal
  const [qLista, setQLista] = useState('');              // buscador del listado
  const [filtroEstado, setFiltroEstado] = useState('todas'); // filtro por estado

  const cargarGuias = useCallback(async () => {
    try { const r = await apiFetch('/guias'); setGuias(r.guias || []); }
    catch (e) { toast(e.message || 'No se pudo cargar', 'error'); setGuias([]); }
  }, [toast]);
  useEffect(() => { if (modo === 'lista' && guias === null) cargarGuias(); }, [modo, guias, cargarGuias]);

  const consultarDeLista = async (g) => {
    try { const r = await apiFetch(`/guias/${g.id}/estado`); toast(r.mensaje || 'Estado actualizado', r.estado === 'aceptado' ? 'success' : 'info'); cargarGuias(); }
    catch (e) { toast(e.message || 'No se pudo consultar', 'error'); }
  };

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const esPublico = form.modalidad === '01';
  const esPrivado = form.modalidad === '02';

  // ── Config del formulario ──────────────────────────────────────────────────
  useEffect(() => {
    apiFetch('/guias/config').then((c) => {
      setCfg(c);
      // Prellenar el punto de partida con la dirección fiscal de la empresa.
      if (c?.empresa) setForm((f) => ({
        ...f,
        partidaUbigeo: f.partidaUbigeo || c.empresa.ubigeo || '',
        partidaDireccion: f.partidaDireccion || c.empresa.direccion || '',
        series: (c.series?.[0]?.series) || f.series,
      }));
    }).catch(() => setCfg({ motivos: MOTIVOS_FALLBACK, series: [{ series: 'T001' }], empresa: {} }));
  }, []);

  // ── Buscar comprobantes para asociar (debounce ligero) ─────────────────────
  const [qFactura, setQFactura] = useState('');
  useEffect(() => {
    const t = setTimeout(() => {
      apiFetch(`/guias/comprobantes?q=${encodeURIComponent(qFactura)}`)
        .then((r) => setComprobantes(r.comprobantes || []))
        .catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [qFactura]);

  const asociarFactura = async (comp) => {
    if (!comp) { setFactura(null); return; }
    setFactura(comp);
    // Prellenar destinatario.
    setForm((f) => ({
      ...f,
      destTipoDoc: String(comp.documento || '').length === 11 ? '6' : '1',
      destNumero: comp.documento || f.destNumero,
      destRazon: comp.cliente || f.destRazon,
      motivo: f.motivo === '01' ? '01' : f.motivo,
    }));
    // Traer los ítems del comprobante.
    try {
      const r = await apiFetch(`/guias/comprobantes/${comp.id}/items`);
      if (Array.isArray(r.items) && r.items.length) {
        setItems(r.items.map((it) => ({ descripcion: it.descripcion, cantidad: String(it.cantidad || 1), unidad: it.unidad || 'NIU' })));
      }
    } catch { /* si falla, el usuario carga los ítems a mano */ }
    toast(`Asociado a ${comp.numero}`, 'success');
  };

  const motivos = cfg?.motivos || MOTIVOS_FALLBACK;
  const series = cfg?.series?.length ? cfg.series : [{ series: 'T001' }];

  const errores = useMemo(() => {
    const e = [];
    if (!form.destNumero.trim()) e.push('el documento del destinatario');
    if (!form.destRazon.trim()) e.push('la razón social del destinatario');
    if (!(Number(form.pesoTotal) > 0)) e.push('el peso total');
    if (form.partidaUbigeo.replace(/\D/g, '').length !== 6) e.push('el ubigeo de partida (6 dígitos)');
    if (!form.partidaDireccion.trim()) e.push('la dirección de partida');
    if (form.llegadaUbigeo.replace(/\D/g, '').length !== 6) e.push('el ubigeo de llegada (6 dígitos)');
    if (!form.llegadaDireccion.trim()) e.push('la dirección de llegada');
    if (esPublico && (form.transNumero.replace(/\D/g, '').length !== 11 || !form.transRazon.trim())) e.push('los datos del transportista');
    if (esPrivado && (!form.condNumero.trim() || !form.condLicencia.trim() || !form.placa.trim())) e.push('los datos del conductor y la placa');
    if (!items.some((it) => it.descripcion.trim() && Number(it.cantidad) > 0)) e.push('al menos un ítem');
    return e;
  }, [form, items, esPublico, esPrivado]);

  const payload = () => ({
    series: form.series,
    fecha_traslado: form.fechaTraslado,
    factura_asociada: factura ? { doc_tipo: factura.doc_tipo, numero: factura.numero } : null,
    destinatario: { tipo_doc: form.destTipoDoc, numero: form.destNumero.trim(), razon_social: form.destRazon.trim() },
    motivo: form.motivo, motivo_descripcion: form.motivo === '13' ? form.motivoDescripcion.trim() : '',
    modalidad: form.modalidad,
    peso: { unidad: form.unidadPeso, total: Number(form.pesoTotal) || 0, bultos: Number(form.bultos) || 0 },
    orden_pedido: form.ordenPedido.trim(), observaciones: form.observaciones.trim(),
    partida: { ubigeo: form.partidaUbigeo.replace(/\D/g, ''), direccion: form.partidaDireccion.trim() },
    llegada: { ubigeo: form.llegadaUbigeo.replace(/\D/g, ''), direccion: form.llegadaDireccion.trim() },
    transportista: esPublico ? { tipo_doc: form.transTipoDoc, numero: form.transNumero.replace(/\D/g, ''), razon_social: form.transRazon.trim(), registro_mtc: form.transMtc.trim() } : null,
    conductor: esPrivado ? { tipo_doc: form.condTipoDoc, numero: form.condNumero.trim(), nombres: form.condNombres.trim(), apellidos: form.condApellidos.trim(), licencia: form.condLicencia.trim() } : null,
    vehiculo: esPrivado ? { placa: form.placa.trim().toUpperCase() } : null,
    items: items.filter((it) => it.descripcion.trim()).map((it) => ({ descripcion: it.descripcion.trim(), cantidad: Number(it.cantidad), unidad: it.unidad })),
  });

  const guardarBorrador = useCallback(async () => {
    if (errores.length) { toast(`Faltan: ${errores.join(', ')}.`, 'warning'); return null; }
    setGuardando(true);
    try {
      const r = await apiFetch('/guias', { method: 'POST', body: JSON.stringify(payload()) });
      setGuia({ id: r.id, numero: r.numero, estado: 'borrador' });
      toast(`Guardada como ${r.numero}`, 'success');
      return r;
    } catch (e) { toast(e.message || 'No se pudo guardar', 'error'); return null; }
    finally { setGuardando(false); }
  }, [errores, form, items, factura]);

  // Foto de los datos del formulario para mostrarlos en el reporte del modal.
  const snapshotReporte = () => ({
    destinatario: form.destRazon.trim() || '—',
    destDoc: form.destNumero.trim(),
    traslado: `${esPrivado ? 'Privado' : 'Público'} · ${form.pesoTotal || 0} ${form.unidadPeso} · ${form.bultos || 0} bultos`,
    partida: `${form.partidaUbigeo || '—'}${form.partidaDireccion.trim() ? ' · ' + form.partidaDireccion.trim() : ''}`,
    llegada: `${form.llegadaUbigeo || '—'}${form.llegadaDireccion.trim() ? ' · ' + form.llegadaDireccion.trim() : ''}`,
    asociado: factura?.numero || null,
    transporteTipo: esPrivado ? 'Conductor' : 'Transportista',
    transporteNombre: (esPrivado ? `${form.condNombres} ${form.condApellidos}`.trim() || form.condNumero : form.transRazon.trim()) || '—',
    transporteExtra: esPrivado ? (form.condLicencia ? `Lic. ${form.condLicencia}` : '') : (form.transMtc ? `MTC ${form.transMtc}` : ''),
    placa: esPrivado ? form.placa.trim().toUpperCase() : '',
  });

  const emitir = useCallback(async () => {
    if (errores.length) { toast(`Faltan: ${errores.join(', ')}.`, 'warning'); return; }
    const ok = await dialog.confirm({
      title: 'Emitir guía de remisión',
      text: 'Se enviará a SUNAT y no podrá deshacerse. ¿Continuar?',
      confirmText: 'Emitir y enviar', danger: true,
    });
    if (!ok) return;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const snap = snapshotReporte();
    const t0 = Date.now();
    setResultado(null);
    setEnviando(true);
    let final = null;
    try {
      let g = guia;
      if (!g?.id) { const r = await guardarBorrador(); if (!r) { setEnviando(false); return; } g = { id: r.id, numero: r.numero }; }
      const res = await apiFetch(`/guias/${g.id}/enviar`, { method: 'POST' });
      final = { ...res, id: g.id, numero: g.numero || guia?.numero };
      // SUNAT es asíncrono: si quedó en proceso, consultamos hasta 3 veces.
      let intentos = 0;
      while (final.ok && final.estado === 'en_proceso' && intentos < 3) {
        await sleep(1500);
        const est = await apiFetch(`/guias/${g.id}/estado`);
        final = { ...final, ...est };
        intentos++;
      }
      setGuia((prev) => ({ ...(prev || {}), id: g.id, numero: g.numero || prev?.numero, estado: final.estado, ticket: final.ticket ?? prev?.ticket, cdr_disponible: final.cdr_disponible, mensaje: final.mensaje }));
    } catch (e) {
      final = { ok: false, estado: 'error', mensaje: e.message || 'No se pudo enviar a SUNAT.' };
    }
    // Spinner mínimo ~4 s cuando el envío llegó a SUNAT (para que se sienta el proceso).
    const llegoSunat = !!(final && (final.ticket || ['aceptado', 'rechazado', 'en_proceso'].includes(final.estado)));
    const dt = Date.now() - t0;
    const minMs = llegoSunat ? 4000 : 1200;
    if (dt < minMs) await sleep(minMs - dt);
    setEnviando(false);
    setResultado({ ...final, snapshot: snap });
  }, [errores, guia, guardarBorrador, form, items, factura, esPrivado]);

  // Reiniciar el formulario para registrar otra guía (conserva serie y partida fiscal).
  const nuevaGuia = () => {
    setResultado(null);
    setGuia(null);
    setFactura(null);
    setItems([{ descripcion: '', cantidad: '1', unidad: 'NIU' }]);
    setForm((f) => ({
      ...f,
      fechaEmision: hoyISO(), fechaTraslado: hoyISO(),
      destTipoDoc: '6', destNumero: '', destRazon: '',
      motivoDescripcion: '', pesoTotal: '', bultos: '', ordenPedido: '', observaciones: '',
      llegadaUbigeo: '', llegadaDireccion: '',
      transTipoDoc: '6', transNumero: '', transRazon: '', transMtc: '',
      condTipoDoc: '1', condNumero: '', condNombres: '', condApellidos: '', condLicencia: '', placa: '',
    }));
    setModo('nueva');
  };

  const irAlListado = () => { setResultado(null); setModo('lista'); setGuias(null); };

  // URL pública de consulta de esta instancia (para tenerla a la mano).
  const consultaUrl = (() => {
    let base = window.location.pathname.replace(/index\.html$/, '');
    if (!base.endsWith('/')) base += '/';
    return window.location.origin + base + 'cpe/consultar';
  })();
  const copiarConsulta = async () => {
    try { await navigator.clipboard.writeText(consultaUrl); toast('Enlace de consulta copiado', 'success'); }
    catch { toast('No se pudo copiar el enlace', 'error'); }
  };

  // Imprimir / exportar a PDF el reporte de la guía (ventana de impresión del navegador).
  const imprimirReporte = () => {
    const r = resultado; if (!r) return;
    const s = r.snapshot || {};
    const num = r.numero || guia?.numero || '';
    const aceptada = r.estado === 'aceptado';
    const estadoTxt = aceptada ? 'ACEPTADA POR SUNAT' : (r.estado === 'en_proceso' ? 'EN PROCESO EN SUNAT' : 'RECHAZADA / NO EMITIDA');
    const esc = (x) => String(x == null ? '' : x).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const row = (k, v) => v ? `<tr><td class="k">${esc(k)}</td><td class="v">${esc(v)}</td></tr>` : '';
    const win = window.open('', '_blank', 'width=780,height=920');
    if (!win) { toast('Habilita las ventanas emergentes para imprimir.', 'warning'); return; }
    win.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Guía ${esc(num)}</title>
      <style>
        *{box-sizing:border-box} body{font:13px/1.5 -apple-system,Segoe UI,Roboto,Inter,sans-serif;color:#241a1c;margin:0;padding:34px 40px}
        h1{font-size:19px;margin:0 0 2px} .sub{color:#7d6469;font-size:12px;margin:0 0 18px}
        .doc{font-size:26px;font-weight:800;letter-spacing:-.02em;margin:0}
        .head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #b3122e;padding-bottom:14px;margin-bottom:16px}
        .estado{display:inline-block;padding:6px 12px;border-radius:6px;font-weight:700;font-size:12px;border:1px solid;${aceptada ? 'color:#047857;border-color:#a7d8c6;background:#eafaf3' : 'color:#b3122e;border-color:#e6b8bf;background:#fdeef0'}}
        table{width:100%;border-collapse:collapse} td{padding:7px 4px;border-bottom:1px solid #f0e6e7;vertical-align:top}
        td.k{color:#7d6469;width:34%;font-size:12px} td.v{font-weight:600}
        .foot{margin-top:22px;color:#a89296;font-size:11px}
      </style></head><body>
      <div class="head">
        <div><h1>Guía de Remisión Electrónica</h1><p class="sub">Comprobante tipo 09</p><p class="doc">${esc(num)}</p></div>
        <div class="estado">${estadoTxt}</div>
      </div>
      <table>
        ${row('Destinatario', s.destinatario)}
        ${row('Documento destinatario', s.destDoc)}
        ${row('Comprobante asociado', s.asociado)}
        ${row('Traslado', s.traslado)}
        ${row('Punto de partida', s.partida)}
        ${row('Punto de llegada', s.llegada)}
        ${row(s.transporteTipo, s.transporteNombre)}
        ${row('Referencia', s.transporteExtra)}
        ${row('Placa del vehículo', s.placa)}
        ${row('Ticket SUNAT', r.ticket)}
        ${row('CDR', r.cdr_disponible ? 'Disponible (firmado por SUNAT)' : '—')}
        ${row('Mensaje SUNAT', r.mensaje)}
      </table>
      <p class="foot">Generado el ${esc(new Date().toLocaleString('es-PE'))}</p>
      </body></html>`);
    win.document.close(); win.focus();
    setTimeout(() => { try { win.print(); } catch { /* el usuario imprime manual */ } }, 350);
  };

  // Descargar el PDF oficial generado en el servidor (FPDF).
  const descargarPdf = async () => {
    const id = resultado?.id || guia?.id;
    if (!id) { toast('Guarda o emite la guía primero.', 'warning'); return; }
    const num = resultado?.numero || guia?.numero || id;
    try { await downloadApiFile(`/guias/${id}/pdf`, `Guia_${num}.pdf`); }
    catch (e) { toast(e.message || 'No se pudo generar el PDF', 'error'); }
  };

  // Descargar el XML firmado enviado a SUNAT.
  const descargarXml = async () => {
    const id = resultado?.id || guia?.id; if (!id) return;
    const num = resultado?.numero || guia?.numero || id;
    try { await downloadApiFile(`/guias/${id}/xml`, `${num}.xml`); }
    catch (e) { toast(e.message || 'El XML aún no está disponible.', 'error'); }
  };

  // Descargar el CDR (constancia de recepción de SUNAT, ZIP).
  const descargarCdr = async () => {
    const id = resultado?.id || guia?.id; if (!id) return;
    const num = resultado?.numero || guia?.numero || id;
    try { await downloadApiFile(`/guias/${id}/cdr`, `CDR_${num}.zip`); }
    catch (e) { toast(e.message || 'El CDR aún no está disponible.', 'error'); }
  };

  // Normaliza el estado de la BD a la clave del modal.
  const estadoDesde = (s) => ({ pendiente_envio: 'borrador', borrador: 'borrador', en_proceso: 'en_proceso', aceptado: 'aceptado', rechazado: 'rechazado' }[s] || s || 'borrador');

  // Abrir el detalle de una guía del listado en el mismo modal (reporte + ticket + imprimir/PDF).
  const verGuia = (g) => {
    const priv = String(g.modalidad_traslado) === '02';
    const snap = {
      destinatario: g.receiver_name || '—',
      destDoc: g.receiver_document || '',
      traslado: `${priv ? 'Privado' : 'Público'} · ${g.peso_total || 0} ${g.unidad_peso || 'KGM'} · ${g.num_bultos || 0} bultos`,
      partida: `${g.partida_ubigeo || '—'}${g.partida_direccion ? ' · ' + g.partida_direccion : ''}`,
      llegada: `${g.llegada_ubigeo || '—'}${g.llegada_direccion ? ' · ' + g.llegada_direccion : ''}`,
      asociado: null,
      transporteTipo: priv ? 'Conductor' : 'Transportista',
      transporteNombre: (priv ? `${g.conductor_nombres || ''} ${g.conductor_apellidos || ''}`.trim() || g.conductor_num_doc : g.transportista_razon_social) || '—',
      transporteExtra: priv ? (g.conductor_licencia ? `Lic. ${g.conductor_licencia}` : '') : (g.transportista_mtc ? `MTC ${g.transportista_mtc}` : ''),
      placa: priv ? (g.vehiculo_placa || '') : '',
    };
    setResultado({
      ok: g.sunat_status === 'aceptado',
      estado: estadoDesde(g.sunat_status),
      id: g.id,
      numero: g.code || `${g.series}-${String(g.correlative).padStart(6, '0')}`,
      ticket: g.gre_ticket || null,
      cdr_disponible: !!(g.cdr || g.cdr_zip_path),
      mensaje: g.sunat_status === 'rechazado' ? 'Esta guía fue rechazada por SUNAT. Registra una nueva con los datos corregidos.'
        : g.sunat_status === 'aceptado' ? 'Guía aceptada por SUNAT.'
          : g.sunat_status === 'en_proceso' ? 'SUNAT está procesando la guía.' : '',
      snapshot: snap,
      desdeLista: true,
    });
  };

  // Listado filtrado por buscador y estado.
  const guiasFiltradas = useMemo(() => {
    if (!Array.isArray(guias)) return [];
    const q = qLista.trim().toLowerCase();
    return guias.filter((g) => {
      const num = (g.code || `${g.series}-${g.correlative}`).toLowerCase();
      const okQ = !q || num.includes(q) || (g.receiver_name || '').toLowerCase().includes(q) || (g.receiver_document || '').toLowerCase().includes(q);
      const e = estadoDesde(g.sunat_status);
      const okE = filtroEstado === 'todas' || e === filtroEstado;
      return okQ && okE;
    });
  }, [guias, qLista, filtroEstado]);

  const consultarEstado = async () => {
    if (!guia?.id) return;
    try {
      const res = await apiFetch(`/guias/${guia.id}/estado`);
      setGuia((prev) => ({ ...prev, estado: res.estado, cdr_disponible: res.cdr_disponible, mensaje: res.mensaje }));
      toast(res.mensaje || 'Estado actualizado', res.estado === 'aceptado' ? 'success' : 'info');
    } catch (e) { toast(e.message || 'No se pudo consultar', 'error'); }
  };

  const estadoInfo = {
    borrador:       { dot: '#c2780a', label: 'Borrador' },
    en_proceso:     { dot: '#1d4ed8', label: 'En proceso en SUNAT' },
    aceptado:       { dot: '#047857', label: 'Aceptada por SUNAT' },
    rechazado:      { dot: '#b3122e', label: 'Rechazada' },
    sin_credenciales: { dot: '#c2780a', label: 'Faltan credenciales GRE' },
    incompleta:     { dot: '#c2780a', label: 'Datos incompletos' },
    error:          { dot: '#b3122e', label: 'Error de envío' },
  }[guia?.estado || 'borrador'] || { dot: '#94a3b8', label: guia?.estado || '—' };

  return (
    <section className="panel span-12">
      <style>{CSS}</style>
      {dialogEl}

      {enviando && (
        <div className="gr-load">
          <div className="gr-spin" />
          <div className="gr-load-t">Enviando a SUNAT…</div>
          <div className="gr-load-s">Firmando el XML y esperando el CDR (unos segundos)</div>
          <div className="gr-load-bar"><i /></div>
        </div>
      )}

      {resultado && (() => {
        const r = resultado; const s = r.snapshot || {};
        const aceptada = r.estado === 'aceptado';
        const proceso = r.estado === 'en_proceso';
        const tono = aceptada ? { c: '#047857', bg: 'rgba(4,120,87,.09)', bd: 'rgba(4,120,87,.22)' }
          : proceso ? { c: '#1d4ed8', bg: 'rgba(29,78,216,.09)', bd: 'rgba(29,78,216,.22)' }
          : { c: '#dc2626', bg: 'rgba(220,38,38,.09)', bd: 'rgba(220,38,38,.22)' };
        const titulo = aceptada ? 'Envío exitoso' : proceso ? 'Guía en proceso' : 'No se pudo emitir';
        const sub = aceptada ? 'SUNAT aceptó la guía de remisión electrónica'
          : proceso ? 'SUNAT está procesando la guía; consulta en unos segundos.' : 'SUNAT rechazó la guía de remisión';
        const num = r.numero || guia?.numero || '—';
        const reconsultar = async () => {
          const id = r.id || guia?.id; if (!id) return;
          try {
            const est = await apiFetch(`/guias/${id}/estado`);
            setResultado((p) => ({ ...p, ...est }));
            setGuia((prev) => ({ ...(prev || {}), estado: est.estado, cdr_disponible: est.cdr_disponible, mensaje: est.mensaje }));
          } catch (e) { toast(e.message || 'No se pudo consultar', 'error'); }
        };
        return (
          <div className="gr-veil" onClick={(e) => { if (e.target === e.currentTarget) setResultado(null); }}>
            <div className="gr-modal" role="dialog" aria-modal="true">
              <div className="gr-m-head" style={{ background: `linear-gradient(180deg, ${tono.bg}, transparent)` }}>
                <div className="gr-m-badge" style={{ background: tono.c, boxShadow: `0 6px 16px ${tono.bg}` }}>
                  {aceptada
                    ? <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                    : proceso
                      ? <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                      : <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round"><path d="M12 8v5" /><path d="M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h16.9a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>}
                </div>
                <div>
                  <div className="gr-m-title">{titulo}</div>
                  <div className="gr-m-sub">{sub}</div>
                </div>
              </div>

              <div className="gr-m-body">
                {!aceptada && !proceso ? (
                  <>
                    <div className="gr-rr" style={{ padding: '2px 2px 10px' }}>
                      <span>Documento <b style={{ color: 'var(--text)' }}>{num}</b></span>
                      <span className="gr-pill" style={{ background: tono.bg, color: tono.c, border: `1px solid ${tono.bd}` }}><span className="d" style={{ background: tono.c }} /> Rechazada</span>
                    </div>
                    <div className="gr-reason" style={{ background: tono.bg, border: `1px solid ${tono.bd}` }}>
                      <span style={{ flex: 'none', marginTop: 1, color: tono.c }}>
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="12" cy="12" r="10" /><path d="M15 9l-6 6M9 9l6 6" /></svg>
                      </span>
                      <div className="msg">{r.mensaje || 'SUNAT no aceptó la guía.'}</div>
                    </div>
                    <div className="gr-tip" style={{ marginTop: 10 }}>
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" style={{ flex: 'none', marginTop: 1 }}><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></svg>
                      <span>Una guía rechazada no se edita: registra una nueva con los datos corregidos.</span>
                    </div>
                  </>
                ) : (
                  <div className="gr-rep">
                    <div className="gr-rep-top">
                      <div>
                        <div className="gr-rep-k">Guía de remisión</div>
                        <div className="gr-rep-doc">{num}</div>
                      </div>
                      <span className="gr-pill" style={{ background: tono.bg, color: tono.c, border: `1px solid ${tono.bd}` }}><span className="d" style={{ background: tono.c }} /> {aceptada ? 'Aceptada por SUNAT' : 'En proceso'}</span>
                    </div>
                    <div className="gr-rep-grid">
                      {s.asociado && <div className="gr-rr"><span>Asociado a</span><b>{s.asociado}</b></div>}
                      <div className="gr-rr"><span>Traslado</span><b>{s.traslado}</b></div>
                      <div className="gr-rr"><span>Destinatario</span><b style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.destinatario}</b></div>
                      <div className="gr-rr"><span>{s.transporteTipo}</span><b>{s.transporteNombre}</b></div>
                      <div className="gr-rr"><span>Partida</span><b>{s.partida}</b></div>
                      {s.transporteExtra && <div className="gr-rr"><span>Referencia</span><b>{s.transporteExtra}</b></div>}
                      <div className="gr-rr"><span>Llegada</span><b>{s.llegada}</b></div>
                      {s.placa && <div className="gr-rr"><span>Vehículo</span><b>{s.placa}</b></div>}
                    </div>
                    {r.ticket && (
                      <div className="gr-rr" style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--line,#ecdcde)' }}>
                        <span>Ticket SUNAT</span>
                        <b style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11.5 }} title={r.ticket}>{r.ticket}</b>
                      </div>
                    )}
                    {aceptada && (
                      <div className="gr-cdr">
                        <span className="tag">
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></svg>
                          {r.cdr_disponible ? 'CDR disponible' : 'CDR en camino'}
                        </span>
                        <span style={{ color: 'var(--muted)' }}>Constancia de recepción firmada por SUNAT.</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="gr-m-foot">
                {aceptada && <Button onClick={imprimirReporte}>Imprimir</Button>}
                {(aceptada || (!proceso && r.ticket)) && <Button onClick={descargarPdf}>PDF oficial</Button>}
                {r.ticket && <Button onClick={descargarXml}>XML</Button>}
                {r.cdr_disponible && <Button onClick={descargarCdr}>CDR</Button>}
                {proceso && <Button onClick={reconsultar}>Consultar estado</Button>}
                <span className="spacer" />
                <Button onClick={irAlListado}>Ir al listado</Button>
                <Button variant="primary" onClick={nuevaGuia}>Registrar una más</Button>
              </div>
            </div>
          </div>
        );
      })()}

      <div className="gr">
        <div className="gr-hd">
          <div className="ic">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="1" y="3" width="15" height="13"/><path d="M16 8h4l3 3v5h-7V8z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>
          </div>
          <div style={{ flex: 1 }}>
            <h2>Guía de remisión electrónica</h2>
            <span style={{ fontSize: 12, color: 'var(--muted-2,#94a3b8)' }}>Remitente · tipo 09</span>
          </div>
          <div style={{ display: 'flex', background: 'var(--panel-2,#f4f7fa)', border: '1px solid var(--line,#dde4ec)', borderRadius: 9, padding: 3, gap: 2 }}>
            <button type="button" onClick={() => setModo('nueva')} style={{ minHeight: 32, padding: '0 14px', border: 0, borderRadius: 7, cursor: 'pointer', fontWeight: modo === 'nueva' ? 750 : 600, fontSize: 12.5, background: modo === 'nueva' ? 'var(--panel,#fff)' : 'transparent', boxShadow: modo === 'nueva' ? '0 1px 4px rgba(15,23,42,.08)' : 'none', color: modo === 'nueva' ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)' }}>Nueva guía</button>
            <button type="button" onClick={() => setModo('lista')} style={{ minHeight: 32, padding: '0 14px', border: 0, borderRadius: 7, cursor: 'pointer', fontWeight: modo === 'lista' ? 750 : 600, fontSize: 12.5, background: modo === 'lista' ? 'var(--panel,#fff)' : 'transparent', boxShadow: modo === 'lista' ? '0 1px 4px rgba(15,23,42,.08)' : 'none', color: modo === 'lista' ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)' }}>Emitidas</button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: 'var(--primary-bg,rgba(179,18,46,.06))', border: '1px solid var(--primary-border,rgba(179,18,46,.22))', borderRadius: 10, padding: '9px 12px', fontSize: 12.5 }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--primary,#b3122e)" strokeWidth="2" strokeLinecap="round" style={{ flex: 'none' }}><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3M21 14v7h-7" /></svg>
          <span style={{ fontWeight: 700, color: 'var(--primary,#b3122e)', flex: 'none' }}>Consulta pública SUNAT:</span>
          <a href={consultaUrl} target="_blank" rel="noopener noreferrer" style={{ flex: '1 1 220px', minWidth: 0, color: 'var(--text-2,#334155)', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{consultaUrl}</a>
          <button type="button" onClick={copiarConsulta} className="btn sm">Copiar</button>
          <a href={consultaUrl} target="_blank" rel="noopener noreferrer" className="btn sm">Abrir</a>
        </div>

        {modo === 'lista' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Toolbar: buscador + filtros + refrescar */}
            <div className="gr-card" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '11px 13px' }}>
              <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--muted,#64748b)" strokeWidth="2" strokeLinecap="round" style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
                <input className="gr-inp" style={{ paddingLeft: 32 }} placeholder="Buscar por número, destinatario o documento…" value={qLista} onChange={(e) => setQLista(e.target.value)} />
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {[['todas', 'Todas'], ['aceptado', 'Aceptadas'], ['en_proceso', 'En proceso'], ['rechazado', 'Rechazadas'], ['borrador', 'Borradores']].map(([k, l]) => {
                  const on = filtroEstado === k;
                  return (
                    <button key={k} type="button" onClick={() => setFiltroEstado(k)} style={{ padding: '6px 11px', borderRadius: 999, cursor: 'pointer', fontSize: 12, fontWeight: on ? 700 : 600, border: '1px solid', borderColor: on ? 'var(--primary,#b3122e)' : 'var(--line,#dde4ec)', background: on ? 'var(--primary-bg,rgba(179,18,46,.07))' : 'var(--panel,#fff)', color: on ? 'var(--primary,#b3122e)' : 'var(--muted,#64748b)' }}>{l}</button>
                  );
                })}
              </div>
              <Button size="sm" variant="ghost" onClick={cargarGuias}>Actualizar</Button>
            </div>

            {/* Tabla */}
            <div className="gr-card" style={{ padding: 0 }}>
              {guias === null ? (
                <div style={{ padding: 24, color: 'var(--muted,#64748b)', fontSize: 13 }}>Cargando guías…</div>
              ) : guiasFiltradas.length === 0 ? (
                <div style={{ padding: 24, color: 'var(--muted,#64748b)', fontSize: 13 }}>{(guias.length === 0) ? 'Todavía no hay guías emitidas. Crea una desde «Nueva guía».' : 'Ninguna guía coincide con la búsqueda o el filtro.'}</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead><tr style={{ textAlign: 'left' }}>
                      {['Número', 'Destinatario', 'Estado', 'Fecha', 'Acciones'].map((h, i) => (
                        <th key={i} style={{ padding: '10px 14px', fontSize: 10, fontWeight: 700, letterSpacing: '.04em', color: 'var(--muted,#64748b)', textTransform: 'uppercase', borderBottom: '1px solid var(--line,#dde4ec)', textAlign: i === 4 ? 'right' : 'left' }}>{h}</th>
                      ))}
                    </tr></thead>
                    <tbody>
                      {guiasFiltradas.map((g) => {
                        const est = { pendiente_envio: ['#c2780a', 'Borrador'], borrador: ['#c2780a', 'Borrador'], en_proceso: ['#1d4ed8', 'En proceso'], aceptado: ['#047857', 'Aceptada'], rechazado: ['#b3122e', 'Rechazada'] }[g.sunat_status] || ['#94a3b8', g.sunat_status || '—'];
                        const num = g.code || `${g.series}-${String(g.correlative).padStart(6, '0')}`;
                        return (
                          <tr key={g.id} style={{ borderBottom: '1px solid var(--panel-3,#eef2f6)' }}>
                            <td style={{ padding: '10px 14px' }}><b style={{ fontVariantNumeric: 'tabular-nums' }}>{num}</b></td>
                            <td style={{ padding: '10px 14px' }}>
                              <div>{g.receiver_name || '—'}</div>
                              {g.receiver_document && <div style={{ fontSize: 11, color: 'var(--muted-2,#94a3b8)', fontVariantNumeric: 'tabular-nums' }}>{g.receiver_document}</div>}
                            </td>
                            <td style={{ padding: '10px 14px' }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}><span style={{ width: 8, height: 8, borderRadius: '50%', background: est[0] }} />{est[1]}</span></td>
                            <td style={{ padding: '10px 14px', color: 'var(--muted,#64748b)' }}>{g.created_at ? String(g.created_at).slice(0, 10) : '—'}</td>
                            <td style={{ padding: '10px 14px' }}>
                              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                                {g.sunat_status === 'en_proceso' && <Button size="sm" variant="ghost" onClick={() => consultarDeLista(g)}>Consultar</Button>}
                                <Button size="sm" onClick={() => verGuia(g)}>Ver</Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            {guias && guias.length > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--muted,#64748b)', paddingLeft: 4 }}>{guiasFiltradas.length} de {guias.length} guías</div>
            )}
          </div>
        ) : (
        <div className="gr-body">
          <div className="gr-col">
            {/* Asociar comprobante */}
            <div className="gr-card" style={{ borderColor: factura ? 'rgba(6,122,111,.3)' : undefined, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', flex: 'none', width: 168 }}>
                <span className="gr-eyebrow">Asociar comprobante</span>
                <span style={{ fontSize: 11.5, color: 'var(--muted,#64748b)' }}>Trae el destinatario y los ítems.</span>
              </div>
              <div style={{ flex: 1 }}>
                <SearchableSelect
                  value={factura?.id ?? ''}
                  options={comprobantes}
                  placeholder="Buscar factura o boleta (número o cliente)…"
                  emptyLabel="Sin comprobantes"
                  getValue={(r) => r.id}
                  getLabel={(r) => `${r.numero} · ${r.cliente}`}
                  getMeta={(r) => `${r.tipo} · ${r.documento} · S/ ${Number(r.total).toFixed(2)}`}
                  onChange={(id) => { setQFactura(''); asociarFactura(comprobantes.find((c) => String(c.id) === String(id)) || null); }}
                />
              </div>
            </div>

            {/* Datos generales */}
            <div className="gr-card">
              <span className="gr-eyebrow">Datos generales</span>
              <div className="gr-grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))' }}>
                <div className="gr-fld"><label>Serie</label>
                  <SearchableSelect value={form.series} options={series} getValue={(r) => r.series} getLabel={(r) => r.series} onChange={(v) => set('series', v)} />
                </div>
                <div className="gr-fld"><label>Correlativo</label><input className="gr-inp" readOnly value={guia?.numero?.split('-')?.[1] || 'automático'} /></div>
                <div className="gr-fld"><label>Fecha emisión</label><input className="gr-inp" type="date" value={form.fechaEmision} onChange={(e) => set('fechaEmision', e.target.value)} /></div>
                <div className="gr-fld"><label>Fecha traslado</label><input className="gr-inp" type="date" value={form.fechaTraslado} onChange={(e) => set('fechaTraslado', e.target.value)} /></div>
              </div>
              <div className="gr-grid" style={{ gridTemplateColumns: '1.4fr 1fr' }}>
                <div className="gr-fld"><label>Motivo de traslado</label>
                  <SearchableSelect value={form.motivo} options={motivos} getValue={(r) => r.code} getLabel={(r) => `${r.code} · ${r.label}`} onChange={(v) => set('motivo', v)} />
                </div>
                <div className="gr-fld"><label>Modalidad</label>
                  <SearchableSelect value={form.modalidad} options={MODALIDADES} getValue={(r) => r.code} getLabel={(r) => `${r.code} · ${r.label}`} onChange={(v) => set('modalidad', v)} />
                </div>
              </div>
              {form.motivo === '13' && (
                <div className="gr-fld"><label>Descripción del motivo</label><input className="gr-inp" value={form.motivoDescripcion} onChange={(e) => set('motivoDescripcion', e.target.value)} placeholder="Detalle del traslado" /></div>
              )}
              <div className="gr-grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))' }}>
                <div className="gr-fld"><label>Unid. peso</label>
                  <SearchableSelect value={form.unidadPeso} options={UNIDADES} getValue={(r) => r.code} getLabel={(r) => r.code} getMeta={(r) => r.label} onChange={(v) => set('unidadPeso', v)} />
                </div>
                <div className="gr-fld"><label>Peso total</label><input className="gr-inp" type="number" step="0.001" value={form.pesoTotal} onChange={(e) => set('pesoTotal', e.target.value)} placeholder="0.000" /></div>
                <div className="gr-fld"><label>N.º bultos</label><input className="gr-inp" type="number" value={form.bultos} onChange={(e) => set('bultos', e.target.value)} placeholder="0" /></div>
                <div className="gr-fld"><label>Orden pedido</label><input className="gr-inp" value={form.ordenPedido} onChange={(e) => set('ordenPedido', e.target.value)} placeholder="Opcional" /></div>
              </div>
            </div>

            {/* Destinatario + Puntos */}
            <div className="gr-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div className="gr-card">
                <span className="gr-eyebrow">Destinatario</span>
                <div className="gr-grid" style={{ gridTemplateColumns: '90px 1fr' }}>
                  <div className="gr-fld"><label>Tipo</label>
                    <SearchableSelect value={form.destTipoDoc} options={TIPOS_DOC} getValue={(r) => r.code} getLabel={(r) => r.label} onChange={(v) => set('destTipoDoc', v)} />
                  </div>
                  <div className="gr-fld"><label>Número</label><input className="gr-inp" value={form.destNumero} onChange={(e) => set('destNumero', e.target.value)} /></div>
                </div>
                <div className="gr-fld"><label>Razón social / nombre</label><input className="gr-inp" value={form.destRazon} onChange={(e) => set('destRazon', e.target.value)} /></div>
              </div>
              <div className="gr-card">
                <span className="gr-eyebrow">Puntos de traslado</span>
                <div className="gr-grid" style={{ gridTemplateColumns: '118px 1fr' }}>
                  <div className="gr-fld"><label>Ubigeo partida</label><input className="gr-inp" value={form.partidaUbigeo} onChange={(e) => set('partidaUbigeo', e.target.value)} placeholder="150114" /></div>
                  <div className="gr-fld"><label>Dirección de partida</label><input className="gr-inp" value={form.partidaDireccion} onChange={(e) => set('partidaDireccion', e.target.value)} /></div>
                </div>
                <div className="gr-grid" style={{ gridTemplateColumns: '118px 1fr' }}>
                  <div className="gr-fld"><label>Ubigeo llegada</label><input className="gr-inp" value={form.llegadaUbigeo} onChange={(e) => set('llegadaUbigeo', e.target.value)} placeholder="150115" /></div>
                  <div className="gr-fld"><label>Dirección de llegada</label><input className="gr-inp" value={form.llegadaDireccion} onChange={(e) => set('llegadaDireccion', e.target.value)} /></div>
                </div>
              </div>
            </div>

            {/* Transporte condicional */}
            <div className="gr-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="gr-eyebrow">{esPublico ? 'Transporte público' : 'Transporte privado'}</span>
                <span style={{ fontSize: 11, color: 'var(--muted-2,#94a3b8)' }}>{esPublico ? '— empresa de transporte con registro MTC' : '— conductor y vehículo del propio remitente'}</span>
              </div>
              {esPublico ? (
                <div className="gr-grid" style={{ gridTemplateColumns: '90px 1fr 1fr 130px' }}>
                  <div className="gr-fld"><label>Tipo doc</label>
                    <SearchableSelect value={form.transTipoDoc} options={TIPOS_DOC} getValue={(r) => r.code} getLabel={(r) => r.label} onChange={(v) => set('transTipoDoc', v)} />
                  </div>
                  <div className="gr-fld"><label>RUC</label><input className="gr-inp" value={form.transNumero} onChange={(e) => set('transNumero', e.target.value)} /></div>
                  <div className="gr-fld"><label>Razón social</label><input className="gr-inp" value={form.transRazon} onChange={(e) => set('transRazon', e.target.value)} /></div>
                  <div className="gr-fld"><label>Registro MTC</label><input className="gr-inp" value={form.transMtc} onChange={(e) => set('transMtc', e.target.value)} placeholder="Opcional" /></div>
                </div>
              ) : (
                <>
                  <div className="gr-grid" style={{ gridTemplateColumns: '90px 1fr 1fr 1fr 120px' }}>
                    <div className="gr-fld"><label>Tipo doc</label>
                      <SearchableSelect value={form.condTipoDoc} options={TIPOS_DOC} getValue={(r) => r.code} getLabel={(r) => r.label} onChange={(v) => set('condTipoDoc', v)} />
                    </div>
                    <div className="gr-fld"><label>N.º documento</label><input className="gr-inp" value={form.condNumero} onChange={(e) => set('condNumero', e.target.value)} /></div>
                    <div className="gr-fld"><label>Nombres</label><input className="gr-inp" value={form.condNombres} onChange={(e) => set('condNombres', e.target.value)} /></div>
                    <div className="gr-fld"><label>Apellidos</label><input className="gr-inp" value={form.condApellidos} onChange={(e) => set('condApellidos', e.target.value)} /></div>
                    <div className="gr-fld"><label>Licencia</label><input className="gr-inp" value={form.condLicencia} onChange={(e) => set('condLicencia', e.target.value)} /></div>
                  </div>
                  <div className="gr-grid" style={{ gridTemplateColumns: '140px 1fr' }}>
                    <div className="gr-fld"><label>Placa</label><input className="gr-inp" value={form.placa} onChange={(e) => set('placa', e.target.value.toUpperCase())} /></div>
                    <div className="gr-fld"><label>Observaciones</label><input className="gr-inp" value={form.observaciones} onChange={(e) => set('observaciones', e.target.value)} placeholder="Opcional" /></div>
                  </div>
                </>
              )}
            </div>

            {/* Ítems */}
            <div className="gr-card">
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <span className="gr-eyebrow" style={{ flex: 1 }}>Bienes a trasladar</span>
                <Button size="sm" variant="ghost" onClick={() => setItems((x) => [...x, { descripcion: '', cantidad: '1', unidad: 'NIU' }])}>+ Agregar ítem</Button>
              </div>
              <div className="gr-items-hd"><span>Descripción</span><span style={{ textAlign: 'right' }}>Cantidad</span><span>Unidad</span><span /></div>
              {items.map((it, i) => (
                <div className="gr-item" key={i}>
                  <input className="gr-inp" value={it.descripcion} onChange={(e) => setItems((x) => x.map((y, j) => j === i ? { ...y, descripcion: e.target.value } : y))} placeholder="Descripción del bien" />
                  <input className="gr-inp" type="number" style={{ textAlign: 'right' }} value={it.cantidad} onChange={(e) => setItems((x) => x.map((y, j) => j === i ? { ...y, cantidad: e.target.value } : y))} />
                  <SearchableSelect value={it.unidad} options={UNIDADES} getValue={(r) => r.code} getLabel={(r) => r.code} getMeta={(r) => r.label} onChange={(v) => setItems((x) => x.map((y, j) => j === i ? { ...y, unidad: v } : y))} />
                  <button className="gr-del" type="button" disabled={items.length === 1} onClick={() => setItems((x) => x.filter((_, j) => j !== i))} title="Quitar">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Panel lateral */}
          <div className="gr-side">
            <div className="gr-card">
              <span className="gr-eyebrow">Resumen</span>
              <div className="gr-row"><span>Documento</span><b>{guia?.numero || `${form.series}-…`}</b></div>
              {factura && <div className="gr-row"><span>Asociado a</span><b>{factura.numero}</b></div>}
              <div className="gr-row"><span>Destinatario</span><b style={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{form.destRazon || '—'}</b></div>
              <div className="gr-row"><span>Traslado</span><b>{esPrivado ? 'Privado' : 'Público'} · {form.pesoTotal || 0} {form.unidadPeso} · {form.bultos || 0} bultos</b></div>
              <div className="gr-status">
                <span className="gr-dot" style={{ background: estadoInfo.dot }} />
                <span style={{ color: 'var(--text-2,#334155)' }}>Estado SUNAT: <b>{estadoInfo.label}</b></span>
              </div>
              {guia?.mensaje && <span style={{ fontSize: 11.5, color: 'var(--muted,#64748b)', lineHeight: 1.5 }}>{guia.mensaje}</span>}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Button variant="primary" disabled={enviando} onClick={emitir} style={{ height: 42 }}>
                {enviando ? 'Enviando…' : 'Emitir y enviar a SUNAT'}
              </Button>
              <Button disabled={guardando} onClick={guardarBorrador}>{guardando ? 'Guardando…' : 'Guardar borrador'}</Button>
              {guia?.estado === 'en_proceso' && <Button size="sm" variant="ghost" onClick={consultarEstado}>Consultar estado en SUNAT</Button>}
            </div>

            {cfg && cfg.gre_configurada === false && (
              <div className="gr-tip" style={{ background: 'rgba(194,120,10,.06)', borderColor: 'rgba(194,120,10,.22)' }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#c2780a" strokeWidth="2" strokeLinecap="round" style={{ flex: 'none', marginTop: 1 }}><path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
                <span>Falta el Client ID/Secret del API GRE de esta empresa. Cárgalos en Configuración → SUNAT para poder enviar a producción.</span>
              </div>
            )}
            <div className="gr-tip">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--primary,#067a6f)" strokeWidth="2" strokeLinecap="round" style={{ flex: 'none', marginTop: 1 }}><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>
              <span>SUNAT procesa la guía y devuelve el CDR en unos segundos. El estado se actualiza al consultar.</span>
            </div>
          </div>
        </div>
        )}
      </div>
    </section>
  );
}

export default GuiaRemisionView;
