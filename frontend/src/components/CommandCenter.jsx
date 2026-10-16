// Command Center (Ctrl/Cmd+K). App.jsx lo carga a demanda con lazyOverlay: solo
// se baja al abrirlo (o en el precalentado tras el primer pintado).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NAV_ITEMS } from '../config/navigation.js';
import { money } from '../lib/format.js';
import { Badge, Modal } from './ui.jsx';
import { PRODUCTS_INITIAL } from '../core/datosDemo.js';

/* ══════════════════════════════
   COMMAND CENTER — con debounce y navegación por teclado
══════════════════════════════ */
function CommandCenter({ open, onClose, setView }) {
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef(null);

  const actions = useMemo(() => [
    ...NAV_ITEMS.map(n => ({ type: 'Módulo', label: n.label, desc: `Ir a ${n.label}`, run: () => setView(n.id) })),
    ...PRODUCTS_INITIAL.map(p => ({ type: 'Producto', label: p.name, desc: `${p.presentation} · ${money(p.price)}`, run: () => setView('pos') })),
    { type: 'Acción', label: 'Nueva venta', desc: 'Ir al punto de venta', run: () => setView('pos') },
    { type: 'Acción', label: 'Cierre de caja', desc: 'Ir a apertura/cierre', run: () => setView('cash') },
    { type: 'Acción', label: 'SUNAT pendientes', desc: 'Revisar cola de comprobantes', run: () => setView('billing') },
    { type: 'Acción', label: 'Lotes por vencer', desc: 'Reporte de vencimientos', run: () => setView('inventory') },
  ], [setView]);

  const results = useMemo(() =>
    actions.filter(a => `${a.type} ${a.label} ${a.desc}`.toLowerCase().includes(query.toLowerCase())).slice(0, 10)
  , [actions, query]);

  useEffect(() => {
    if (open) { setTimeout(() => inputRef.current?.focus(), 0); setQuery(''); setSel(0); }
  }, [open]);
  useEffect(() => { setSel(0); }, [query]);

  const run = useCallback((a) => { a.run(); onClose(); }, [onClose]);

  const handleKey = (e) => {
    if (e.key === 'Enter' && results[sel]) { run(results[sel]); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(s + 1, results.length - 1)); }
    if (e.key === 'ArrowUp')   { e.preventDefault(); setSel(s => Math.max(s - 1, 0)); }
  };

  return (
    <Modal open={open} title="Command Center" width="lg" onClose={onClose}
      footer={<span className="help-line">↑ ↓ navega · Enter ejecuta · Esc cierra</span>}>
      <input ref={inputRef} className="command-input" value={query}
        onChange={e => setQuery(e.target.value)} onKeyDown={handleKey}
        placeholder="Buscar módulo, producto o acción..." />
      <div className="command-list">
        {results.map((a, i) => (
          <button key={`${a.type}-${a.label}-${i}`}
            className={i === sel ? 'cmd-item cmd-selected' : 'cmd-item'}
            onClick={() => run(a)} onMouseEnter={() => setSel(i)}>
            <Badge>{a.type}</Badge>
            <div><strong>{a.label}</strong><span>{a.desc}</span></div>
          </button>
        ))}
        {!results.length && <p className="cmd-empty">Sin resultados para "{query}"</p>}
      </div>
    </Modal>
  );
}

export {
  CommandCenter,
};
