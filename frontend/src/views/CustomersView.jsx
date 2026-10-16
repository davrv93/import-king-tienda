import '../styles/vistas/customers.css';
import { useState, useEffect, useCallback } from 'react';
import { apiFetch, money } from '../core/shared.jsx';
import { pedirClientesConRespaldo, paginarClientesLocal } from '../core/clientesOffline.js';
import { usePlan, PlanGate } from '../core/PlanGate.jsx';
import { usePermission } from '../core/permissions.js';
import { getActiveVertical } from '../verticals/index.js';
import { pushHash, replaceHash, setRouteDetailLabel } from '../core/microRouter.js';
import { MICRO_MODE } from '../core/microMode.js';
import { useRouteQuery } from '../core/routeState.js';

const DOC_TYPES = [
  { value: 'dni',       label: 'DNI' },
  { value: 'ruc',       label: 'RUC' },
  { value: 'ce',        label: 'CE' },
  { value: 'pasaporte', label: 'Pasaporte' },
];

const STATUS_OPTIONS = [
  { value: 'activo',   label: 'Activo' },
  { value: 'inactivo', label: 'Inactivo' },
];

const EMPTY_FORM = {
  first_name: '',
  last_name: '',
  document_type: 'dni',
  customer_document: '',
  phone: '',
  email: '',
  address: '',
  birth_date: '',
  notes: '',
  status: 'activo',
  credit_limit: '',
};

/* ════════════════════════════════════════════════════════════════════════════
 * Skin MICRO (VITE_MICRO_MODE=1) — solo estética + ruta #customers/:id, fiel
 * a Clientes.dc.html. Misma vista, mismos handlers/endpoints/validaciones:
 * se agrega la clase raíz `cust-micro` + este CSS, los botones anchos pasan a
 * iconos (el texto original viaja en title/aria-label) y las columnas
 * redundantes se fusionan (Tipo doc + N° → Documento; Celular + Email →
 * Contacto; Compras + Total gastado → Compras; Estado → punto en la fila).
 * En el build normal MICRO_MODE es false y NADA de esto se monta.
 * ══════════════════════════════════════════════════════════════════════════ */

// Iconos decorativos del modo micro (la semántica viaja en title/aria-label).
const MICRO_ICON_PATHS = {
  search: ['M6.8 11a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4z', 'M10 10l4 4'],
  pencil: ['M11.3 2.7l2 2L5 13H3v-2z', 'M9.8 4.2l2 2'],
  off:    ['M8 1.8v6', 'M4.2 4.4a5.4 5.4 0 1 0 7.6 0'],
  undo:   ['M3 6.5h6a4 4 0 1 1 0 8H6', 'M5.5 4L3 6.5 5.5 9'],
  trash:  ['M2.5 4h11', 'M5.5 4V2.5h5V4', 'M4 4l.7 9.5h6.6L12 4', 'M6.5 7v4M9.5 7v4'],
  eye:    ['M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8z', 'M9.8 8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0z'],
  upload: ['M8 10.5v-7M5.2 6.3L8 3.5l2.8 2.8', 'M3 12.5h10'],
};
function MIcon({ name, size = 13 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      {MICRO_ICON_PATHS[name].map((d, i) => (
        <path key={i} d={d} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      ))}
    </svg>
  );
}

const MICRO_CSS = `
.cust-micro .cm-loyal, .cm-modal .cm-loyal { border: 1px solid var(--primary-border, rgba(6,122,111,.25));
  background: var(--primary-bg, rgba(6,122,111,.06)); border-radius: 10px; padding: 10px 12px;
  display: flex; flex-direction: column; gap: 6px; margin-bottom: 4px; }
.cm-loyal-head { display: flex; align-items: center; gap: 8px; }
.cm-loyal-star { font-size: 13px; font-weight: 800; color: var(--primary); }
.cm-loyal-sub { font-size: 11px; color: var(--muted); flex: 1; }
.cm-loyal-wa { border: 1px solid var(--line); border-radius: 999px; background: var(--panel);
  font-family: inherit; font-size: 11.5px; font-weight: 700; color: var(--text-2); padding: 3px 11px; cursor: pointer; }
.cm-loyal-wa:hover { border-color: var(--primary); color: var(--primary); }
.cm-loyal-bar { height: 6px; border-radius: 99px; background: var(--panel-3, #eaeff4); overflow: hidden; }
.cm-loyal-bar i { display: block; height: 100%; border-radius: 99px; background: var(--primary); }
.cm-loyal-hint { font-size: 11px; color: var(--muted); }
.cm-loyal-hint.ok { color: var(--success); font-weight: 700; }
.cm-loyal-hist { display: flex; gap: 10px; flex-wrap: wrap; font-size: 10.5px; color: var(--muted-2); }

.cust-micro{padding:14px 18px 18px!important;display:flex;flex-direction:column;gap:12px}

/* Toolbar única: búsqueda + filtros + importar (icono) + CTA */
.cust-micro .cm-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cust-micro .cm-search{flex:1 1 240px;min-width:200px;display:flex;align-items:center;gap:8px;background:var(--panel,#fff);border:1px solid var(--line,#dde4ec);border-radius:11px;padding:0 12px;color:var(--muted,#64748b)}
.cust-micro .cm-search:focus-within{border-color:var(--primary,#067a6f);box-shadow:var(--focus,0 0 0 3px rgba(6,122,111,.18))}
.cust-micro .cm-search input{flex:1;min-width:0;border:0;outline:none;background:transparent;font:inherit;font-size:12.5px;padding:9px 0;color:var(--text,#0f172a)}
.cust-micro .cm-bar>select{font:inherit;font-size:12px;font-weight:650;padding:8px 10px;border-radius:10px;border:1px solid var(--line,#dde4ec);background:var(--panel,#fff);color:var(--text-2,#334155);outline:none;cursor:pointer}
.cust-micro .cm-import{width:34px;height:34px;display:grid;place-items:center;border:1px solid var(--line,#dde4ec);border-radius:10px;background:var(--panel,#fff);color:var(--primary,#067a6f);cursor:pointer}
.cust-micro .cm-import:hover{background:var(--primary-bg,rgba(6,122,111,.08))}
.cust-micro .cm-new{border:0;border-radius:11px;background:linear-gradient(135deg,var(--primary-2,#0e9384),var(--primary,#067a6f));color:#fff;font:inherit;font-size:12.5px;font-weight:750;padding:9px 16px;cursor:pointer;box-shadow:0 8px 20px -8px rgba(6,122,111,.55)}

/* Tarjeta única: tira de conteos (ex-4 tarjetones KPI) + tabla densa */
.cust-micro .cm-card{border-radius:14px!important;box-shadow:var(--shadow-sm,0 4px 16px rgba(15,23,42,.05))}
.cust-micro .cm-stats{display:flex;align-items:center;gap:12px;padding:9px 14px;border-bottom:1px solid var(--line,#dde4ec);font-size:11px;color:var(--muted,#64748b);flex-wrap:wrap}
.cust-micro .cm-stats b{color:var(--text,#0f172a);font-weight:800;font-variant-numeric:tabular-nums}
.cust-micro .cm-stats b.ok{color:var(--success,#047857)}
.cust-micro .cm-stats b.warn{color:#b45309}
.cust-micro .cm-stats i{width:1px;height:12px;background:var(--line,#dde4ec)}

.cust-micro .cm-table{width:100%;border-collapse:collapse;font-size:12.5px}
.cust-micro .cm-table th{padding:8px 14px;text-align:left;font-size:9.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--muted,#64748b);background:var(--surface,#f8fafc);border-bottom:1px solid var(--line,#dde4ec);white-space:nowrap}
.cust-micro .cm-table th.cm-num{text-align:right}
.cust-micro .cm-table td{padding:7px 14px;border-bottom:1px solid #eef2f6;color:var(--text-2,#334155);vertical-align:middle}
.cust-micro .cm-table tbody tr:hover td{background:var(--surface,#f8fafc)}
.cust-micro .cm-table tr.cm-offrow td{opacity:.55}
.cust-micro .cm-doccell{white-space:nowrap}
.cust-micro .cm-doctype{display:inline-block;min-width:26px;text-align:center;font-size:9.5px;font-weight:800;color:var(--primary,#067a6f);background:var(--primary-bg,rgba(6,122,111,.08));border:1px solid var(--primary-border,rgba(6,122,111,.2));border-radius:6px;padding:1px 6px;margin-right:7px}
.cust-micro .cm-doctype.ruc{color:var(--yape,#6d28d9);background:var(--yape-bg,rgba(109,40,217,.09));border-color:var(--yape-border,rgba(109,40,217,.22))}
.cust-micro .cm-doctype.other{color:var(--text-2,#334155);background:#eaeff4;border-color:var(--line,#dde4ec)}
.cust-micro .cm-docnum{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.cust-micro .cm-name{font-weight:650;color:var(--text,#0f172a)}
.cust-micro .cm-dot{display:inline-block;width:7px;height:7px;border-radius:99px;background:var(--success,#047857);margin-right:8px}
.cust-micro .cm-dot.off{background:var(--muted-2,#94a3b8)}
.cust-micro .cm-contact{font-size:11.5px;color:var(--muted,#64748b);max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cust-micro .cm-birth{font-size:11.5px;color:var(--muted,#64748b);font-variant-numeric:tabular-nums;white-space:nowrap}
.cust-micro .cm-buys{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.cust-micro .cm-buys small{color:var(--muted,#64748b);font-size:11px;font-weight:500}
.cust-micro .cm-buys b{font-weight:750}
.cust-micro .cm-rowacts{width:1%}
.cust-micro .cm-rowacts>div{display:flex;gap:4px;justify-content:flex-end}
.cust-micro .cm-ico{width:26px;height:26px;padding:0;border-radius:7px;border:1px solid var(--line,#dde4ec);background:transparent;color:var(--text-2,#334155);display:grid;place-items:center;cursor:pointer}
.cust-micro .cm-ico:hover{background:var(--primary-bg,rgba(6,122,111,.08));border-color:var(--primary-border,rgba(6,122,111,.2));color:var(--primary,#067a6f)}
.cust-micro .cm-ico.warn{color:#b45309}
.cust-micro .cm-ico.warn:hover{background:var(--warning-bg,rgba(194,120,10,.09));border-color:var(--warning-border,rgba(194,120,10,.22));color:#b45309}
.cust-micro .cm-ico.ok{color:var(--success,#047857)}
.cust-micro .cm-ico.ok:hover{background:var(--success-bg,rgba(4,120,87,.09));border-color:var(--success-border,rgba(4,120,87,.22));color:var(--success,#047857)}
.cust-micro .cm-ico.danger{color:var(--danger,#dc2626)}
.cust-micro .cm-ico.danger:hover{background:var(--danger-bg,rgba(220,38,38,.09));border-color:var(--danger-border,rgba(220,38,38,.22));color:var(--danger,#dc2626)}

/* Paginación compacta (la base va inline) */
.cust-micro .cm-pager{padding:7px 14px!important}
.cust-micro .cm-pager button{padding:3px 8px!important}

/* Ficha (modal): secciones densas — TODOS los atributos, reagrupados */
.cust-micro .cm-modal{max-width:640px!important;border-radius:14px!important;padding:20px 22px 16px!important}
.cust-micro .cm-modal h2{font-size:15px!important}
.cust-micro .cm-form{display:flex;flex-direction:column;gap:10px}
.cust-micro .cm-sec{font-size:9.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--muted,#64748b);border-bottom:1px solid var(--line,#dde4ec);padding-bottom:5px;margin-top:4px}
.cust-micro .cm-row{display:flex;gap:10px}
.cust-micro .cm-f{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.cust-micro .cm-f-doctype{flex:0 0 118px}
.cust-micro .cm-f>label{font-size:9.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--muted,#64748b)}
.cust-micro .cm-req{color:var(--danger,#dc2626)}
.cust-micro .cm-f input,.cust-micro .cm-f select,.cust-micro .cm-f textarea{width:100%;box-sizing:border-box;font:inherit;font-size:12.5px;padding:7px 10px;border-radius:9px;border:1px solid var(--line-strong,#b4c1cf);background:var(--surface,#f8fafc);color:var(--text,#0f172a);outline:none}
.cust-micro .cm-f input:focus,.cust-micro .cm-f select:focus,.cust-micro .cm-f textarea:focus{border-color:var(--primary,#067a6f);box-shadow:var(--focus,0 0 0 3px rgba(6,122,111,.18))}
.cust-micro .cm-f .cm-inv{border-color:var(--danger,#dc2626)}
.cust-micro .cm-f textarea{resize:vertical;min-height:52px}
.cust-micro .cm-err{font-size:10.5px;color:var(--danger,#dc2626)}
.cust-micro .cm-doc{display:flex;gap:6px}
.cust-micro .cm-doc input{flex:1}
.cust-micro .cm-doc button{flex:0 0 33px;width:33px;border-radius:9px;border:1px solid var(--primary-border,rgba(6,122,111,.2));background:var(--primary-bg,rgba(6,122,111,.08));color:var(--primary,#067a6f);cursor:pointer;display:grid;place-items:center;font:inherit}
.cust-micro .cm-doc button:disabled{opacity:.5;cursor:not-allowed}
.cust-micro .cm-foot{margin-top:14px!important}
.cust-micro .cm-foot button{font-size:12.5px!important;padding:8px 18px!important;border-radius:9px!important}
.cust-micro .cm-confirm{border-radius:14px!important;padding:20px 22px 16px!important}
`;

function splitName(fullName) {
  if (!fullName) return { first_name: '', last_name: '' };
  const parts = fullName.trim().split(/\s+/);
  const first_name = parts[0] || '';
  const last_name = parts.slice(1).join(' ') || '';
  return { first_name, last_name };
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  try {
    const d = new Date(dateStr + 'T00:00:00');
    return d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  } catch { return dateStr; }
}

function formatCurrency(val) {
  const num = parseFloat(val) || 0;
  return `S/ ${num.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function StatCard({ label, value, color }) {
  return (
    <div style={{
      background: 'var(--panel, #fff)',
      border: '1px solid var(--line, #e5e7eb)',
      borderRadius: 10,
      padding: '16px 20px',
      minWidth: 120,
      flex: 1,
    }}>
      <div style={{ fontSize: 22, fontWeight: 700, color: color || 'var(--primary, #0f2d55)' }}>{value}</div>
      <div style={{ fontSize: 12, color: 'var(--muted, #6b7280)', marginTop: 2 }}>{label}</div>
    </div>
  );
}

/* Tarjeta digital de puntos (solo micro, solo clientes existentes): saldo,
   progreso a la próxima recompensa, canjes recientes y envío por wa.me. Datos
   100% del backend (/loyalty/*); sin módulo de puntos, la tarjeta no aparece. */
function MicroLoyaltyCard({ customerId, phone, toast }) {
  const [bal, setBal] = useState(null);
  const [waBusy, setWaBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    apiFetch(`/loyalty/balance/${customerId}`)
      .then(r => { if (alive && r && typeof r.points === 'number') setBal(r); })
      .catch(() => {});
    return () => { alive = false; };
  }, [customerId]);
  if (!bal) return null;
  const cfg = bal.config || {};
  const meta = Number(cfg.reward_points ?? 25);
  const prog = meta > 0 ? Math.min(100, Math.round(((bal.points % meta) / meta) * 100)) : 0;
  const enviarWa = async () => {
    if (waBusy) return;
    if (!phone || String(phone).replace(/\D+/g, '').length < 9) {
      toast?.('El cliente no tiene un celular válido — agrégalo arriba y guarda para poder enviar su tarjeta.', 'warning');
      return;
    }
    setWaBusy(true);
    try {
      const r = await apiFetch(`/loyalty/wa-link/${customerId}`);
      if (r?.url) window.open(r.url, '_blank', 'noopener');
      else toast?.('No se pudo armar el enlace de WhatsApp.', 'warning');
    } catch (e) {
      toast?.(e.message || 'No se pudo armar el enlace de WhatsApp.', 'warning');
    } finally { setWaBusy(false); }
  };
  return (
    <div className="cm-loyal">
      <div className="cm-loyal-head">
        <span className="cm-loyal-star">⭐ {bal.points} pts</span>
        <span className="cm-loyal-sub">ganados {bal.earned} · canjeados {bal.redeemed}</span>
        <button type="button" className="cm-loyal-wa" onClick={enviarWa} disabled={waBusy}
          title="Enviar el saldo de puntos por WhatsApp" aria-label="Enviar saldo por WhatsApp">
          {waBusy ? '…' : '💬 WhatsApp'}
        </button>
      </div>
      {bal.reward_available ? (
        <div className="cm-loyal-hint ok">Descuento de {money(Number(cfg.reward_discount ?? 5))} DISPONIBLE — se aplica desde el POS.</div>
      ) : (
        <>
          <div className="cm-loyal-bar"><i style={{ width: `${prog}%` }} /></div>
          <div className="cm-loyal-hint">Faltan {bal.next_reward?.points_needed ?? '—'} pts para {money(Number(bal.next_reward?.discount ?? cfg.reward_discount ?? 5))} de descuento (cada {money(Number(cfg.sol_per_point ?? 10))} = 1 pt).</div>
        </>
      )}
      {Array.isArray(bal.recent_redemptions) && bal.recent_redemptions.length > 0 && (
        <div className="cm-loyal-hist">
          {bal.recent_redemptions.slice(0, 3).map(rr => (
            <span key={rr.id}>−{money(rr.discount_amount)} · {String(rr.created_at || '').slice(0, 10)}</span>
          ))}
        </div>
      )}
    </div>
  );
}

function CustomerModal({ customer, onClose, onSaved, toast, can }) {
  const isEdit = !!customer?.id;
  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false; // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología
  const [form, setForm] = useState(() => {
    if (isEdit) {
      const { first_name, last_name } = splitName(customer.customer_name);
      return {
        first_name: customer.first_name || first_name,
        last_name:  customer.last_name  || last_name,
        document_type:     customer.document_type     || 'dni',
        customer_document: customer.customer_document || '',
        phone:    customer.phone    || '',
        email:    customer.email    || '',
        address:  customer.address  || '',
        birth_date: customer.birth_date || '',
        notes:    customer.notes    || '',
        status:   customer.status   || 'activo',
        credit_limit: customer.credit_limit != null ? String(customer.credit_limit) : '',
      };
    }
    return { ...EMPTY_FORM };
  });
  const [saving, setSaving] = useState(false);
  const [looking, setLooking] = useState(false);
  const [errors, setErrors] = useState({});

  const set = (field, value) => {
    setForm(prev => ({ ...prev, [field]: value }));
    setErrors(prev => ({ ...prev, [field]: undefined }));
  };

  // Autocompleta desde SUNAT (RUC) o RENIEC (DNI) vía Decolecta.
  const handleLookup = async () => {
    const type = form.document_type;
    const doc = form.customer_document.trim().replace(/\D+/g, '');
    if (type !== 'dni' && type !== 'ruc') { toast('La consulta automática solo aplica a DNI y RUC.', 'info'); return; }
    if (type === 'dni' && doc.length !== 8)  { toast('El DNI debe tener 8 dígitos.', 'error'); return; }
    if (type === 'ruc' && doc.length !== 11) { toast('El RUC debe tener 11 dígitos.', 'error'); return; }
    setLooking(true);
    try {
      const res = await apiFetch(`/lookup/${type}/${doc}`);
      if (!res || res.ok === false) { toast(res?.error || 'No se encontró el documento.', 'error'); return; }
      setForm(prev => ({
        ...prev,
        // RUC: la razón social va toda en "Nombres"; DNI: nombres/apellidos separados.
        first_name: type === 'ruc' ? (res.customer_name || prev.first_name) : (res.first_name || prev.first_name),
        last_name:  type === 'ruc' ? '' : (res.last_name || prev.last_name),
        address:    res.address || prev.address,
      }));
      setErrors(prev => ({ ...prev, first_name: undefined, last_name: undefined }));
      toast('Datos encontrados y completados.', 'success');
    } catch (e) {
      toast(e?.message || 'No se pudo consultar el documento.', 'error');
    } finally {
      setLooking(false);
    }
  };

  const validate = () => {
    const errs = {};
    const isRuc = form.document_type === 'ruc';
    if (!form.first_name.trim()) errs.first_name = isRuc ? 'Requerido (razón social)' : 'Requerido';
    if (!isRuc && !form.last_name.trim()) errs.last_name = 'Requerido';
    if (!form.customer_document.trim()) errs.customer_document = 'Requerido';
    return errs;
  };

  const handleSave = async () => {
    const errs = validate();
    if (Object.keys(errs).length) { setErrors(errs); return; }

    setSaving(true);
    try {
      const body = {
        first_name:        form.first_name.trim(),
        last_name:         form.last_name.trim(),
        customer_name:     `${form.first_name.trim()} ${form.last_name.trim()}`.trim(),
        document_type:     form.document_type,
        customer_document: form.customer_document.trim(),
        phone:      form.phone.trim()    || null,
        email:      form.email.trim()    || null,
        address:    form.address.trim()  || null,
        birth_date: form.birth_date      || null,
        notes:      form.notes.trim()    || null,
        status:     form.status,
        // Línea de fiado (la usa el vertical market; el backend la guarda
        // con guard de columna)
        credit_limit: Number(form.credit_limit || 0),
      };

      if (isEdit) {
        await apiFetch(`/customers/${customer.id}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        toast('Cliente actualizado.', 'success');
      } else {
        await apiFetch('/customers', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        toast('Cliente creado.', 'success');
      }
      onSaved();
    } catch (e) {
      toast(e?.message || 'Error al guardar.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)',
      zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 16,
    }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={MICRO_MODE ? 'cm-modal' : undefined} style={{
        background: 'var(--panel, #fff)',
        borderRadius: 14,
        width: '100%',
        maxWidth: 560,
        maxHeight: '90vh',
        overflowY: 'auto',
        boxShadow: '0 8px 40px rgba(0,0,0,0.18)',
        padding: '28px 28px 24px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text, #111)' }}>
            {isEdit ? 'Editar cliente' : 'Nuevo cliente'}
          </h2>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--muted, #6b7280)' }}>×</button>
        </div>

        {MICRO_MODE ? (
          /* Micro: MISMOS 11 atributos y handlers, reagrupados en secciones
             densas. Documento primero: la lupa consulta RENIEC/SUNAT y
             autocompleta nombres. El botón "🔍 Consultar" pasa a icono con
             tooltip; nada se quita. */
          <div className="cm-form">
            {isEdit && <MicroLoyaltyCard customerId={customer.id} phone={form.phone} toast={toast} />}
            <div className="cm-sec">Identidad</div>
            <div className="cm-row">
              <div className="cm-f cm-f-doctype">
                <label>Tipo doc.</label>
                <select value={form.document_type} onChange={e => set('document_type', e.target.value)}>
                  {DOC_TYPES.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
                </select>
              </div>
              <div className="cm-f">
                <label>N° documento <b className="cm-req">*</b></label>
                <div className="cm-doc">
                  <input
                    className={errors.customer_document ? 'cm-inv' : undefined}
                    value={form.customer_document}
                    onChange={e => set('customer_document', e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleLookup(); } }}
                    placeholder="Ej. 12345678"
                  />
                  <button
                    type="button"
                    onClick={handleLookup}
                    disabled={looking || (form.document_type !== 'dni' && form.document_type !== 'ruc')}
                    title="Consultar en RENIEC (DNI) o SUNAT (RUC)"
                    aria-label="Consultar en RENIEC (DNI) o SUNAT (RUC)"
                  >
                    {looking ? '…' : <MIcon name="search" size={14} />}
                  </button>
                </div>
                {errors.customer_document && <span className="cm-err">{errors.customer_document}</span>}
              </div>
            </div>
            <div className="cm-row">
              <div className="cm-f">
                <label>Nombres <b className="cm-req">*</b></label>
                <input
                  className={errors.first_name ? 'cm-inv' : undefined}
                  value={form.first_name}
                  onChange={e => set('first_name', e.target.value)}
                  placeholder="Ej. Juan"
                />
                {errors.first_name && <span className="cm-err">{errors.first_name}</span>}
              </div>
              <div className="cm-f">
                <label>Apellidos <b className="cm-req">*</b></label>
                <input
                  className={errors.last_name ? 'cm-inv' : undefined}
                  value={form.last_name}
                  onChange={e => set('last_name', e.target.value)}
                  placeholder="Ej. Pérez García"
                />
                {errors.last_name && <span className="cm-err">{errors.last_name}</span>}
              </div>
            </div>
            <div className="cm-sec">Contacto</div>
            <div className="cm-row">
              <div className="cm-f">
                <label>Celular</label>
                <input value={form.phone} onChange={e => set('phone', e.target.value)} placeholder="Ej. 987654321" />
              </div>
              <div className="cm-f">
                <label>Email</label>
                <input type="email" value={form.email} onChange={e => set('email', e.target.value)} placeholder="correo@ejemplo.com" />
              </div>
            </div>
            <div className="cm-f">
              <label>Dirección</label>
              <input value={form.address} onChange={e => set('address', e.target.value)} placeholder="Calle, número, distrito" />
            </div>
            <div className="cm-sec">Ficha</div>
            <div className="cm-row">
              <div className="cm-f">
                <label>F. nacimiento</label>
                <input type="date" value={form.birth_date} onChange={e => set('birth_date', e.target.value)} />
              </div>
              <div className="cm-f">
                <label>Estado</label>
                <select value={form.status} onChange={e => set('status', e.target.value)}>
                  {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </div>
              {/* Línea de fiado — mismos verticales con capability credit */}
              {getActiveVertical().capabilities.credit && (
                <div className="cm-f">
                  <label>Crédito S/</label>
                  <input
                    type="number" min="0" step="10"
                    placeholder="0 = sin crédito"
                    value={form.credit_limit}
                    onChange={e => set('credit_limit', e.target.value)}
                  />
                </div>
              )}
            </div>
            <div className="cm-f">
              <label>Notas</label>
              <textarea
                value={form.notes}
                onChange={e => set('notes', e.target.value)}
                placeholder={showPharma ? 'Observaciones, alergias, preferencias...' : 'Observaciones, preferencias del cliente...'}
              />
            </div>
          </div>
        ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px 16px' }}>
          {/* Nombres */}
          <div>
            <label style={labelStyle}>Nombres <span style={{ color: '#dc2626' }}>*</span></label>
            <input
              style={{ ...inputStyle, borderColor: errors.first_name ? '#dc2626' : undefined }}
              value={form.first_name}
              onChange={e => set('first_name', e.target.value)}
              placeholder="Ej. Juan"
            />
            {errors.first_name && <span style={errStyle}>{errors.first_name}</span>}
          </div>

          {/* Apellidos */}
          <div>
            <label style={labelStyle}>Apellidos <span style={{ color: '#dc2626' }}>*</span></label>
            <input
              style={{ ...inputStyle, borderColor: errors.last_name ? '#dc2626' : undefined }}
              value={form.last_name}
              onChange={e => set('last_name', e.target.value)}
              placeholder="Ej. Pérez García"
            />
            {errors.last_name && <span style={errStyle}>{errors.last_name}</span>}
          </div>

          {/* Tipo doc */}
          <div>
            <label style={labelStyle}>Tipo documento</label>
            <select style={inputStyle} value={form.document_type} onChange={e => set('document_type', e.target.value)}>
              {DOC_TYPES.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </div>

          {/* N° documento + consulta RENIEC/SUNAT */}
          <div>
            <label style={labelStyle}>N° Documento <span style={{ color: '#dc2626' }}>*</span></label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                style={{ ...inputStyle, flex: 1, borderColor: errors.customer_document ? '#dc2626' : undefined }}
                value={form.customer_document}
                onChange={e => set('customer_document', e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleLookup(); } }}
                placeholder="Ej. 12345678"
              />
              <button
                type="button"
                onClick={handleLookup}
                disabled={looking || (form.document_type !== 'dni' && form.document_type !== 'ruc')}
                title="Consultar en RENIEC (DNI) o SUNAT (RUC)"
                style={{
                  padding: '8px 12px', borderRadius: 8, whiteSpace: 'nowrap',
                  border: '1px solid var(--line, #d1d5db)', background: 'var(--surface, #f3f4f6)',
                  fontWeight: 700, cursor: looking ? 'wait' : 'pointer',
                  opacity: (looking || (form.document_type !== 'dni' && form.document_type !== 'ruc')) ? 0.6 : 1,
                }}
              >
                {looking ? '…' : '🔍 Consultar'}
              </button>
            </div>
            {errors.customer_document && <span style={errStyle}>{errors.customer_document}</span>}
          </div>

          {/* Celular */}
          <div>
            <label style={labelStyle}>Celular</label>
            <input
              style={inputStyle}
              value={form.phone}
              onChange={e => set('phone', e.target.value)}
              placeholder="Ej. 987654321"
            />
          </div>

          {/* Email */}
          <div>
            <label style={labelStyle}>Email</label>
            <input
              style={inputStyle}
              type="email"
              value={form.email}
              onChange={e => set('email', e.target.value)}
              placeholder="correo@ejemplo.com"
            />
          </div>

          {/* Dirección */}
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={labelStyle}>Dirección</label>
            <input
              style={inputStyle}
              value={form.address}
              onChange={e => set('address', e.target.value)}
              placeholder="Calle, número, distrito"
            />
          </div>

          {/* Fecha nacimiento */}
          <div>
            <label style={labelStyle}>Fecha de nacimiento</label>
            <input
              style={inputStyle}
              type="date"
              value={form.birth_date}
              onChange={e => set('birth_date', e.target.value)}
            />
          </div>

          {/* Estado */}
          <div>
            <label style={labelStyle}>Estado</label>
            <select style={inputStyle} value={form.status} onChange={e => set('status', e.target.value)}>
              {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>

          {/* Línea de fiado — verticales con capability credit (farmacia, market, frigorífico) */}
          {getActiveVertical().capabilities.credit && (
            <div>
              <label style={labelStyle}>Línea de crédito (S/)</label>
              <input
                style={inputStyle}
                type="number" min="0" step="10"
                placeholder="0 = sin crédito"
                value={form.credit_limit}
                onChange={e => set('credit_limit', e.target.value)}
              />
            </div>
          )}

          {/* Notas */}
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={labelStyle}>Notas</label>
            <textarea
              style={{ ...inputStyle, resize: 'vertical', minHeight: 64 }}
              value={form.notes}
              onChange={e => set('notes', e.target.value)}
              placeholder={showPharma ? 'Observaciones, alergias, preferencias...' : 'Observaciones, preferencias del cliente...'}
            />
          </div>
        </div>
        )}

        <div className={MICRO_MODE ? 'cm-foot' : undefined} style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 22 }}>
          <button
            onClick={onClose}
            style={{ padding: '8px 20px', borderRadius: 8, border: '1px solid var(--line, #e5e7eb)', background: 'transparent', cursor: 'pointer', fontWeight: 600 }}
          >
            Cancelar
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !can('customers:write')}
            style={{
              padding: '8px 24px', borderRadius: 8, border: 'none',
              background: 'var(--primary, #0f2d55)', color: '#fff',
              fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer',
              opacity: saving ? 0.7 : 1,
            }}
          >
            {saving ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Crear cliente'}
          </button>
        </div>
      </div>
    </div>
  );
}

const labelStyle = { display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--muted, #6b7280)', marginBottom: 4 };
const inputStyle = {
  width: '100%', boxSizing: 'border-box',
  padding: '8px 10px', borderRadius: 8,
  border: '1px solid var(--line, #d1d5db)',
  background: 'var(--surface, #f9fafb)',
  fontSize: 14, color: 'var(--text, #111)',
  outline: 'none',
};
const errStyle = { fontSize: 11, color: '#dc2626', marginTop: 2, display: 'block' };

export function CustomersView({ currentUser, toast, activeCompany, routeParams, navigate }) {
  const { can: planCan } = usePlan();
  const { can, canAccess } = usePermission(currentUser);
  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false; // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología

  const [customers, setCustomers] = useState([]);
  const [summary, setSummary] = useState({ total: 0, active: 0, with_doc: 0, new_this_month: 0 });
  const [pagination, setPagination] = useState({ page: 1, per_page: 25, total: 0, last_page: 1, from: 0, to: 0 });
  const [loading, setLoading] = useState(true);
  const [busquedaRuta, setBusquedaRuta] = useRouteQuery({ routeParams, navigate, view: 'customers', defaults: { q: '' } });
  const search = busquedaRuta.q;
  const setSearch = (v) => setBusquedaRuta({ q: typeof v === 'function' ? v(busquedaRuta.q) : v });
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(15);
  const [reloadTick, setReloadTick] = useState(0);
  const [modalCustomer, setModalCustomer] = useState(null); // null = closed, {} = new, {id,...} = edit
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        per_page: String(perPage),
      });
      if (search)       params.set('search', search);
      if (statusFilter) params.set('status', statusFilter);
      // Con conexión, la página del servidor (sin cambios). Sin conexión y sin
      // copia de esta página exacta, se pagina en el navegador la lista de
      // clientes activos que precarga el POS.
      const data = await pedirClientesConRespaldo(apiFetch, `/customers?${params}`,
        (rows) => paginarClientesLocal(rows, { page, perPage, search, status: statusFilter }));
      const rows = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : []);
      setCustomers(rows);
      setSummary(data?.summary || {
        total: rows.length,
        active: rows.filter(c => c.status === 'activo').length,
        with_doc: rows.filter(c => c.customer_document).length,
        new_this_month: rows.filter(c => c.created_at && c.created_at.slice(0, 10) >= new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10)).length,
      });
      setPagination(data?.pagination || {
        page,
        per_page: perPage,
        total: rows.length,
        last_page: 1,
        from: rows.length ? 1 : 0,
        to: rows.length,
      });
    } catch (e) {
      toast(e?.message || 'Error al cargar clientes.', 'error');
      setCustomers([]);
      setSummary({ total: 0, active: 0, with_doc: 0, new_this_month: 0 });
    } finally {
      setLoading(false);
    }
  }, [page, perPage, search, statusFilter, toast]);

  useEffect(() => { load(); }, [load, reloadTick]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch(`/customers/${deleteTarget.id}`, { method: 'DELETE' });
      toast('Cliente eliminado.', 'success');
      setDeleteTarget(null);
      load();
    } catch (e) {
      toast(e?.message || 'Error al eliminar.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  // "Dar de baja" = inactivar sin borrar (conserva historial). Reactivar lo
  // vuelve a poner activo. No usa el update genérico para no rearmar la ficha.
  const toggleStatus = async (c) => {
    const next = c.status === 'activo' ? 'inactivo' : 'activo';
    try {
      await apiFetch(`/customers/${c.id}/status`, { method: 'POST', body: JSON.stringify({ status: next }) });
      toast(next === 'inactivo' ? `${c.customer_name} dado de baja.` : `${c.customer_name} reactivado.`, 'success');
      load();
    } catch (e) {
      toast(e?.message || 'No se pudo cambiar el estado.', 'error');
    }
  };

  // ── Micro: ficha ligada a la ruta (#customers/<id>) ──────────────────────
  // Mismo patrón que SalesReportView: el hash MANDA. Abrir una ficha crea
  // ENTRADA de historial (pushHash) — el botón atrás la cierra y un F5 la
  // restaura (efecto de abajo). Fuera de micro routeParams llega undefined y
  // nada de esto corre: el modal sigue siendo 100% estado local.
  const openCustomer = (c) => {
    setModalCustomer(c);
    if (MICRO_MODE && c?.id) {
      setRouteDetailLabel(`customers/${c.id}`, c.customer_name || `#${c.id}`);
      pushHash('customers', c.id);
    }
  };
  const microRouteId = MICRO_MODE ? routeParams?.id : undefined;
  const openDetailById = useCallback(async (id) => {
    try {
      const c = await apiFetch(`/customers/${id}`);
      if (!c || !c.id) throw new Error('not_found');
      setModalCustomer(c);
      setRouteDetailLabel(`customers/${id}`, c.customer_name || `#${id}`);
    } catch {
      // Id inexistente (o de otro tenant): aviso suave, quedarse en la lista
      // y limpiar el hash SIN crear otra entrada de historial.
      toast?.(`No se encontró el cliente #${id}. Te dejamos en la lista.`, 'warning');
      setModalCustomer(null);
      replaceHash('customers');
    }
  }, [toast]);

  useEffect(() => {
    if (!MICRO_MODE) return;
    if (microRouteId != null && microRouteId !== '') {
      // F5 / adelante / enlace pegado: abrir la ficha de la ruta si no está ya.
      if (String(modalCustomer?.id ?? '') !== String(microRouteId)) openDetailById(microRouteId);
    } else if (modalCustomer?.id) {
      setModalCustomer(null); // botón atrás: la ruta volvió a #customers → cerrar
    }
    // Reacciona SOLO al id de la ruta; modalCustomer se lee puntualmente
    // (el modal "Nuevo cliente" —sin id— nunca se cierra por ruta).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [microRouteId, openDetailById]);

  // Stats
  const total   = summary.total ?? customers.length;
  const active  = summary.active ?? customers.filter(c => c.status === 'activo').length;
  const withDoc = summary.with_doc ?? customers.filter(c => c.customer_document).length;
  const now     = new Date();
  const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
  const newThisMonth = summary.new_this_month ?? customers.filter(c => c.created_at && c.created_at.slice(0, 10) >= thisMonthStart).length;

  const docTypeLabel = (type) => DOC_TYPES.find(d => d.value === type)?.label || (type || '—');

  const handleImportFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch('/customers/import', { method: 'POST', body: fd });
      toast(`Importados: ${res.imported}, omitidos: ${res.skipped} de ${res.total}.`, res.skipped > 0 ? 'warning' : 'success');
      if (res.errors?.length) {
        console.warn('Errores de importación de clientes:', res.errors);
      }
      setPage(1);
      setReloadTick((tick) => tick + 1);
    } catch (e2) {
      toast(e2?.message || 'No se pudo importar el archivo.', 'error');
    } finally {
      setImporting(false);
    }
  };

  if (!planCan('gestion_clientes')) {
    return (
      <div style={{ padding: 32 }}>
        <PlanGate feature="gestion_clientes">
          <span />
        </PlanGate>
      </div>
    );
  }

  return (
    <div className={MICRO_MODE ? 'cust-micro' : undefined} style={{ padding: '24px 28px' }}>
      {MICRO_MODE && <style>{MICRO_CSS}</style>}
      {MICRO_MODE ? (
        /* Toolbar única: búsqueda + filtros + importar (icono) + CTA. El
           título/subtítulo (la barra y el breadcrumb ya dicen «Clientes») y
           los 4 tarjetones KPI se fusionan en la tira de la tabla, abajo. */
        <div className="cm-bar">
          <div className="cm-search">
            <MIcon name="search" size={14} />
            <input
              placeholder="Buscar por nombre, documento, email..."
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          <select value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(1); }}>
            <option value="">Todos los estados</option>
            <option value="activo">Activos</option>
            <option value="inactivo">Inactivos</option>
          </select>
          <select value={perPage} onChange={e => { setPerPage(Number(e.target.value)); setPage(1); }}>
            {[10, 20, 25, 50, 100].map(n => (
              <option key={n} value={n}>{n} / pág.</option>
            ))}
          </select>
          {can('customers:write') && (
            <>
              <label className="cm-import" title={importing ? 'Importando…' : 'Importar clientes (CSV/Excel)'} aria-label="Importar clientes">
                {importing ? '…' : <MIcon name="upload" size={15} />}
                <input type="file" accept=".csv,.xlsx,.xls" style={{ display: 'none' }} disabled={importing} onChange={handleImportFile} />
              </label>
              <button className="cm-new" onClick={() => setModalCustomer({})}>＋ Nuevo cliente</button>
            </>
          )}
        </div>
      ) : (
      <>
      {/* Fila única: buscador + filtro + cifras + acciones (el título ya vive
         en la cabecera global; los 4 tarjetones KPI se vuelven chips). */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <input
          style={{ ...inputStyle, flex: '1 1 180px', maxWidth: 300, height: 32, padding: '0 12px' }}
          placeholder="Buscar por nombre, documento, email..."
          value={search}
          onChange={e => { setSearch(e.target.value); setPage(1); }}
        />
        <select
          style={{ ...inputStyle, width: 'auto', height: 32, padding: '0 8px', fontSize: 12.5 }}
          value={statusFilter}
          onChange={e => { setStatusFilter(e.target.value); setPage(1); }}
        >
          <option value="">Todos los estados</option>
          <option value="activo">Activos</option>
          <option value="inactivo">Inactivos</option>
        </select>
        {[
          [total, 'clientes', 'inherit'],
          [active, 'activos', 'var(--success,#047857)'],
          [withDoc, 'con doc.', 'inherit'],
          [newThisMonth, 'nuevos este mes', 'var(--warning,#c2780a)'],
        ].map(([n, lbl, color]) => (
          <span key={lbl} style={{ border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)',
            borderRadius: 999, padding: '3px 10px', fontSize: 11.5, fontWeight: 600, color, whiteSpace: 'nowrap' }}>
            <b style={{ color: 'var(--text,#0f172a)', fontVariantNumeric: 'tabular-nums' }}>{n}</b> {lbl}
          </span>
        ))}
        <span style={{ flex: 1 }} />
        {can('customers:write') && (
          <>
            <label title={importing ? 'Importando…' : 'Importar clientes (CSV/Excel)'} style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, height: 32, padding: '0 12px',
              borderRadius: 9, border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)',
              color: 'var(--text-2,#334155)', fontWeight: 600, fontSize: 12,
              cursor: importing ? 'wait' : 'pointer', opacity: importing ? 0.6 : 1, whiteSpace: 'nowrap' }}>
              {importing ? 'Importando…' : '⬆ Importar'}
              <input type="file" accept=".csv,.xlsx,.xls" style={{ display: 'none' }} disabled={importing} onChange={handleImportFile} />
            </label>
            <button
              onClick={() => setModalCustomer({})}
              style={{ height: 32, padding: '0 13px', borderRadius: 9, border: '1.5px solid var(--primary,#067a6f)',
                background: 'var(--primary,#067a6f)', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}
            >
              + Nuevo cliente
            </button>
          </>
        )}
      </div>
      </>
      )}

      {/* Table */}
      <div className={MICRO_MODE ? 'cm-card' : undefined} style={{ background: 'var(--panel, #fff)', border: '1px solid var(--line, #e5e7eb)', borderRadius: 12, overflow: 'hidden' }}>
        {MICRO_MODE && (
          /* Los 4 KPI del modo normal, fusionados en una tira hairline (el
             total no se repite en grande: la paginación ya lo muestra). */
          <div className="cm-stats">
            <span><b>{total}</b> clientes</span><i />
            <span><b className="ok">{active}</b> activos</span><i />
            <span><b>{withDoc}</b> con documento</span><i />
            <span><b className="warn">{newThisMonth}</b> nuevos este mes</span>
          </div>
        )}
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted, #6b7280)' }}>Cargando clientes...</div>
        ) : customers.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted, #6b7280)' }}>
            {search || statusFilter ? 'Sin resultados para la búsqueda.' : 'No hay clientes registrados aún.'}
          </div>
        ) : (
          <div style={{ overflow: 'auto', maxHeight: 'max(340px, calc(100vh - 248px))' }}>
            {MICRO_MODE ? (
              /* Columnas fusionadas: Tipo doc + N° → Documento · Celular +
                 Email → Contacto · Compras + Total gastado → Compras (n · S/)
                 · Estado → punto en la fila + fila atenuada. Acciones = iconos
                 con tooltip (mismos handlers que los botones de texto). */
              <table className="cm-table">
                <thead>
                  <tr>
                    <th>Documento</th>
                    <th>Cliente</th>
                    <th>Contacto</th>
                    <th>F. Nac.</th>
                    <th className="cm-num">Compras</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {customers.map((c, i) => (
                    <tr key={c.id || i} className={c.status === 'activo' ? undefined : 'cm-offrow'}>
                      <td className="cm-doccell">
                        <span className={`cm-doctype${c.document_type === 'ruc' ? ' ruc' : (c.document_type === 'dni' ? '' : ' other')}`}>{docTypeLabel(c.document_type)}</span>
                        <span className="cm-docnum">{c.customer_document || '—'}</span>
                      </td>
                      <td className="cm-name">
                        <span className={`cm-dot${c.status === 'activo' ? '' : ' off'}`} title={c.status === 'activo' ? 'Activo' : 'Inactivo'} />
                        {c.customer_name || '—'}
                      </td>
                      <td className="cm-contact">{[c.phone, c.email].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="cm-birth">{formatDate(c.birth_date)}</td>
                      <td className="cm-buys"><small>{c.sales_count || 0} ·</small> <b>{formatCurrency(c.total_spent)}</b></td>
                      <td className="cm-rowacts">
                        <div>
                          {(canAccess('historia_clinica') || canAccess('hc_dia') || can('hc:leer') || can('hc:consultar')) && typeof navigate === 'function' && (
                            <button className="cm-ico" onClick={() => navigate('historia_clinica', { id: c.id })} title="Historia clínica del paciente" aria-label="Historia clínica">🩺</button>
                          )}
                          {can('customers:write') ? (
                            <>
                              <button className="cm-ico" onClick={() => openCustomer(c)} title="Editar" aria-label="Editar"><MIcon name="pencil" /></button>
                              <button
                                className={`cm-ico ${c.status === 'activo' ? 'warn' : 'ok'}`}
                                onClick={() => toggleStatus(c)}
                                title={c.status === 'activo' ? 'Dar de baja (no aparecerá en el POS, conserva historial)' : 'Reactivar cliente'}
                                aria-label={c.status === 'activo' ? 'Dar de baja' : 'Reactivar'}
                              ><MIcon name={c.status === 'activo' ? 'off' : 'undo'} /></button>
                              <button className="cm-ico danger" onClick={() => setDeleteTarget(c)} title="Eliminar definitivamente" aria-label="Eliminar definitivamente"><MIcon name="trash" /></button>
                            </>
                          ) : (
                            <button className="cm-ico" onClick={() => openCustomer(c)} title="Ver" aria-label="Ver"><MIcon name="eye" /></button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--surface, #f9fafb)', borderBottom: '1px solid var(--line, #e5e7eb)' }}>
                  {['Tipo doc', 'N° Documento', 'Nombre completo', 'Celular', 'Email', 'F. Nacimiento', 'Compras', 'Total gastado', 'Estado', 'Acciones'].map(h => (
                    <th key={h} style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 700, color: 'var(--muted, #6b7280)', whiteSpace: 'nowrap', fontSize: 12, position: 'sticky', top: 0, background: 'var(--surface, #f9fafb)', zIndex: 2, boxShadow: '0 1px 0 var(--line,#e5e7eb)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {customers.map((c, i) => (
                  <tr key={c.id || i} style={{ borderBottom: '1px solid var(--line, #e5e7eb)', transition: 'background 0.15s' }}
                    onMouseEnter={e => e.currentTarget.style.background = 'var(--surface, #f9fafb)'}
                    onMouseLeave={e => e.currentTarget.style.background = ''}
                  >
                    <td style={tdStyle}>{docTypeLabel(c.document_type)}</td>
                    <td style={tdStyle}><span style={{ fontFamily: 'monospace' }}>{c.customer_document || '—'}</span></td>
                    <td style={{ ...tdStyle, fontWeight: 600, color: 'var(--text, #111)' }}>{c.customer_name || '—'}</td>
                    <td style={tdStyle}>{c.phone || '—'}</td>
                    <td style={tdStyle}>{c.email || '—'}</td>
                    <td style={tdStyle}>{formatDate(c.birth_date)}</td>
                    <td style={{ ...tdStyle, textAlign: 'right' }}>{c.sales_count || 0}</td>
                    <td style={{ ...tdStyle, textAlign: 'right' }}>{formatCurrency(c.total_spent)}</td>
                    <td style={tdStyle}>
                      <span style={{
                        padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700,
                        background: c.status === 'activo' ? '#d1fae5' : '#fee2e2',
                        color:      c.status === 'activo' ? '#065f46' : '#991b1b',
                      }}>{c.status === 'activo' ? 'Activo' : 'Inactivo'}</span>
                    </td>
                    <td style={tdStyle}>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'nowrap' }}>
                        {(canAccess('historia_clinica') || canAccess('hc_dia') || can('hc:leer') || can('hc:consultar')) && typeof navigate === 'function' && (
                          <button onClick={() => navigate('historia_clinica', { id: c.id })} style={iconBtnStyle} title="Historia clínica del paciente" aria-label="Historia clínica">🩺</button>
                        )}
                        {can('customers:write') ? (
                          <>
                            <button
                              onClick={() => setModalCustomer(c)}
                              style={iconBtnStyle}
                              title="Editar" aria-label="Editar"
                            ><MIcon name="pencil" size={14} /></button>
                            <button
                              onClick={() => toggleStatus(c)}
                              style={{ ...iconBtnStyle, color: c.status === 'activo' ? '#b45309' : '#065f46', borderColor: c.status === 'activo' ? '#fde68a' : '#a7f3d0' }}
                              title={c.status === 'activo' ? 'Dar de baja (no aparecerá en el POS, conserva historial)' : 'Reactivar cliente'}
                              aria-label={c.status === 'activo' ? 'Dar de baja' : 'Reactivar'}
                            ><MIcon name={c.status === 'activo' ? 'off' : 'undo'} size={14} /></button>
                            <button
                              onClick={() => setDeleteTarget(c)}
                              style={{ ...iconBtnStyle, color: '#dc2626', borderColor: '#fecaca' }}
                              title="Eliminar definitivamente" aria-label="Eliminar definitivamente"
                            ><MIcon name="trash" size={14} /></button>
                          </>
                        ) : (
                          <button
                            onClick={() => setModalCustomer(c)}
                            style={iconBtnStyle}
                            title="Ver" aria-label="Ver"
                          ><MIcon name="eye" size={14} /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            )}
          </div>
        )}
        {!loading && (
          <div className={MICRO_MODE ? 'cm-pager' : undefined} style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            padding: '12px 16px',
            borderTop: '1px solid var(--line, #e5e7eb)',
            flexWrap: 'wrap',
          }}>
            <div style={{ color: 'var(--muted, #6b7280)', fontSize: 12 }}>
              {pagination.total > 0
                ? `Mostrando ${pagination.from || 0}-${pagination.to || 0} de ${pagination.total}`
                : '0 resultados'}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {!MICRO_MODE && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginRight: 8, fontSize: 12, color: 'var(--muted,#6b7280)' }}>
                  Filas
                  <select
                    style={{ ...inputStyle, width: 'auto', height: 28, padding: '0 6px', fontSize: 12 }}
                    value={perPage}
                    onChange={e => { setPerPage(Number(e.target.value)); setPage(1); }}
                  >
                    {[15, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}
                    <option value={2000}>Todos</option>
                  </select>
                </label>
              )}
              <button onClick={() => setPage(1)} disabled={page <= 1 || loading} style={pagerBtnStyle}>«</button>
              <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading} style={pagerBtnStyle}>‹</button>
              <span style={{ fontSize: 12, color: 'var(--text-2, #475569)', whiteSpace: 'nowrap' }}>
                Página {pagination.page || page} de {pagination.last_page || 1}
              </span>
              <button onClick={() => setPage((p) => Math.min(pagination.last_page || 1, p + 1))} disabled={page >= (pagination.last_page || 1) || loading} style={pagerBtnStyle}>›</button>
              <button onClick={() => setPage(pagination.last_page || 1)} disabled={page >= (pagination.last_page || 1) || loading} style={pagerBtnStyle}>»</button>
            </div>
          </div>
        )}
      </div>

      {/* Create/Edit Modal */}
      {modalCustomer !== null && (
        <CustomerModal
          customer={modalCustomer.id ? modalCustomer : null}
          onClose={() => {
            setModalCustomer(null);
            // Micro: cerrar con la X vuelve al padre (#customers) REEMPLAZANDO
            // la entrada actual — el historial no acumula la ficha cerrada.
            if (MICRO_MODE && routeParams?.id != null) replaceHash('customers');
          }}
          onSaved={() => {
            setModalCustomer(null);
            if (MICRO_MODE && routeParams?.id != null) replaceHash('customers');
            load();
          }}
          toast={toast}
          can={can}
        />
      )}

      {/* Delete Confirm */}
      {deleteTarget && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)',
          zIndex: 1001, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        }}>
          <div className={MICRO_MODE ? 'cm-confirm' : undefined} style={{
            background: 'var(--panel, #fff)', borderRadius: 14, padding: '28px 28px 24px',
            maxWidth: 400, width: '100%', boxShadow: '0 8px 40px rgba(0,0,0,0.18)',
          }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 17, fontWeight: 700 }}>Confirmar eliminación</h3>
            <p style={{ margin: '0 0 20px', color: 'var(--muted, #6b7280)', fontSize: 14 }}>
              ¿Eliminar a <strong>{deleteTarget.customer_name}</strong>? Esta acción no se puede deshacer.
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setDeleteTarget(null)} style={{ padding: '8px 20px', borderRadius: 8, border: '1px solid var(--line, #e5e7eb)', background: 'transparent', cursor: 'pointer', fontWeight: 600 }}>
                Cancelar
              </button>
              <button
                onClick={handleDelete}
                disabled={deleting}
                style={{ padding: '8px 20px', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', fontWeight: 700, cursor: 'pointer', opacity: deleting ? 0.7 : 1 }}
              >
                {deleting ? 'Eliminando...' : 'Eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const tdStyle = { padding: '10px 12px', color: 'var(--text, #374151)', verticalAlign: 'middle' };
const iconBtnStyle = {
  width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  borderRadius: 7, border: '1px solid var(--line, #e5e7eb)', background: 'transparent',
  cursor: 'pointer', color: 'var(--text-2, #475569)', flex: 'none',
};
const actionBtnStyle = {
  padding: '4px 12px', borderRadius: 6, border: '1px solid var(--line, #e5e7eb)',
  background: 'transparent', cursor: 'pointer', fontSize: 12, fontWeight: 600,
  color: 'var(--text, #374151)',
};
const pagerBtnStyle = {
  padding: '4px 10px',
  borderRadius: 6,
  border: '1px solid var(--line, #e5e7eb)',
  background: 'var(--surface, #fff)',
  cursor: 'pointer',
  fontSize: 12,
  fontWeight: 700,
  color: 'var(--text, #374151)',
};
