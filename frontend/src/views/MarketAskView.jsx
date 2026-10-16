import React, { useRef, useState } from 'react';
import { apiFetch, asArray, Badge, Button, money, useToast } from '../core/shared.jsx';
import { MASCOTS } from '../components/Mascots.jsx';
import { getActiveVertical } from '../verticals/index.js';

const KipuMascot = MASCOTS.kipu?.Component || (() => <span>🦙</span>);

// Ejemplos por defecto (bodega/market). Cada rubro puede sobreescribirlos con
// su propio asistente (assistant.examples o assistant.quickReplies) — así el
// frigorífico pregunta por cortes/cámaras y no por Inca Kola.
const EXAMPLES = [
  '¿Tengo yogurt de fresa?',
  '¿Cuánta Inca Kola me queda?',
  '¿Qué pasa si subo la Coca-Cola a 7.50?',
  '¿Y si bajo el arroz a 24?',
];

/**
 * Pregúntale a Kipu — búsqueda de stock y simulador de precio en lenguaje
 * natural. POST /market/ask {query} → {type:'stock'|'price', ...}.
 */
export function MarketAskView({ toast: toastProp }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  // Asistente del rubro activo: nombre, mascota y ejemplos propios.
  const A = getActiveVertical().assistant || {};
  const NAME = A.name || 'Kipu';
  const Mascot = MASCOTS[A.mascotId || 'kipu']?.Component || KipuMascot;
  const EX = (() => {
    const fromV = (A.examples && A.examples.length)
      ? A.examples
      : (A.quickReplies || []).map(r => r.query).filter(Boolean);
    return (fromV.length ? fromV : EXAMPLES).slice(0, 4);
  })();
  const [q, setQ] = useState('');
  const [thread, setThread] = useState([]); // {role, text} | {role:'kipu', data}
  const [busy, setBusy] = useState(false);
  const endRef = useRef(null);

  const ask = async (text) => {
    const query = (text ?? q).trim();
    if (!query || busy) return;
    setThread(t => [...t, { role: 'me', text: query }]);
    setQ('');
    setBusy(true);
    try {
      const res = await apiFetch('/market/ask', { method: 'POST', body: JSON.stringify({ query }) });
      setThread(t => [...t, { role: 'kipu', data: res }]);
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
    } catch (err) {
      setThread(t => [...t, { role: 'kipu', data: { answer: `Ups, no pude responder: ${err.message}` } }]);
    } finally { setBusy(false); }
  };

  const StockCard = ({ data }) => (
    <div>
      <div style={{ marginBottom: 6 }}>{data.answer}</div>
      {asArray(data.items).length > 0 && (
        <table className="std-table">
          <thead><tr><th>Producto</th><th style={{ width: 70 }}>Stock</th><th style={{ width: 90 }}>Precio</th><th style={{ width: 100 }}>Ubicación</th></tr></thead>
          <tbody>
            {data.items.map((it, i) => (
              <tr key={i}>
                <td><strong>{it.name}</strong></td>
                <td>{it.low ? <Badge type="warning">{it.stock} u.</Badge> : `${it.stock} u.`}</td>
                <td>{money(it.price)}</td>
                <td>{it.location}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );

  const PriceCard = ({ data }) => {
    const s = data.sim;
    return (
      <div>
        <div style={{ marginBottom: 8 }}>{data.answer}</div>
        {s && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, maxWidth: 460 }}>
            {[
              ['Precio', `${money(s.old_price)} → ${money(s.new_price)}`, false],
              ['Margen unitario', `${money(s.old_margin)} → ${money(s.new_margin)}`, s.below_cost],
              ['Venta estimada', `${s.units_day}/día → ${s.new_units_day}/día`, false],
              ['Utilidad al día', `${money(s.old_profit_day)} → ${money(s.new_profit_day)}`, s.delta_profit_day < 0],
            ].map(([k, v, warn]) => (
              <div key={k} style={{ padding: '7px 10px', border: '1px solid var(--line)', borderRadius: 8 }}>
                <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>{k}</div>
                <div style={{ fontWeight: 700, fontSize: 13, color: warn ? 'var(--danger)' : 'inherit' }}>{v}</div>
              </div>
            ))}
          </div>
        )}
        <small className="muted" style={{ display: 'block', marginTop: 6 }}>Estimación con elasticidad típica de abarrotes; el resultado real depende de tu clientela.</small>
      </div>
    );
  };

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ background: 'rgba(179,18,46,.06)', borderRadius: 14, padding: 6 }}><Mascot size={48} /></div>
        <div>
          <h2 style={{ margin: 0 }}>Pregúntale a {NAME}</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>{A.tagline || 'Pregúntame por stock, vencimientos, reportes o un consejo — en tus palabras.'}</p>
        </div>
      </div>

      {/* Conversación */}
      <div style={{ margin: '14px 0', minHeight: 120, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {thread.length === 0 && (
          <div className="state-card info" style={{ fontSize: 13 }}>
            🦙 ¡Hola! Soy {NAME}. Pregúntame por ejemplo: <em>"{EX[0]}"</em> o <em>"{EX[2] || EX[1] || EX[0]}"</em>.
          </div>
        )}
        {thread.map((m, i) => m.role === 'me' ? (
          <div key={i} style={{ alignSelf: 'flex-end', maxWidth: '80%', background: 'rgba(179,18,46,.08)', border: '1px solid rgba(179,18,46,.2)', borderRadius: '12px 12px 4px 12px', padding: '8px 12px', fontSize: 13 }}>{m.text}</div>
        ) : (
          <div key={i} style={{ alignSelf: 'flex-start', maxWidth: '92%', display: 'flex', gap: 8 }}>
            <div style={{ flexShrink: 0 }}><Mascot size={30} /></div>
            <div style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', borderRadius: '12px 12px 12px 4px', padding: '10px 12px', fontSize: 13 }}>
              {m.data.type === 'price' ? <PriceCard data={m.data} /> : m.data.type === 'stock' ? <StockCard data={m.data} /> : m.data.answer}
            </div>
          </div>
        ))}
        {busy && <div style={{ alignSelf: 'flex-start', color: 'var(--muted)', fontSize: 12 }}>🦙 {NAME} está pensando…</div>}
        <div ref={endRef} />
      </div>

      {/* Ejemplos */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
        {EX.map(ex => <button key={ex} className="pos-sale-chip" onClick={() => ask(ex)} disabled={busy}>{ex}</button>)}
      </div>

      {/* Input */}
      <form onSubmit={e => { e.preventDefault(); ask(); }} style={{ display: 'flex', gap: 8 }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={`Escribe tu pregunta a ${NAME}…`} style={{ flex: 1 }} disabled={busy} />
        <Button variant="primary" type="submit" disabled={busy || !q.trim()}>{busy ? '…' : 'Preguntar'}</Button>
      </form>
    </section>
  );
}
