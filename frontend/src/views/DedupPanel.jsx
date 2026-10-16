import React, { useCallback, useEffect, useState } from 'react';
import { Button, money } from '../core/shared.jsx';
import { Metric, MetricRow, num } from '../components/microapps/kit.jsx';
import { fetchDuplicates, mergeDuplicates } from '../services/equivalenciasService.js';

// Panel "Duplicados" de la app Equivalencias. Detecta grupos de productos con
// el mismo nombre, muestra las referencias de cada uno (ventas/lotes) y fusiona:
// repunta todo al superviviente y BORRA los duplicados (que quedan sin refs).
export function DedupPanel({ toast }) {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [chosen, setChosen] = useState({});     // groupKey -> survivor id
  const [busy, setBusy] = useState(null);       // groupKey en fusión

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetchDuplicates();
      setData(r);
      const pick = {};
      (r.groups || []).forEach((g) => { pick[g.key] = g.canonical_id; });
      setChosen(pick);
    } catch (e) {
      toast(e.message || 'No se pudieron cargar los duplicados.', 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const merge = async (g) => {
    const survivor = chosen[g.key];
    const dups = g.members.filter((m) => m.id !== survivor).map((m) => m.id);
    if (!dups.length) return;
    const totalRefs = g.members.filter((m) => m.id !== survivor).reduce((s, m) => s + m.referencias, 0);
    if (!window.confirm(
      `Fusionar ${dups.length} duplicado(s) en «${g.name}» hacia el producto #${survivor}.\n\n` +
      `Se moverán sus ventas y lotes al superviviente y los ${dups.length} registros duplicados se ` +
      `ELIMINARÁN (${totalRefs} referencia(s) se conservan en el superviviente). Esta acción no se deshace. ¿Continuar?`
    )) return;
    setBusy(g.key);
    try {
      const r = await mergeDuplicates(survivor, dups);
      toast(r.message || 'Fusionado.', 'success');
      await load();
    } catch (e) {
      toast(e.message || 'No se pudo fusionar.', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const groups = data?.groups || [];

  return (
    <div className="eq-dedup">
      <style>{DEDUP_CSS}</style>

      <MetricRow>
        <Metric label="Grupos duplicados" value={num(data?.total_grupos)} />
        <Metric label="Registros sobrantes" value={num(data?.total_sobrantes)} tone="var(--warning)" />
      </MetricRow>

      <p className="eq-dedup-help">
        Mismo nombre = mismo producto repetido. Elige el <b>superviviente</b> (se propone el que tiene más ventas/lotes);
        al fusionar, sus ventas y lotes se mueven ahí y los otros se eliminan. Nada del historial se pierde.
      </p>

      <div className="eq-dedup-actions">
        <Button size="sm" onClick={load} disabled={loading}>{loading ? 'Cargando…' : '↻ Actualizar'}</Button>
      </div>

      {loading ? <p className="muted" style={{ padding: '20px 0' }}>Cargando…</p> : groups.length === 0 ? (
        <p className="muted" style={{ padding: '20px 0' }}>No hay productos duplicados por nombre. 🎉</p>
      ) : groups.map((g) => {
        const survivor = chosen[g.key];
        const dupCount = g.members.length - 1;
        return (
          <div key={g.key} className="eq-dupgroup">
            <div className="eq-dupgroup-head">
              <div className="eq-dupgroup-name">{g.name}<span className="badge">{g.members.length} registros</span></div>
              <Button size="sm" variant="primary" onClick={() => merge(g)} disabled={busy === g.key || !survivor}>
                {busy === g.key ? 'Fusionando…' : `Fusionar ${dupCount} → #${survivor}`}
              </Button>
            </div>
            <div className="eq-dupwrap">
              <table className="eq-duptable">
                <thead><tr>
                  <th className="c-pick">Queda</th>
                  <th>#</th><th>Concentración</th><th>Forma</th><th>Principio</th>
                  <th className="r">Precio</th><th className="r">Stock</th>
                  <th className="r">Ventas</th><th className="r">Lotes</th>
                </tr></thead>
                <tbody>
                  {g.members.map((m) => (
                    <tr key={m.id} className={m.id === survivor ? 'keep' : 'drop'}>
                      <td className="c-pick">
                        <input type="radio" name={`sv-${g.key}`} checked={m.id === survivor}
                          onChange={() => setChosen((p) => ({ ...p, [g.key]: m.id }))} />
                      </td>
                      <td className="mono">{m.id}</td>
                      <td>{m.concentracion || '—'}</td>
                      <td>{m.forma || '—'}</td>
                      <td>{m.principio || <span className="warn">—</span>}</td>
                      <td className="r mono">{money(m.price)}</td>
                      <td className="r mono">{m.stock}</td>
                      <td className="r mono">{m.ventas}</td>
                      <td className="r mono">{m.lotes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}

      <div className="eq-dedup-note">
        Criterio actual: <b>nombre exacto</b> dentro de tu empresa. La fusión mueve todas las referencias
        (ventas, lotes, compras, movimientos) al superviviente, verifica que el duplicado quede sin referencias
        y recién ahí lo elimina. Solo administrador o químico farmacéutico puede fusionar.
      </div>
    </div>
  );
}

const DEDUP_CSS = `
.eq-dedup-help { font-size: 12px; color: var(--muted, #888); margin: 12px 0 0; line-height: 1.5; }
.eq-dedup-actions { display: flex; justify-content: flex-end; margin: 8px 0 12px; }
.eq-dupgroup { border: 1px solid var(--line); border-radius: 12px; margin-bottom: 14px; overflow: hidden; }
.eq-dupgroup-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 11px 14px; background: color-mix(in srgb, var(--line) 22%, transparent); flex-wrap: wrap; }
.eq-dupgroup-name { font-weight: 700; font-size: 13.5px; display: flex; align-items: center; gap: 8px; }
.eq-dupgroup-name .badge { font-size: 10.5px; font-weight: 700; color: var(--muted, #888); background: var(--bg); border: 1px solid var(--line); border-radius: 999px; padding: 1px 8px; }
.eq-dupwrap { overflow-x: auto; }
.eq-duptable { width: 100%; border-collapse: collapse; font-size: 12px; }
.eq-duptable thead th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted, #888); padding: 7px 10px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.eq-duptable th.r, .eq-duptable td.r { text-align: right; }
.eq-duptable th.c-pick, .eq-duptable td.c-pick { text-align: center; width: 48px; }
.eq-duptable td { padding: 7px 10px; border-bottom: 1px solid color-mix(in srgb, var(--line) 50%, transparent); }
.eq-duptable tbody tr:last-child td { border-bottom: 0; }
.eq-duptable tr.keep { background: color-mix(in srgb, var(--success) 12%, transparent); }
.eq-duptable tr.keep td:nth-child(2) { font-weight: 800; color: var(--success); }
.eq-duptable tr.drop { opacity: .82; }
.eq-duptable .mono { font-variant-numeric: tabular-nums; }
.eq-duptable .warn { color: var(--danger); }
.eq-dedup-note { margin-top: 8px; padding: 11px 13px; border: 1px solid var(--line); border-radius: 10px; background: color-mix(in srgb, var(--line) 20%, transparent); font-size: 11.5px; color: var(--muted, #888); line-height: 1.5; }
`;
