import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { fetchExpiringCandidates, createExpiringCampaign } from '../services/promoService.js';

// Promociones de productos por vencer. Flujo: la TABLA (izquierda) sirve para
// decidir; el PANEL lateral sticky (derecha) sirve para actuar.
const nf = (n) => new Intl.NumberFormat('es-PE').format(Math.round((n || 0) * 10) / 10);
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fmtFecha = (iso) => { const d = new Date(String(iso).slice(0, 10) + 'T00:00:00'); return isNaN(d) ? iso : `${d.getDate()} ${MESES[d.getMonth()]} ${d.getFullYear()}`; };
const vLevel = (dias) => dias <= 30 ? { t: 'Urgente', c: 'crit' } : dias <= 60 ? { t: 'Próximo', c: 'warn' } : { t: 'Vigente', c: 'ok' };
const QUICK = [10, 15, 20, 30];

export function ExpiringPromosView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState({});          // { product_id: descuento }
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [editingMsg, setEditingMsg] = useState(false);
  const [msg, setMsg] = useState('');
  const [preview, setPreview] = useState(false);
  const [q, setQ] = useState('');
  const [fDias, setFDias] = useState(90);
  const [fCat, setFCat] = useState('');
  const [bulk, setBulk] = useState(20);
  const [audiencia, setAudiencia] = useState('todos'); // 'todos' | 'frecuentes'

  const load = useCallback(async () => {
    setLoading(true); setResult(null); setEditingMsg(false);
    try {
      const d = await fetchExpiringCandidates(90);
      setData(d);
      const pre = {};
      (d.items || []).forEach((it) => { if (it.dias <= 30) pre[it.product_id] = it.descuento; });
      setSel(pre);
    } catch (e) { toast(e.message || 'No se pudieron cargar los productos.', 'warning'); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const items = data?.items || [];
  const fidelizados = data?.fidelizados ?? 0;
  const validUntilISO = useMemo(() => { const d = new Date(); d.setDate(d.getDate() + 15); return d.toISOString().slice(0, 10); }, []);

  const filtered = useMemo(() => items.filter((it) =>
    it.dias <= fDias
    && (!fCat || it.categoria === fCat)
    && (!q || it.producto.toLowerCase().includes(q.toLowerCase()))
  ), [items, fDias, fCat, q]);

  const chosen = useMemo(() => items.filter((it) => sel[it.product_id] != null), [items, sel]);
  const maxPct = chosen.length ? Math.max(...chosen.map((it) => sel[it.product_id])) : 0;

  const toggle = (it) => setSel((s) => { const n = { ...s }; if (n[it.product_id] != null) delete n[it.product_id]; else n[it.product_id] = it.descuento; return n; });
  const setPct = (id, v) => setSel((s) => (s[id] == null ? s : { ...s, [id]: Math.max(1, Math.min(90, Math.round(Number(v) || 0))) }));
  const quickSelect = (pred) => setSel((s) => { const n = { ...s }; filtered.filter(pred).forEach((it) => { if (n[it.product_id] == null) n[it.product_id] = it.descuento; }); return n; });
  const applyBulk = () => setSel((s) => { const n = { ...s }; Object.keys(n).forEach((id) => { n[id] = Math.max(1, Math.min(90, Math.round(Number(bulk) || 0))); }); return n; });
  const clearSel = () => setSel({});

  const previewMsg = useMemo(() => {
    if (!chosen.length) return '';
    const blocks = chosen.map((it) => {
      const pct = sel[it.product_id]; const promo = it.precio * (1 - pct / 100);
      return `*${it.producto}*\nAntes: S/ ${it.precio.toFixed(2)}\nAhora: S/ ${promo.toFixed(2)}   (-${pct}%)`;
    });
    const excl = audiencia === 'frecuentes' ? '✨ Exclusivo para clientes frecuentes.\n\n' : '';
    return `🎉 *Oferta especial en tu botica*\n\n${excl}${blocks.join('\n\n')}\n\n📅 Disponible hasta el ${fmtFecha(validUntilISO)} o hasta agotar stock.\n¡Te esperamos!`;
  }, [chosen, sel, validUntilISO, audiencia]);

  const crear = async () => {
    if (!chosen.length) return toast('Elige al menos un producto.', 'warning');
    setSaving(true);
    try {
      const payload = { audiencia, items: chosen.map((it) => ({ product_id: it.product_id, descuento: sel[it.product_id] })) };
      const r = await createExpiringCampaign(payload);
      setResult(r); setMsg(r.mensaje || ''); setEditingMsg(false); setPreview(false);
      const nProm = (r.promos || []).length;
      toast(`${nProm > 1 ? nProm + ' promociones creadas' : 'Promoción creada'} para clientes fidelizados.`, 'success');
    } catch (e) { toast(e.message || 'No se pudo crear la promoción.', 'error'); }
    finally { setSaving(false); }
  };

  const copiar = async () => { try { await navigator.clipboard.writeText(msg); toast('Mensaje copiado.', 'success'); } catch { toast('Copia el mensaje manualmente.', 'warning'); } };
  const waLink = `https://wa.me/?text=${encodeURIComponent(msg || previewMsg)}`;
  const gestionarClientes = () => { try { navigate && navigate('customers'); } catch { /* noop */ } };

  return (
    <section className="panel span-12 xprom">
      <style>{CSS}</style>

      {/* Descripción + barra resumen compacta (el título ya está en el breadcrumb) */}
      <div className="xp-head">
        <p className="xp-lead">Reduce mermas ofreciendo productos próximos a vencer a tus clientes frecuentes.</p>
        <Button size="sm" onClick={load} disabled={loading}>{loading ? 'Cargando…' : 'Actualizar'}</Button>
      </div>
      <div className="xp-bar">
        <span><b>{items.length}</b> por vencer</span><i>·</i>
        <span><b>{chosen.length}</b> seleccionado{chosen.length === 1 ? '' : 's'}</span><i>·</i>
        <span className={audiencia === 'frecuentes' && fidelizados === 0 ? 'warn' : ''}>
          {audiencia === 'todos'
            ? 'para todos los clientes'
            : <>{fidelizados === 0 ? '⚠ ' : ''}<b>{fidelizados}</b> cliente{fidelizados === 1 ? '' : 's'} frecuente{fidelizados === 1 ? '' : 's'}</>}
        </span>
      </div>

      {loading ? <p className="muted" style={{ padding: 20 }}>Cargando…</p> : (
        <div className="xp-grid">
          {/* ── IZQUIERDA: decidir ── */}
          <div className="xp-left">
            <div className="xp-tools">
              <input className="xp-search" placeholder="Buscar producto…" value={q} onChange={(e) => setQ(e.target.value)} />
              <select value={fDias} onChange={(e) => setFDias(Number(e.target.value))}>
                <option value={90}>Vence en ≤ 90 días</option>
                <option value={60}>≤ 60 días</option>
                <option value={30}>≤ 30 días</option>
                <option value={15}>≤ 15 días</option>
              </select>
              <select value={fCat} onChange={(e) => setFCat(e.target.value)}>
                <option value="">Todas las categorías</option>
                {(data?.categorias || []).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="xp-quick">
              <span className="lbl">Seleccionar rápido:</span>
              <button type="button" onClick={() => quickSelect((it) => it.dias <= 15)}>≤ 15 días</button>
              <button type="button" onClick={() => quickSelect((it) => it.dias <= 30)}>≤ 30 días</button>
              <span className="sep" />
              <span className="lbl">A los seleccionados:</span>
              <input type="number" min="1" max="90" value={bulk} onChange={(e) => setBulk(e.target.value)} className="bulk" />%
              <button type="button" onClick={applyBulk} disabled={!chosen.length}>Aplicar</button>
              {chosen.length > 0 && <button type="button" className="clear" onClick={clearSel}>Limpiar ({chosen.length})</button>}
            </div>

            <div className="xp-tbl">
              <table>
                <thead><tr><th></th><th>Producto</th><th>Vence</th><th className="r">Stock</th><th className="r">Precio</th><th>Descuento</th><th className="r">Precio promo</th></tr></thead>
                <tbody>
                  {filtered.map((it) => {
                    const on = sel[it.product_id] != null;
                    const pct = on ? sel[it.product_id] : it.descuento;
                    const pp = it.precio * (1 - pct / 100);
                    const lv = vLevel(it.dias);
                    return (
                      <tr key={it.product_id} className={on ? 'on' : ''}>
                        <td><input type="checkbox" checked={on} onChange={() => toggle(it)} /></td>
                        <td className="nm">{it.producto}<div className="cat muted">{it.categoria}</div></td>
                        <td className="venc">
                          <div className="v1">Vence en {it.dias <= 0 ? '—' : `${it.dias} día${it.dias === 1 ? '' : 's'}`}</div>
                          <div className="v2"><span className={`chip ${lv.c}`}>{lv.t}</span> {fmtFecha(it.vence)}</div>
                        </td>
                        <td className="r">{nf(it.stock)}</td>
                        <td className="r">{money(it.precio)}</td>
                        <td className="desc">
                          {on ? (
                            <div className="desc-edit">
                              <div className="pills">{QUICK.map((p) => <button key={p} type="button" className={pct === p ? 'act' : ''} onClick={() => setPct(it.product_id, p)}>{p}%</button>)}</div>
                              <div className="cust"><input type="number" min="1" max="90" value={pct} onChange={(e) => setPct(it.product_id, e.target.value)} />%</div>
                            </div>
                          ) : <span className="muted">{it.descuento}% sug.</span>}
                        </td>
                        <td className="r promo">
                          <b>{money(pp)}</b>
                          {on && <div className="ahorro muted">ahorra {money(it.precio - pp)}</div>}
                        </td>
                      </tr>
                    );
                  })}
                  {!filtered.length && <tr><td colSpan={7} className="muted" style={{ padding: 18 }}>{items.length ? 'Ningún producto con esos filtros.' : 'No hay productos por vencer en 90 días. 🎉'}</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          {/* ── DERECHA: actuar (sticky) ── */}
          <aside className="xp-panel">
            {!result ? (
              <div className="xp-card">
                <div className="xp-card-t">Resumen de promoción</div>
                <div className="xp-row"><span>Productos</span><b>{chosen.length}</b></div>
                <div className="xp-row"><span>Descuento máx.</span><b>{maxPct ? `Hasta ${maxPct}%` : '—'}</b></div>
                <div className="xp-row"><span>Vigencia</span><b>15 días</b></div>
                <div className="xp-aud">
                  <div className="xp-aud-t">Audiencia</div>
                  <div className="xp-seg" role="tablist">
                    <button type="button" className={audiencia === 'todos' ? 'act' : ''} onClick={() => setAudiencia('todos')}>Todos los clientes</button>
                    <button type="button" className={audiencia === 'frecuentes' ? 'act' : ''} onClick={() => setAudiencia('frecuentes')}>Solo frecuentes</button>
                  </div>
                  {audiencia === 'todos' ? (
                    <div className="xp-aud-ok">Cualquier cliente podrá aprovecharla en el punto de venta.</div>
                  ) : fidelizados === 0 ? (
                    <>
                      <div className="xp-warn">⚠ No tienes clientes frecuentes marcados aún.</div>
                      <div className="muted xp-aud-note">Puedes crearla ahora. Quienes marques como frecuentes podrán acceder mientras siga vigente.</div>
                      <button type="button" className="xp-link" onClick={gestionarClientes}>Gestionar clientes →</button>
                    </>
                  ) : <div className="xp-aud-ok"><b>{fidelizados}</b> clientes frecuentes recibirán la oferta.</div>}
                </div>
                <div className="xp-note muted">Cada producto conserva el descuento que le pongas. La campaña se anuncia como “Hasta {maxPct || 0}%”.</div>
                <div className="xp-cta">
                  <Button size="sm" onClick={() => setPreview(true)} disabled={!chosen.length}>Vista previa</Button>
                  <Button variant="primary" onClick={crear} disabled={saving || !chosen.length}>{saving ? 'Creando…' : 'Crear promoción'}</Button>
                </div>
              </div>
            ) : (
              <div className="xp-card done">
                <div className="xp-done-t">✓ {(result.promos || []).length > 1 ? 'Promociones creadas' : 'Promoción creada'}</div>
                <div className="xp-meta">
                  Código <b>{result.primary_code}</b>
                  <button type="button" className="mini" onClick={() => { navigator.clipboard?.writeText(result.primary_code); toast('Código copiado.', 'success'); }}>📋</button>
                </div>
                <div className="xp-done-sub">{result.productos} producto{result.productos === 1 ? '' : 's'} · Hasta {result.max_pct}% · {result.audiencia === 'frecuentes' ? 'clientes frecuentes' : 'todos los clientes'} · vigente hasta {fmtFecha(result.valid_until)}</div>

                <div className="xp-msg-lbl">Mensaje para compartir {!editingMsg && <button type="button" className="mini-lnk" onClick={() => setEditingMsg(true)}>Editar</button>}</div>
                {editingMsg
                  ? <textarea value={msg} onChange={(e) => setMsg(e.target.value)} rows={Math.min(14, (msg.match(/\n/g) || []).length + 2)} />
                  : <div className="xp-msg-card">{msg}</div>}

                <a className="xp-wa" href={waLink} target="_blank" rel="noopener noreferrer">Compartir por WhatsApp</a>
                <Button size="sm" onClick={copiar}>Copiar mensaje</Button>
                <div className="xp-done-links">
                  <button type="button" onClick={() => { setResult(null); setSel({}); }}>Crear otra promoción</button>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Modal vista previa */}
      {preview && (
        <div className="xp-modal" onClick={() => setPreview(false)}>
          <div className="xp-modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="xp-modal-h">Vista previa del mensaje<button type="button" onClick={() => setPreview(false)}>✕</button></div>
            <div className="xp-msg-card">{previewMsg}</div>
            <p className="muted" style={{ fontSize: 12, margin: '10px 0 0' }}>Se creará como “Hasta {maxPct}%”, solo para clientes fidelizados. Al crear, el nombre de tu botica se completa automáticamente.</p>
            <div className="xp-modal-cta">
              <Button size="sm" onClick={() => setPreview(false)}>Cerrar</Button>
              <Button variant="primary" onClick={() => { setPreview(false); crear(); }} disabled={saving}>Crear promoción</Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

const CSS = `
.xprom .xp-head { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; }
.xprom .xp-lead { margin:0; font-size:13.5px; color:var(--ink-soft,var(--text)); max-width:640px; }
.xprom .xp-bar { display:flex; align-items:center; gap:10px; font-size:13px; color:var(--muted,#8b95a1); margin:12px 0 16px; flex-wrap:wrap; }
.xprom .xp-bar b { color:var(--text); font-variant-numeric:tabular-nums; } .xprom .xp-bar i { opacity:.4; } .xprom .xp-bar .warn { color:#c2410c; }
.xprom .xp-grid { display:grid; grid-template-columns:1fr 320px; gap:16px; align-items:start; }
.xprom .xp-left { min-width:0; }

.xprom .xp-tools { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:10px; }
.xprom .xp-tools input, .xprom .xp-tools select { padding:7px 10px; border:1px solid var(--line); border-radius:9px; background:var(--bg); color:var(--text); font-size:13px; }
.xprom .xp-search { flex:1 1 240px; min-width:150px; }
.xprom .xp-tools select { flex:0 1 190px; }
.xprom .xp-quick { display:flex; align-items:center; gap:7px; flex-wrap:wrap; font-size:12px; margin-bottom:12px; color:var(--muted,#8b95a1); }
.xprom .xp-quick .lbl { font-weight:600; } .xprom .xp-quick .sep { width:1px; height:16px; background:var(--line); margin:0 3px; }
.xprom .xp-quick button { border:1px solid var(--line); background:var(--bg); border-radius:99px; padding:3px 10px; font-size:12px; cursor:pointer; color:var(--text); }
.xprom .xp-quick button:hover { border-color:var(--primary,#2563eb); color:var(--primary,#2563eb); }
.xprom .xp-quick button.clear { color:#c2410c; border-color:transparent; } .xprom .xp-quick .bulk { width:58px; text-align:right; padding:3px 8px; border:1px solid var(--line); border-radius:7px; background:var(--bg); color:var(--text); }

.xprom .xp-tbl { overflow-x:auto; border:1px solid var(--line); border-radius:12px; background:var(--panel,var(--bg)); }
.xprom .xp-tbl table { width:100%; border-collapse:collapse; font-size:12.5px; min-width:620px; }
.xprom .xp-tbl th { text-align:left; font-size:10.5px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted,#8b95a1); padding:9px 10px; border-bottom:1px solid var(--line); font-weight:600; }
.xprom .xp-tbl th.r, .xprom .xp-tbl td.r { text-align:right; }
.xprom .xp-tbl td { padding:9px 10px; border-bottom:1px solid var(--line-soft,rgba(140,150,160,.14)); vertical-align:middle; }
.xprom .xp-tbl tr:last-child td { border-bottom:none; }
.xprom .xp-tbl tr.on { background:rgba(37,99,235,.05); }
.xprom .xp-tbl td.nm { font-weight:600; } .xprom .xp-tbl .cat { font-size:10.5px; font-weight:400; margin-top:1px; }
.xprom .venc .v1 { font-weight:600; } .xprom .venc .v2 { font-size:11px; color:var(--muted,#8b95a1); margin-top:2px; }
.xprom .chip { font-size:10px; font-weight:700; padding:1px 7px; border-radius:99px; }
.xprom .chip.crit { background:rgba(220,38,38,.13); color:#dc2626; } .xprom .chip.warn { background:rgba(217,119,6,.14); color:#c2410c; } .xprom .chip.ok { background:rgba(107,114,128,.14); color:#6b7280; }
.xprom .desc-edit { display:flex; flex-direction:column; gap:4px; }
.xprom .desc-edit .pills { display:flex; gap:3px; } .xprom .desc-edit .pills button { border:1px solid var(--line); background:var(--bg); border-radius:6px; padding:1px 6px; font-size:11px; cursor:pointer; color:var(--muted,#8b95a1); }
.xprom .desc-edit .pills button.act { background:var(--primary,#2563eb); color:#fff; border-color:var(--primary,#2563eb); }
.xprom .desc-edit .cust input { width:54px; text-align:right; padding:2px 7px; border:1px solid var(--line); border-radius:6px; background:var(--bg); color:var(--text); font-size:11.5px; }
.xprom .promo b { font-variant-numeric:tabular-nums; } .xprom .promo .ahorro { font-size:10.5px; margin-top:1px; }

.xprom .xp-panel { position:sticky; top:12px; }
.xprom .xp-card { border:1px solid var(--line); border-radius:14px; padding:16px; background:var(--panel,var(--bg)); }
.xprom .xp-card-t { font-size:11px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted,#8b95a1); font-weight:700; margin-bottom:12px; }
.xprom .xp-row { display:flex; justify-content:space-between; align-items:center; padding:7px 0; font-size:13px; border-bottom:1px solid var(--line-soft,rgba(140,150,160,.12)); }
.xprom .xp-row b { font-variant-numeric:tabular-nums; }
.xprom .xp-aud { margin:12px 0; padding:12px; border-radius:11px; background:rgba(140,150,160,.06); }
.xprom .xp-aud-t { font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted,#8b95a1); font-weight:600; margin-bottom:8px; }
.xprom .xp-seg { display:flex; margin-bottom:10px; border:1px solid var(--line); border-radius:9px; overflow:hidden; }
.xprom .xp-seg button { flex:1; border:none; background:var(--bg); padding:7px 6px; font-size:12px; cursor:pointer; color:var(--muted,#8b95a1); }
.xprom .xp-seg button.act { background:var(--primary,#2563eb); color:#fff; font-weight:600; }
.xprom .xp-seg button + button { border-left:1px solid var(--line); }
.xprom .xp-warn { color:#c2410c; font-size:12.5px; font-weight:600; }
.xprom .xp-aud-note { font-size:11.5px; margin-top:5px; line-height:1.4; }
.xprom .xp-aud-ok { font-size:12.5px; } .xprom .xp-aud-ok b { color:var(--primary,#2563eb); }
.xprom .xp-link { background:none; border:none; color:var(--primary,#2563eb); font-size:12.5px; font-weight:600; cursor:pointer; padding:6px 0 0; }
.xprom .xp-note { font-size:11px; line-height:1.45; margin:8px 0 14px; }
.xprom .xp-cta { display:grid; gap:8px; } .xprom .xp-cta button { width:100%; }

.xprom .xp-card.done { border-color:#16a34a; background:rgba(22,163,74,.05); }
.xprom .xp-done-t { font-size:15px; font-weight:750; color:#15803d; }
.xprom .xp-meta { display:flex; align-items:center; gap:6px; font-size:12px; color:var(--muted,#8b95a1); margin-top:8px; }
.xprom .xp-meta b { color:var(--text); font-family:var(--mono,monospace); } .xprom .xp-meta .mini { border:none; background:none; cursor:pointer; font-size:12px; }
.xprom .xp-done-sub { font-size:12px; color:var(--muted,#8b95a1); margin:4px 0 14px; }
.xprom .xp-msg-lbl { font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted,#8b95a1); font-weight:600; margin-bottom:6px; display:flex; justify-content:space-between; align-items:center; }
.xprom .mini-lnk { background:none; border:none; color:var(--primary,#2563eb); font-size:11px; cursor:pointer; text-transform:none; letter-spacing:0; }
.xprom .xp-msg-card { white-space:pre-wrap; font-size:12.5px; line-height:1.5; background:var(--bg); border:1px solid var(--line); border-radius:11px; padding:12px; max-height:280px; overflow:auto; }
.xprom .xp-card.done textarea, .xprom .xp-modal-box textarea { width:100%; font-size:12.5px; line-height:1.5; border:1px solid var(--primary,#2563eb); border-radius:11px; padding:12px; background:var(--bg); color:var(--text); font-family:inherit; resize:vertical; }
.xprom .xp-wa { display:block; text-align:center; margin-top:12px; background:#25d366; color:#fff; font-weight:650; font-size:13.5px; text-decoration:none; border-radius:10px; padding:10px; }
.xprom .xp-wa:hover { background:#1fbb59; }
.xprom .xp-card.done > button { width:100%; margin-top:8px; }
.xprom .xp-done-links { margin-top:12px; text-align:center; } .xprom .xp-done-links button { background:none; border:none; color:var(--primary,#2563eb); font-size:12.5px; cursor:pointer; }

.xprom .xp-modal { position:fixed; inset:0; background:rgba(10,15,20,.55); display:grid; place-items:center; z-index:1000; padding:20px; }
.xprom .xp-modal-box { background:var(--panel,var(--bg)); border:1px solid var(--line); border-radius:16px; padding:18px; max-width:440px; width:100%; box-shadow:0 30px 80px -20px rgba(0,0,0,.5); }
.xprom .xp-modal-h { display:flex; justify-content:space-between; align-items:center; font-weight:700; font-size:14px; margin-bottom:12px; }
.xprom .xp-modal-h button { border:none; background:none; cursor:pointer; font-size:15px; color:var(--muted,#8b95a1); }
.xprom .xp-modal-cta { display:flex; gap:10px; justify-content:flex-end; margin-top:14px; }

@media (max-width:860px){ .xprom .xp-grid{ grid-template-columns:1fr; } .xprom .xp-panel{ position:static; } }
@media (max-width:560px){
  .xprom .xp-head { align-items:flex-start; }
  .xprom .xp-tools select, .xprom .xp-search { flex:1 1 100%; }
  .xprom .xp-quick { gap:6px; } .xprom .xp-quick .sep { display:none; }
  .xprom .xp-tbl table { min-width:540px; }
  .xprom .xp-modal { padding:12px; align-items:flex-end; } .xprom .xp-modal-box { max-width:none; }
}
`;
