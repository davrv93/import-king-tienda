import React, { useCallback, useEffect, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { r2, cashEffect } from '../core/rechargeMath.js';

const { apiFetch, money, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Recargas — celular y punto Yape (módulo micro, fiel a Recargas.dc.html).
 *
 * Un solo formulario con segmentado Celular | Yape. El backend registra la
 * operación y, si el cajero tiene caja abierta, mete su movimiento de efectivo
 * en el turno (el cuadre lo incluye solo). Anular revierte el efectivo.
 *   celular / yape-depósito → entra amount + comisión
 *   yape-retiro             → sale  amount − comisión
 * ══════════════════════════════════════════════════════════════════════════ */

const OPERATORS = ['Movistar', 'Claro', 'Entel', 'Bitel'];
const QUICK = [5, 10, 20, 30];

const CSS = `
.rcg { display: flex; gap: 18px; align-items: flex-start; }
.rcg-col-form { flex: 1.15; min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.rcg-col-day { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }

.rcg-seg { display: flex; background: var(--panel-3); border: 1px solid var(--line); border-radius: 12px; padding: 3px; gap: 2px; }
.rcg-seg button { flex: 1; text-align: center; padding: 10px 0; border-radius: 9px; border: 0;
  background: transparent; font-family: inherit; font-size: 13px; font-weight: 650;
  color: var(--text-2); cursor: pointer; }
.rcg-seg button.on { background: var(--panel); box-shadow: var(--shadow-sm); font-weight: 750; color: var(--primary); }
.rcg-seg button.yape { color: #6d28d9; }
.rcg-seg button.yape.on { color: #6d28d9; }

.rcg-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 18px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; gap: 14px; }
.rcg-lab { font-size: 11px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }
.rcg-field { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.rcg-chips { display: flex; gap: 8px; flex-wrap: wrap; }
.rcg-chip { flex: 1; text-align: center; padding: 9px 0; border-radius: 10px; border: 1px solid var(--line);
  background: var(--panel); font-family: inherit; font-size: 12px; font-weight: 650; color: var(--text-2); cursor: pointer; }
.rcg-chip.on { border: 1.5px solid var(--primary); background: var(--primary-bg); font-weight: 750; color: var(--primary); }
.rcg-chip.dir { flex: 1; }
.rcg-chip.dir.out.on { border-color: #b45309; background: rgba(180,83,9,.08); color: #b45309; }
.rcg-row2 { display: flex; gap: 12px; }
.rcg-input { display: flex; align-items: center; gap: 8px; border: 1.5px solid var(--line-strong);
  border-radius: 11px; padding: 10px 14px; background: var(--panel-2); }
.rcg-input:focus-within { border-color: var(--primary); box-shadow: var(--focus); }
.rcg-input input { flex: 1; min-width: 0; border: 0; background: transparent; font: inherit;
  font-size: 15px; font-weight: 700; color: var(--text); outline: none; font-variant-numeric: tabular-nums; }
.rcg-input input::placeholder { color: var(--muted-2); font-weight: 500; }
.rcg-input.amount input { text-align: right; font-weight: 800; font-size: 16px; }
.rcg-quick { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.rcg-quick button { padding: 6px 14px; border-radius: 99px; border: 1px solid var(--line);
  background: var(--panel); font-family: inherit; font-size: 12px; font-weight: 700; color: var(--text-2); cursor: pointer; }
.rcg-quick button.on { border: 1.5px solid var(--primary); background: var(--primary-bg); color: var(--primary); font-weight: 750; }
.rcg-comm { margin-left: auto; display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--muted); }
.rcg-comm input { width: 72px; border: 1px solid var(--line); border-radius: 8px; padding: 5px 8px;
  font: inherit; font-size: 12.5px; font-weight: 700; text-align: right; background: var(--panel-2);
  color: var(--text); outline: none; }
.rcg-comm input:focus { border-color: var(--primary); }
.rcg-go { border: 0; border-radius: 12px; background: linear-gradient(135deg, var(--primary-2), var(--primary));
  color: #fff; font-family: inherit; font-size: 15px; font-weight: 800; padding: 15px 0;
  display: flex; align-items: center; justify-content: center; gap: 12px; cursor: pointer;
  box-shadow: 0 10px 26px -8px rgba(6, 122, 111, .55); }
.rcg-go:disabled { opacity: .55; cursor: not-allowed; box-shadow: none; }
.rcg-go small { font-size: 12.5px; font-weight: 700; opacity: .85; }
.rcg-go.out { background: linear-gradient(135deg, #d97706, #b45309); box-shadow: 0 10px 26px -8px rgba(180,83,9,.5); }

.rcg-nocash { background: var(--warning-bg); border: 1px solid var(--warning-border); color: var(--warning);
  border-radius: 10px; padding: 9px 14px; font-size: 12px; font-weight: 650; }

.rcg-stats { display: flex; gap: 12px; }
.rcg-stat { flex: 1; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 12px 14px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.rcg-stat small { font-size: 10.5px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }
.rcg-stat.yape small { color: #6d28d9; }
.rcg-stat strong { font-size: 17px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); }
.rcg-stat span { font-size: 11px; color: var(--muted); }
.rcg-stat.net { background: linear-gradient(135deg, #0e9384, #067a6f); border-color: rgba(255,255,255,.15); }
.rcg-stat.net small { color: #d7f7f1; }
.rcg-stat.net strong { color: #fff; }
.rcg-stat.net span { color: rgba(255,255,255,.8); }

.rcg-list { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; display: flex; flex-direction: column; }
.rcg-list-head { padding: 12px 16px; border-bottom: 1px solid var(--line); font-size: 12px;
  font-weight: 800; letter-spacing: .3px; color: var(--muted); }
.rcg-item { display: flex; align-items: center; gap: 12px; padding: 11px 16px; border-bottom: 1px solid var(--panel-3); }
.rcg-item.void { opacity: .55; }
.rcg-item.void .rcg-item-name, .rcg-item.void .rcg-item-amt { text-decoration: line-through; }
.rcg-ico { width: 30px; height: 30px; border-radius: 9px; background: var(--primary-bg);
  display: grid; place-items: center; font-size: 13px; flex: 0 0 auto; }
.rcg-ico.yape { background: rgba(109,40,217,.1); font-size: 11px; font-weight: 800; color: #6d28d9; }
.rcg-item-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.rcg-item-name { font-size: 12.5px; font-weight: 700; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rcg-item-meta { font-size: 11px; color: var(--muted); }
.rcg-item-meta.void { color: var(--danger); font-weight: 650; }
.rcg-item-amt { font-size: 13px; font-weight: 750; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rcg-item-amt.in { color: var(--success); }
.rcg-item-amt.out { color: var(--danger); }
.rcg-void { width: 28px; height: 28px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--panel); color: var(--danger); font-family: inherit; font-size: 12px; cursor: pointer; flex: 0 0 auto; }
.rcg-empty { padding: 30px 16px; text-align: center; color: var(--muted-2); font-size: 12.5px; }
.rcg-foot { padding: 10px 16px; background: var(--panel-2); font-size: 11px; color: var(--muted); }

@media (max-width: 960px) { .rcg { flex-direction: column; } .rcg-stats { flex-wrap: wrap; } }
`;

function fmtHora(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function RecargasView({ toast, cashSession, setCashSession, currentUser }) {
  const { dialog, dialogEl } = useDialog();
  const [kind, setKind] = useState('celular');       // 'celular' | 'yape'
  const [direction, setDirection] = useState('in');  // yape: 'in' deposita | 'out' retira
  const [operator, setOperator] = useState('Movistar');
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [commission, setCommission] = useState('');
  const [saving, setSaving] = useState(false);
  const [data, setData] = useState({ items: [], summary: null });

  const cashOpen = cashSession?.status === 'open';

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/recharges');
      setData({ items: Array.isArray(res?.items) ? res.items : [], summary: res?.summary || null });
    } catch { /* la vista sigue usable para registrar */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  const refreshCash = async () => {
    try {
      const c = await apiFetch('/cash/current');
      if (c?.status === 'open') {
        setCashSession?.({ ...c, openingAmount: c.opening_amount, openedAt: c.opened_at, openedBy: c.opened_by_name });
      }
    } catch { /* silencioso */ }
  };

  const monto = r2(amount);
  const comm = r2(commission);
  const efecto = cashEffect(kind, direction, monto, comm);
  const esRetiro = kind === 'yape' && direction === 'out';

  const registrar = async () => {
    if (saving) return;
    if (!(monto > 0)) { toast('Ingresa el monto de la operación.', 'warning'); return; }
    if (esRetiro && comm > monto) { toast('La comisión no puede superar el monto del retiro.', 'warning'); return; }
    setSaving(true);
    try {
      const res = await apiFetch('/recharges', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          direction: kind === 'yape' ? direction : 'in',
          operator: kind === 'celular' ? operator : null,
          phone: phone.trim() || null,
          amount: monto,
          commission: comm,
        }),
      });
      toast(res?.in_cash_session
        ? `✓ Registrada · ${efecto >= 0 ? 'entró' : 'salió'} ${money(Math.abs(efecto))} de caja`
        : '✓ Registrada (sin caja abierta: no entró al cuadre)');
      setAmount(''); setPhone(''); setCommission('');
      await Promise.all([load(), refreshCash()]);
    } catch (err) {
      toast(err.message || 'No se pudo registrar la operación.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const anular = async (row) => {
    const rowEfecto = cashEffect(row.kind, row.direction, row.amount, row.commission);
    const motivo = await dialog.prompt({
      title: 'Anular operación',
      label: `Motivo (se revierte ${money(Math.abs(rowEfecto))} de la caja)`,
      placeholder: 'Ej. error de digitación',
    });
    if (motivo === null) return;
    try {
      const res = await apiFetch(`/recharges/${row.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: motivo || 'Anulación' }),
      });
      toast(res?.cash_reverted ? '✓ Anulada · efectivo revertido en caja' : '✓ Anulada (sin caja abierta: revisa el cuadre a mano)');
      await Promise.all([load(), refreshCash()]);
    } catch (err) {
      toast(err.message || 'No se pudo anular.', 'warning');
    }
  };

  const s = data.summary;

  return (
    <div>
      <style>{CSS}</style>
      {dialogEl}
      <div className="rcg">

        {/* ── Registro ── */}
        <div className="rcg-col-form">
          <div className="rcg-seg" role="tablist" aria-label="Tipo de recarga">
            <button type="button" className={kind === 'celular' ? 'on' : ''} onClick={() => setKind('celular')}>📱 Recarga celular</button>
            <button type="button" className={`yape${kind === 'yape' ? ' on' : ''}`} onClick={() => setKind('yape')}>Yape</button>
          </div>

          <div className="rcg-card">
            {kind === 'celular' ? (
              <div className="rcg-field">
                <span className="rcg-lab">OPERADOR</span>
                <div className="rcg-chips">
                  {OPERATORS.map(op => (
                    <button key={op} type="button" className={`rcg-chip${operator === op ? ' on' : ''}`} onClick={() => setOperator(op)}>{op}</button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rcg-field">
                <span className="rcg-lab">DIRECCIÓN DEL EFECTIVO</span>
                <div className="rcg-chips">
                  <button type="button" className={`rcg-chip dir${direction === 'in' ? ' on' : ''}`} onClick={() => setDirection('in')}>Cliente deposita · entra efectivo</button>
                  <button type="button" className={`rcg-chip dir out${direction === 'out' ? ' on' : ''}`} onClick={() => setDirection('out')}>Cliente retira · sale efectivo</button>
                </div>
              </div>
            )}

            <div className="rcg-row2">
              <div className="rcg-field" style={{ flex: 1.3 }}>
                <span className="rcg-lab">CELULAR{kind === 'yape' ? ' (OPCIONAL)' : ''}</span>
                <div className="rcg-input">
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/[^\d ]/g, '').slice(0, 11))}
                    placeholder="987 654 321"
                    inputMode="numeric"
                    aria-label="Número de celular"
                  />
                </div>
              </div>
              <div className="rcg-field" style={{ flex: 1 }}>
                <span className="rcg-lab">MONTO S/</span>
                <div className="rcg-input amount">
                  <input
                    type="number" min="0" step="0.10" inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.00"
                    aria-label="Monto"
                  />
                </div>
              </div>
            </div>

            <div className="rcg-quick">
              {QUICK.map(q => (
                <button key={q} type="button" className={Number(amount) === q ? 'on' : ''} onClick={() => setAmount(String(q))}>S/ {q}</button>
              ))}
              <span className="rcg-comm">
                Comisión (opcional)
                <input
                  type="number" min="0" step="0.10" inputMode="decimal"
                  value={commission}
                  onChange={(e) => setCommission(e.target.value)}
                  placeholder="0.00"
                  aria-label="Comisión"
                />
              </span>
            </div>

            {!cashOpen && (
              <div className="rcg-nocash">Sin caja abierta: la operación se registra pero no entra al cuadre del turno.</div>
            )}

            <button type="button" className={`rcg-go${esRetiro ? ' out' : ''}`} onClick={registrar} disabled={saving || !(monto > 0)}>
              {saving ? 'Registrando…' : (esRetiro ? 'Registrar retiro' : 'Registrar recarga')}
              {monto > 0 && <small>{efecto >= 0 ? 'entra a caja' : 'sale de caja'} {money(Math.abs(efecto))}</small>}
            </button>
          </div>
        </div>

        {/* ── Día ── */}
        <div className="rcg-col-day">
          <div className="rcg-stats">
            <div className="rcg-stat">
              <small>HOY · CELULAR</small>
              <strong>{money(s?.celular_total || 0)}</strong>
              <span>{s?.celular_count || 0} recargas</span>
            </div>
            <div className="rcg-stat yape">
              <small>HOY · YAPE</small>
              <strong>{money(r2((s?.yape_in || 0) + (s?.yape_out || 0)))}</strong>
              <span>{s?.yape_in_count || 0} depósitos · {s?.yape_out_count || 0} retiros</span>
            </div>
            <div className="rcg-stat net">
              <small>EFECTO EN CAJA</small>
              <strong>{(s?.cash_net || 0) >= 0 ? '+ ' : '− '}{money(Math.abs(s?.cash_net || 0))}</strong>
              <span>incluye {money(s?.commission_total || 0)} de comisiones</span>
            </div>
          </div>

          <div className="rcg-list">
            <div className="rcg-list-head">ÚLTIMAS OPERACIONES</div>
            {data.items.length === 0 && (
              <div className="rcg-empty">Aún no hay recargas hoy.<br />Registra la primera con el formulario.</div>
            )}
            {data.items.map(row => {
              const anulada = row.status === 'anulada';
              const rEfecto = row.kind === 'yape' && row.direction === 'out'
                ? r2(-(Number(row.amount) - Number(row.commission)))
                : r2(Number(row.amount) + Number(row.commission));
              const nombre = row.kind === 'celular'
                ? `${row.operator || 'Celular'}${row.phone ? ' · ' + row.phone : ''}`
                : `${row.direction === 'out' ? 'Retiro' : 'Depósito'} Yape${row.phone ? ' · ' + row.phone : ''}`;
              return (
                <div key={row.id} className={`rcg-item${anulada ? ' void' : ''}`}>
                  <span className={`rcg-ico${row.kind === 'yape' ? ' yape' : ''}`}>{row.kind === 'yape' ? 'Y' : '📱'}</span>
                  <div className="rcg-item-info">
                    <span className="rcg-item-name">{nombre}</span>
                    {anulada ? (
                      <span className="rcg-item-meta void">Anulada · {row.reason || 'sin motivo'} · revertida de caja ✓</span>
                    ) : (
                      <span className="rcg-item-meta">
                        {fmtHora(row.created_at)} · {row.user_name || currentUser?.name || ''}
                        {Number(row.commission) > 0 ? ` · comisión ${money(row.commission)}` : ''}
                      </span>
                    )}
                  </div>
                  <span className={`rcg-item-amt ${rEfecto >= 0 ? 'in' : 'out'}`}>
                    {rEfecto >= 0 ? '+ ' : '− '}{money(Math.abs(rEfecto))}
                  </span>
                  {!anulada && (
                    <button type="button" className="rcg-void" onClick={() => anular(row)} title="Anular y revertir de caja">✕</button>
                  )}
                </div>
              );
            })}
            <div className="rcg-foot">
              Cada operación entra como movimiento de la <b>caja abierta</b> — el cuadre del turno ya la incluye.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
