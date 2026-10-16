import React, { useState, useEffect, useMemo, useRef } from 'react';
import { apiFetch, Button, normalizeProductRow } from '../core/shared.jsx';
import { uniqueText, uniqueHits, textKey, productUnavailable, validatedProduct, unlistedReferences } from '../core/screening.js';
import '../styles/screening.css';

const FLAGS = [
  ['pregnant', 'Embarazo', 'Verificar categoría de seguridad en embarazo con el Q.F.'],
  ['lactating', 'Lactancia', 'Verificar paso a leche materna con el Q.F.'],
  ['diabetic', 'Diabetes', 'Precaución con AINE y corticoides - puede alterar glucosa.'],
  ['elder', 'Adulto mayor', 'Mayor riesgo de interacciones - revisar medicamentos actuales.'],
  ['child', 'Niño / bebé', 'Dosis por peso/edad - confirmar con Q.F.'],
  ['renal', 'Condición renal', 'Ajuste de dosis renal necesario - consultar Q.F.'],
];
const PATIENT_FIELDS = [['age', 'Edad', 'años', 0, 120], ['height_cm', 'Talla', 'cm', 1, 250], ['weight_kg', 'Peso', 'kg', 0.1, 500]];

const money = value => `S/ ${Number(value || 0).toFixed(2)}`;
const rowsOf = value => Array.isArray(value) ? value : Array.isArray(value?.data) ? value.data : null;
const idOf = value => String(value ?? '');

// Misma regla que usa el POS para levantar el aviso de receta (POSView
// `requiresPrescription`). Mostrarla acá evita la sorpresa de llegar al
// carrito y encontrarlo bloqueado por un producto que nadie revisó.
function needsPrescription(product) {
  if (!product) return false;
  return !!(product.sale === 'receta' || product.prescriptionRequired || product.prescription_required || product.controlled)
    || textKey(product.conditionSale || product.condition_sale).includes('receta');
}

// Un bloqueo no es igual a otro: "sin stock" se resuelve reponiendo y
// "alerta DIGEMID" no se puede dispensar. Cada motivo se pinta con su propio
// tono y dice por qué, en vez del gris único que tenían todos antes.
function rowState(hit) {
  const blocked = productUnavailable(hit);
  if (blocked === 'Bloqueado por alerta sanitaria') {
    return { blocked, tone: 'danger', tag: 'Alerta DIGEMID', why: hit.alert_code ? `Observado por DIGEMID (${hit.alert_code}). No se puede dispensar.` : 'Observado por DIGEMID. No se puede dispensar.' };
  }
  if (blocked === 'Sin stock disponible') {
    return { blocked, tone: 'warning', tag: 'Sin stock', why: 'Sin unidades en esta botica. Se sugiere por la consulta, no por disponibilidad.' };
  }
  if (blocked === 'No encontrado en el catálogo') {
    return { blocked, tone: 'muted', tag: 'Fuera del catálogo', why: 'Ya no figura en el inventario de esta botica.' };
  }
  if (blocked) {
    return { blocked, tone: 'muted', tag: 'Dado de baja', why: 'Producto inactivo o vencido en el inventario.' };
  }
  if (hit.hasBlockedLot) {
    return { blocked: '', tone: 'warning', tag: 'Lote observado', why: 'Tiene lote(s) observados por DIGEMID. Solo pasan al POS los lotes aprobados y vigentes.' };
  }
  return { blocked: '', tone: 'ok', tag: '', why: '' };
}

export function SemanticDiagnosticsView({ setView, toast, products = [] }) {
  const [symptoms, setSymptoms] = useState('');
  const [flags, setFlags] = useState([]);
  const [patient, setPatient] = useState({ age: '', height_cm: '', weight_kg: '' });
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [remaining, setRemaining] = useState(null);
  const [resetSecs, setResetSecs] = useState(0);
  const [selected, setSelected] = useState(new Set());
  const [query, setQuery] = useState('');
  const [issues, setIssues] = useState([]);
  const [fresh, setFresh] = useState(null);
  const alive = useRef(true);
  const busy = useRef(false);
  const filterRef = useRef(null);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (resetSecs <= 0) return;
    const timer = setTimeout(() => setResetSecs(n => Math.max(0, n - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resetSecs]);

  // El catálogo que ya tiene la app en memoria aporta lo que el motor de
  // tamizaje no devuelve: condición de venta, presentación y lote observado.
  const catalogById = useMemo(() => {
    const map = new Map();
    for (const product of Array.isArray(products) ? products : []) {
      if (product?.id != null) map.set(idOf(product.id), product);
    }
    return map;
  }, [products]);

  const hits = useMemo(() => uniqueHits(result?.stock_hits).map(hit => {
    const key = idOf(hit.id);
    const known = catalogById.get(key);
    const current = fresh?.find(p => idOf(p.id) === key);
    const merged = { ...hit, ...(current || {}) };
    return {
      ...merged,
      digemid_blocked: !!(hit.digemid_blocked || current?.digemidAlert || known?.digemidAlert),
      hasBlockedLot: !!(merged.hasBlockedLot ?? known?.hasBlockedLot),
      presentationLabel: merged.presentationSummary || merged.presentation || known?.presentationSummary || known?.presentation || '',
      genericLabel: merged.generic_name || merged.genericName || known?.genericName || '',
      needsRx: needsPrescription(current || known),
    };
  }), [result, fresh, catalogById]);

  const visible = useMemo(
    () => hits.filter(hit => textKey(`${hit.name} ${hit.genericLabel}`).includes(textKey(query))),
    [hits, query],
  );
  // Lo que el botón "marcar" puede tocar: SOLO lo que está a la vista y se
  // puede vender. Nunca la lista completa (ver `toggleVisible`).
  const selectableVisible = useMemo(() => visible.filter(hit => !productUnavailable(hit)), [visible]);
  const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every(hit => selected.has(idOf(hit.id)));
  // Seleccionados que el filtro está escondiendo: si esto no es 0, el botón de
  // envío llevaría productos que el farmacéutico no tiene delante.
  const hiddenSelected = useMemo(() => {
    const shown = new Set(visible.map(hit => idOf(hit.id)));
    return [...selected].filter(id => !shown.has(id));
  }, [visible, selected]);

  const references = useMemo(() => unlistedReferences(result?.digemid_matches, hits), [result, hits]);
  const top = result?.top;
  const warnings = uniqueText([
    ...flags.map(f => FLAGS.find(x => x[0] === f)?.[2]),
    ...(result?.safety?.warnings || []),
    ...(top?.signos_alarma || []),
    ...(!top?.signos_alarma?.length && top?.signos_alarma_omitir ? [top.signos_alarma_omitir] : []),
  ]);
  const questions = uniqueText(top?.tamizaje);
  const medications = uniqueText(top?.medications);
  const summary = uniqueText(String(result?.ai_summary || '').split('\n'))
    .filter(line => textKey(line) !== textKey(top?.diagnostico_presuntivo))
    .join('\n');
  const disclaimer = result?.disclaimer || 'Apoyo de tamizaje en mostrador. No es un diagnóstico ni reemplaza la evaluación del Químico Farmacéutico.';
  const rxSelected = hits.filter(hit => hit.needsRx && selected.has(idOf(hit.id)));

  async function diagnose(e) {
    e?.preventDefault();
    if (!symptoms.trim() || busy.current || resetSecs > 0) return;
    busy.current = true; setLoading(true); setError(''); setIssues([]);
    try {
      const response = await apiFetch('/diagnostics/nlp', { method: 'POST', body: JSON.stringify({
        query: symptoms.trim(), patient_flags: flags,
        patient_context: flags.map(f => FLAGS.find(x => x[0] === f)?.[1]).join(', ') || null,
        is_pediatric: flags.includes('child'),
        ...Object.fromEntries(Object.entries(patient).map(([key, value]) => [key, value === '' ? null : Number(value)])),
        limit: 3, use_google_api: true,
      }) });
      if (!alive.current) return;
      setResult(response); setSelected(new Set()); setFresh(null); setQuery('');
      setRemaining(response.rate_limit?.remaining ?? null);
      setResetSecs(response.rate_limit?.is_limited ? Number(response.rate_limit.reset_in_seconds || 60) : 0);
    } catch (err) {
      if (alive.current) setError(err.message || 'No se pudo realizar el tamizaje. Intenta nuevamente.');
    } finally {
      busy.current = false;
      if (alive.current) setLoading(false);
    }
  }

  // Al llegar el resultado el foco salta al filtro: escribir "ibu" + Enter
  // marca ese producto sin tocar el ratón.
  useEffect(() => { if (result && !loading) filterRef.current?.focus(); }, [result, loading]);

  function toggle(id) {
    setSelected(prev => {
      const next = new Set(prev);
      const key = idOf(id);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  // FIX: antes esta acción se llamaba "Disponibles" y hacía
  // `setSelected(new Set(eligible.map(...)))` sobre la lista COMPLETA — con un
  // filtro escrito marcaba productos que no estaban en pantalla y los enviaba
  // al POS, además de borrar lo ya elegido a mano. Ahora opera solo sobre lo
  // visible y SUMA/RESTA sin tocar el resto de la selección.
  function toggleVisible() {
    if (!selectableVisible.length) return;
    setSelected(prev => {
      const next = new Set(prev);
      for (const hit of selectableVisible) {
        if (allVisibleSelected) next.delete(idOf(hit.id));
        else next.add(idOf(hit.id));
      }
      return next;
    });
  }

  function filterKeys(e) {
    if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (selectableVisible.length === 1) { toggle(selectableVisible[0].id); setQuery(''); return; }
    if (!selectableVisible.length) toast?.('Ningún producto disponible coincide con ese filtro.', 'info');
  }

  async function transfer() {
    if (!selected.size || busy.current) return;
    busy.current = true; setChecking(true); setIssues([]); setError('');
    try {
      // A screening transfer must never silently fall back to an offline snapshot.
      const payload = await apiFetch(`/products?with_lots_stock=1&_fresh=${Date.now()}`, { requireNetwork: true, cache: 'no-store' });
      const raw = rowsOf(payload);
      if (!raw) throw new Error('El catálogo no devolvió información válida. No se envió ningún producto.');
      const catalog = raw.map(p => normalizeProductRow(p));
      const requested = hits.filter(h => selected.has(idOf(h.id)));
      const verified = [];
      const rejected = [];
      // Bound concurrency; preserve API/DIGEMID errors instead of assuming availability.
      for (const hit of requested) {
        const product = catalog.find(p => idOf(p.id) === idOf(hit.id));
        const unavailable = productUnavailable(product) || (hit.digemid_blocked ? 'Bloqueado por alerta sanitaria' : '');
        if (unavailable) { rejected.push(`${hit.name}: ${unavailable}`); continue; }
        const lots = rowsOf(await apiFetch(`/products/${encodeURIComponent(hit.id)}/lots?_fresh=${Date.now()}`, { requireNetwork: true, cache: 'no-store' }));
        const checked = validatedProduct(product, lots);
        if (checked.reason) rejected.push(`${hit.name}: ${checked.reason}`);
        else verified.push(normalizeProductRow(checked.product));
      }
      if (!alive.current) return;
      setFresh(catalog);
      if (rejected.length) {
        setIssues(rejected);
        setQuery(''); // que la selección resultante quede entera a la vista
        setSelected(new Set(verified.map(p => idOf(p.id))));
        return; // Keep the review on screen; no silently partial handoff.
      }
      if (!verified.length) return;
      window.dispatchEvent(new CustomEvent('eule:add-to-pos', { detail: { products: verified } }));
      setSelected(new Set());
      if (typeof setView === 'function') setView('pos');
      toast?.(`${verified.length} producto(s) verificado(s). Completa presentación y cantidad en el punto de venta.`, 'info');
    } catch (err) {
      if (alive.current) setError(`No se pudo comprobar el stock: ${err.message}. La selección se conserva.`);
    } finally {
      busy.current = false;
      if (alive.current) setChecking(false);
    }
  }

  function register(item) {
    window.dispatchEvent(new CustomEvent('eule:prefill-product', { detail: {
      name: item.nom_prod || item.nom_ifa || 'Producto',
      generic_name: item.nom_ifa || '',
      presentac: item.presentac || '',
      num_regsan: item.num_regsan || '',
    } }));
    setView?.('inventory');
  }

  function reset() {
    setResult(null); setSymptoms(''); setFlags([]); setPatient({ age: '', height_cm: '', weight_kg: '' });
    setSelected(new Set()); setIssues([]); setFresh(null); setError(''); setQuery('');
  }

  function resultsKeys(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && selected.size && !checking && !loading) {
      e.preventDefault();
      transfer();
    }
  }

  return <div className="screening-workspace">
    <div className="screening-heading">
      <div>
        <span className="screening-eyebrow">ATENCIÓN FARMACÉUTICA</span>
        <h2>Asistente de tamizaje</h2>
        <p>Describe la consulta, revisa lo sugerido y pasa al cobro.</p>
      </div>
      <span className="screening-quota" role="status">
        {resetSecs > 0 ? `Disponible en ${resetSecs}s` : remaining == null ? 'Nueva consulta' : `${remaining} consultas disponibles`}
      </span>
    </div>

    {error && <div className="screening-alert danger" role="alert">{error}</div>}

    <div className="screening-layout">
      <form className="screening-input panel" onSubmit={diagnose}>
        <div className="screening-section-head">
          <h3>Consulta</h3>
          {result && <button className="screening-link" type="button" onClick={reset} disabled={loading || checking}>Limpiar</button>}
        </div>
        <label className="screening-label" htmlFor="screening-symptoms">Síntomas y evolución</label>
        <textarea
          id="screening-symptoms" required value={symptoms} disabled={loading || checking}
          onChange={e => setSymptoms(e.target.value)}
          placeholder="Qué siente, desde cuándo y antecedentes relevantes…"
          onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); e.currentTarget.form.requestSubmit(); } }}
        />
        <div className="screening-fields">
          {PATIENT_FIELDS.map(([key, label, unit, min, max]) => <label key={key}>
            <span>{label} <small>({unit})</small></span>
            <input type="number" min={min} max={max} step="any" value={patient[key]} placeholder="—"
              disabled={loading || checking}
              onChange={e => setPatient(p => ({ ...p, [key]: e.target.value }))} />
          </label>)}
        </div>
        <fieldset className="screening-flags">
          <legend>Condiciones especiales</legend>
          {FLAGS.map(([id, label]) => <label key={id}>
            <input type="checkbox" checked={flags.includes(id)} disabled={loading || checking}
              onChange={() => setFlags(prev => prev.includes(id) ? prev.filter(f => f !== id) : [...prev, id])} />
            <span>{label}</span>
          </label>)}
        </fieldset>
        <Button variant="primary" type="submit" disabled={!symptoms.trim() || loading || checking || resetSecs > 0}>
          {loading ? 'Analizando…' : result ? 'Actualizar tamizaje' : 'Iniciar tamizaje'}<span aria-hidden="true"> →</span>
        </Button>
        <p className="screening-note">Ctrl / ⌘ + Enter consulta. Edad, talla y peso son opcionales.</p>
      </form>

      <section className="screening-results panel" aria-label="Resultados del tamizaje" aria-busy={loading} onKeyDown={resultsKeys}>
        {!result ? <div className="screening-empty">
          <span className="screening-empty-icon" aria-hidden="true">✦</span>
          <h3>Una consulta, una lista, un cobro.</h3>
          <p>Los productos del catálogo que se ajustan a los síntomas aparecerán aquí, con su disponibilidad a la vista. Tú eliges cuáles pasan al punto de venta.</p>
          <div className="screening-steps"><span>01 · Describe</span><span>02 · Revisa</span><span>03 · Pasa al cobro</span></div>
          {warnings.length > 0 && <div className="screening-alert"><strong>Precauciones del paciente</strong><ul>{warnings.map(w => <li key={w}>{w}</li>)}</ul></div>}
          <p className="screening-disclaimer">{disclaimer}</p>
        </div> : <>
          <div className="screening-summary">
            <div>
              <span className="screening-eyebrow">LECTURA DE LA CONSULTA · NO ES UN DIAGNÓSTICO</span>
              <h3>{top?.diagnostico_presuntivo || 'Revisión de la consulta'}</h3>
            </div>
            {top?.necesita_receta && <span className="screening-pill warning">Podría requerir receta</span>}
          </div>
          <p className="screening-disclaimer tight">{disclaimer}</p>

          {warnings.length > 0 && <div className="screening-alert">
            <strong>Alertas y precauciones · {warnings.length}</strong>
            <ul>{warnings.map(w => <li key={w}>{w}</li>)}</ul>
          </div>}

          {questions.length > 0 && <details className="screening-ask" open>
            <summary>Qué preguntar al paciente · {questions.length}</summary>
            <ul>{questions.map(q => <li key={q}>{q}</li>)}</ul>
          </details>}

          <div className="screening-product-tools">
            <input ref={filterRef} type="search" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={filterKeys}
              aria-label="Filtrar los productos sugeridos"
              placeholder={`Filtrar ${hits.length} sugerencia${hits.length === 1 ? '' : 's'} — Enter marca la única coincidencia`} />
            <button type="button" className="screening-mark" onClick={toggleVisible} disabled={!selectableVisible.length || checking}>
              {allVisibleSelected ? `Quitar ${selectableVisible.length} a la vista` : `Marcar ${selectableVisible.length} a la vista`}
            </button>
          </div>

          {issues.length > 0 && <div className="screening-alert danger" role="alert">
            <strong>Revisa la disponibilidad. Aún no se envió ningún producto.</strong>
            <ul>{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
            <span>Puedes continuar con la selección que sigue disponible.</span>
          </div>}

          <div className="screening-product-list">{visible.length ? visible.map(hit => {
            const state = rowState(hit);
            const key = idOf(hit.id);
            const meta = [hit.genericLabel && textKey(hit.genericLabel) !== textKey(hit.name) ? hit.genericLabel : '', hit.presentationLabel].filter(Boolean).join(' · ');
            return <label className={`screening-product ${selected.has(key) ? 'selected' : ''} ${state.blocked ? 'unavailable' : ''}`} key={key}>
              <input type="checkbox" checked={selected.has(key)} disabled={!!state.blocked || checking}
                onChange={() => toggle(hit.id)} aria-label={`Seleccionar ${hit.name}`} />
              <span className="screening-product-name">
                <span className="screening-product-title">
                  <strong>{hit.name}</strong>
                  {hit.needsRx && <span className="screening-tag rx">Receta</span>}
                  {state.tag && <span className={`screening-tag ${state.tone}`}>{state.tag}</span>}
                </span>
                <small className={state.blocked ? `screening-why ${state.tone}` : 'screening-why'}>
                  {state.why || [meta, hit.matched_med ? `sugerido por «${hit.matched_med}»` : ''].filter(Boolean).join(' · ') || 'Producto del catálogo'}
                </small>
              </span>
              <span className="screening-product-stock">
                <strong>{state.blocked ? '—' : `${hit.stock} u.`}</strong>
                <small>{money(hit.price)}</small>
              </span>
            </label>;
          }) : <div className="screening-no-items">
            {query ? 'Ningún producto coincide con ese filtro.' : 'No hay productos del catálogo para esta consulta. Revisa las referencias DIGEMID abajo.'}
          </div>}</div>

          <div className="screening-more">
            <details>
              <summary>Referencias DIGEMID fuera del catálogo · {references.length}</summary>
              <p className="screening-note">Registrarlas crea la ficha del producto; no agrega existencias.</p>
              {references.length ? references.map((item, i) => <div className="screening-reference" key={item.num_regsan || i}>
                <div><strong>{item.nom_prod || item.nom_ifa}</strong><small>{item.presentac} {item.num_regsan && `· RS ${item.num_regsan}`}</small></div>
                <Button size="sm" onClick={() => register(item)}>Registrar</Button>
              </div>) : <p className="screening-note">No hay referencias adicionales.</p>}
            </details>
            <details>
              <summary>Orientación ampliada</summary>
              <div className="screening-guidance">
                {summary && <p>{summary}</p>}
                {medications.length > 0 && <><h4>Principios y medicamentos mencionados</h4><ul>{medications.map(m => <li key={m}>{m}</li>)}</ul></>}
                <p className="screening-note">
                  Fuente: {result.source === 'gemini' ? 'motor de IA' : 'motor local'}
                  {Number.isFinite(Number(top?.score)) && result.source !== 'gemini'
                    ? ` · coincidencia de búsqueda ${Math.round(Number(top.score) * 100)}% (no es una probabilidad clínica).` : '.'}
                </p>
                {!summary && !medications.length && <p className="screening-note">No hay orientación adicional para esta consulta.</p>}
              </div>
            </details>
          </div>

          <div className="screening-transfer">
            <div>
              <strong>{selected.size} seleccionado{selected.size !== 1 ? 's' : ''}</strong>
              {hiddenSelected.length > 0
                ? <button type="button" className="screening-link warn" onClick={() => setQuery('')}>
                    {hiddenSelected.length} fuera del filtro — verlos antes de enviar
                  </button>
                : rxSelected.length > 0
                  ? <small className="warn">{rxSelected.length} requiere{rxSelected.length !== 1 ? 'n' : ''} receta — el POS pedirá sus datos.</small>
                  : <small>Se verifican stock, lotes y vencimientos antes de pasar.</small>}
            </div>
            <Button variant="primary" onClick={transfer} disabled={!selected.size || checking || loading}>
              {checking ? 'Verificando stock…' : 'Pasar al punto de venta →'}
            </Button>
          </div>
        </>}
      </section>
    </div>
  </div>;
}
export default SemanticDiagnosticsView;
