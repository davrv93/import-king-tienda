import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, Button, money, useToast } from '../../core/shared.jsx';
import NavIcon from '../../components/NavIcon.jsx';
import '../../styles/vistas/metas-ventas.css';

// Metas de ventas: lo que el dueño mira para saber si el mes llega.
// Arriba la meta del negocio contra el ritmo del mes (la misma barra con
// marca de «esperado a hoy» que el panel de inicio y el reporte matutino);
// debajo cada vendedor con su avance, ordenado para ver quién va atrás; la
// edición de cada meta vive en su fila. Las cifras de ritmo, lo que falta y
// la proyección se derivan aquí con las mismas fórmulas que `MonthlyGoal`
// del backend (día / días del mes; vendido / día × días del mes).

const nf = (n) => new Intl.NumberFormat('es-PE').format(Math.round((Number(n) || 0) * 10) / 10);
const pct = (n) => `${nf(n)} %`;
const clamp = (v) => Math.max(0, Math.min(100, Number(v) || 0));
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const ROLES = { admin: 'Administrador', vendedor: 'Vendedor', cajero: 'Cajero', quimico: 'Químico farmacéutico', supervisor: 'Supervisor' };
const rolTxt = (r) => ROLES[String(r || '').toLowerCase()] || (r ? String(r)[0].toUpperCase() + String(r).slice(1) : 'Sin rol');

/* Día del mes que cuenta para el ritmo. El tablero trae su mes («2026-10»):
   si es el actual, cuenta hoy; si ya pasó, el mes entero; si no llegó, cero. */
function diaDelMes(month) {
  const hoy = new Date();
  const m = String(month || '').match(/^(\d{4})-(\d{2})$/);
  const y = m ? Number(m[1]) : hoy.getFullYear();
  const mo = m ? Number(m[2]) : hoy.getMonth() + 1;
  const dias = new Date(y, mo, 0).getDate();
  const actual = hoy.getFullYear() * 12 + hoy.getMonth();
  const delTablero = y * 12 + (mo - 1);
  const dia = delTablero === actual ? hoy.getDate() : delTablero < actual ? dias : 0;
  return { dia, dias, mesIdx: mo - 1 };
}

/* Ritmo de una meta: lo mismo que calcula `MonthlyGoal` para el panel. */
function ritmo(sales, goal, dia, dias) {
  const esperado = dias > 0 ? Math.round((dia / dias) * 1000) / 10 : 0;
  const logrado = goal > 0 ? (sales / goal) * 100 : 0;
  return {
    esperado,
    logrado,
    adelante: logrado >= esperado,
    faltan: Math.max(0, goal - sales),
    proyeccion: dia > 0 ? (sales / dia) * dias : 0,
  };
}

function estadoDe(u, r) {
  if (u.status === 'cumplida') return { txt: 'Cumplida', cls: 'mt-estado is-lograda' };
  if (u.status !== 'en_proceso' || !(Number(u.goal) > 0)) return { txt: 'Sin meta', cls: 'mt-estado is-sin' };
  return r.adelante ? { txt: 'Al ritmo', cls: 'mt-estado is-adelante' } : { txt: 'Atrás del ritmo', cls: 'mt-estado is-atras' };
}

const FILTROS = [
  { key: 'todos', label: 'Todos' },
  { key: 'atras', label: 'Atrás del ritmo' },
  { key: 'cumplida', label: 'Cumplidas' },
  { key: 'sin', label: 'Sin meta' },
];

export function SalesGoalsView({ toast: toastProp, activeCompany }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [loading, setLoading] = useState(true);
  const [board, setBoard] = useState(null);
  const [branchGoal, setBranchGoal] = useState('');
  const [userGoals, setUserGoals] = useState({});
  const [search, setSearch] = useState('');
  const [savingBranch, setSavingBranch] = useState(false);
  const [savingUserId, setSavingUserId] = useState(null);
  // Solo presentación: qué fila se está editando, el filtro y el orden.
  const [editingId, setEditingId] = useState(null);
  const [filtro, setFiltro] = useState('todos');
  const [orden, setOrden] = useState('avance');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch('/companies/current/sales-goals');
      setBoard(data);
      setBranchGoal(data?.branch?.goal != null ? String(data.branch.goal) : '');
      const next = {};
      (data?.users || []).forEach((u) => {
        next[u.id] = u.goal != null ? String(u.goal) : '';
      });
      setUserGoals(next);
    } catch (err) {
      toast(`No se pudo cargar el módulo de metas: ${err.message}`, 'warning');
      setBoard(null);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  // Cada tablero nuevo (tras guardar o actualizar) cierra la fila en edición.
  // Si el guardado falla no se recarga, y la fila sigue abierta con lo escrito.
  useEffect(() => { setEditingId(null); }, [board]);

  const monthLabel = board?.month_label || 'mes vigente';
  const branch = board?.branch || {};
  const users = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = board?.users || [];
    if (!q) return list;
    return list.filter((u) =>
      `${u.name || ''} ${u.role || ''} ${u.branch || ''}`.toLowerCase().includes(q)
    );
  }, [board, search]);

  const branchPct = Number(branch?.pct || 0);
  const branchGoalValue = branch?.goal != null ? Number(branch.goal) : 0;
  const branchSales = Number(branch?.sales || 0);
  const branchTickets = Number(branch?.tickets || 0);

  const saveBranch = async () => {
    setSavingBranch(true);
    try {
      await apiFetch('/companies/current/sales-goals', {
        method: 'PUT',
        body: JSON.stringify({ branch_goal: Number(branchGoal) || 0 }),
      });
      toast('Meta de la sucursal guardada', 'success');
      await load();
    } catch (err) {
      toast(`No se pudo guardar la meta: ${err.message}`, 'warning');
    } finally {
      setSavingBranch(false);
    }
  };

  const saveUser = async (userId) => {
    setSavingUserId(userId);
    try {
      await apiFetch('/companies/current/sales-goals', {
        method: 'PUT',
        body: JSON.stringify({ user_id: userId, amount: Number(userGoals[userId]) || 0 }),
      });
      toast('Meta del usuario guardada', 'success');
      await load();
    } catch (err) {
      toast(`No se pudo guardar la meta del usuario: ${err.message}`, 'warning');
    } finally {
      setSavingUserId(null);
    }
  };

  const companyName = activeCompany?.nombreComercial || activeCompany?.razonSocial || branch?.name || 'Sucursal';

  // ── Derivados de presentación ──
  const { dia, dias, mesIdx } = diaDelMes(board?.month);
  const mesTxt = MESES[mesIdx] || 'mes';
  const mesTitulo = monthLabel ? monthLabel[0].toUpperCase() + monthLabel.slice(1) : '';
  const rNeg = ritmo(branchSales, branchGoalValue, dia, dias);
  const cumplidaNeg = branch?.status === 'cumplida';
  const diasQuedan = dia > 0 ? dias - dia + 1 : dias;
  const porDia = rNeg.faltan > 0 && diasQuedan > 0 ? rNeg.faltan / diasQuedan : 0;

  const filas = useMemo(() => users.map((u) => {
    const goal = Number(u.goal || 0);
    const sales = Number(u.sales || 0);
    const r = ritmo(sales, goal, dia, dias);
    return { u, goal, sales, r, est: estadoDe(u, r) };
  }), [users, dia, dias]);

  const cuenta = useMemo(() => ({
    todos: filas.length,
    atras: filas.filter((f) => f.est.txt === 'Atrás del ritmo').length,
    cumplida: filas.filter((f) => f.u.status === 'cumplida').length,
    sin: filas.filter((f) => f.est.txt === 'Sin meta').length,
  }), [filas]);

  const visibles = useMemo(() => {
    const pasa = (f) => filtro === 'todos'
      || (filtro === 'atras' && f.est.txt === 'Atrás del ritmo')
      || (filtro === 'cumplida' && f.u.status === 'cumplida')
      || (filtro === 'sin' && f.est.txt === 'Sin meta');
    const lista = filas.filter(pasa);
    if (orden === 'vendido') return [...lista].sort((a, b) => b.sales - a.sales);
    if (orden === 'nombre') return [...lista].sort((a, b) => String(a.u.name || '').localeCompare(String(b.u.name || ''), 'es'));
    // Avance: primero quien tiene meta, de más a menos avance; luego el resto por lo vendido.
    return [...lista].sort((a, b) => {
      if ((a.goal > 0) !== (b.goal > 0)) return a.goal > 0 ? -1 : 1;
      if (a.goal > 0) return b.r.logrado - a.r.logrado;
      return b.sales - a.sales;
    });
  }, [filas, filtro, orden]);

  const equipo = useMemo(() => {
    const todos = board?.users || [];
    const conMeta = todos.filter((u) => Number(u.goal) > 0);
    return {
      n: todos.length,
      conMeta: conMeta.length,
      metas: conMeta.reduce((s, u) => s + Number(u.goal || 0), 0),
      vendido: todos.reduce((s, u) => s + Number(u.sales || 0), 0),
    };
  }, [board]);

  const cancelarEdicion = (u) => {
    setUserGoals((prev) => ({ ...prev, [u.id]: u.goal != null ? String(u.goal) : '' }));
    setEditingId(null);
  };

  const sinTablero = !loading && !board;
  const cargandoPrimera = loading && !board;
  const esperadoPos = clamp(rNeg.esperado);

  const ordenBtn = (key, label, cls) => (
    <button type="button" className={`mt-orden ${cls}${orden === key ? ' is-on' : ''}`} onClick={() => setOrden(key)}
      aria-sort={orden === key ? (key === 'nombre' ? 'ascending' : 'descending') : 'none'}>
      {label}
    </button>
  );

  return (
    <div className="mt mt-on">
      <header className="mt-head">
        <div>
          <h1>Metas de ventas</h1>
          <p>
            {board ? <>{mesTitulo}{dia > 0 && dia < dias ? ` · día ${dia} de ${dias}` : ''} · {companyName}</> : 'Meta del mes para el negocio y para cada vendedor'}
          </p>
        </div>
        <Button onClick={load} disabled={loading} title="Volver a pedir las cifras">
          <NavIcon name="refresh" size={15} className={loading ? 'is-girando' : ''} /> {loading ? 'Actualizando…' : 'Actualizar'}
        </Button>
      </header>

      {sinTablero && (
        <div className="mt-error" role="alert">
          <strong>No se pudieron cargar las metas.</strong> Revisa la conexión y vuelve a intentarlo. <button type="button" onClick={load}>Reintentar</button>
        </div>
      )}

      <div className="mt-tablero">
        {/* ── Meta del negocio ── */}
        <section className="mt-panel mt-a-meta" aria-label="Meta del negocio">
          {cargandoPrimera ? <div className="mt-esqueleto" aria-hidden="true" /> : (
            <>
              <div className="mt-meta">
                <span className="mt-etq">Meta de {mesTxt} del negocio</span>
                {branchGoalValue > 0 ? (
                  <>
                    <div className="mt-meta-cifra">
                      <strong>{money(branchSales)}</strong>
                      <span>de {money(branchGoalValue)}</span>
                      <b className={cumplidaNeg ? 'is-lograda' : rNeg.adelante ? '' : 'is-atras'}>{pct(branchPct)}</b>
                    </div>
                    <div className="mt-pista" role="img"
                      aria-label={`${pct(branchPct)} de la meta. A esta altura del mes se esperaba ${pct(rNeg.esperado)}.`}>
                      <i className={cumplidaNeg ? 'is-lograda' : rNeg.adelante ? '' : 'is-atras'} style={{ width: `${clamp(rNeg.logrado)}%` }} />
                      {!cumplidaNeg && dia > 0 && <b className="mt-ritmo" style={{ left: `${esperadoPos}%` }} title={`Ritmo esperado a hoy: ${pct(rNeg.esperado)}`} />}
                    </div>
                    <p className={`mt-meta-txt${cumplidaNeg ? ' is-lograda' : ''}`}>
                      {cumplidaNeg
                        ? <>Meta cumplida: superada por {money(branchSales - branchGoalValue)}.</>
                        : <><strong className={rNeg.adelante ? 'is-adelante' : 'is-atras'}>{rNeg.adelante ? 'Adelante del ritmo' : 'Por debajo del ritmo'}</strong> · {pct(rNeg.esperado)} esperado a hoy</>}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="mt-meta-cifra"><strong>{money(branchSales)}</strong><span>vendido en {mesTxt}</span></div>
                    <p className="mt-nota">Todavía no hay meta para {mesTxt}. Escríbela en «Meta de {mesTxt}» y aquí verás el avance contra el ritmo del mes.</p>
                  </>
                )}
              </div>

              <dl className="mt-cifras">
                <div>
                  <dt>Faltan</dt>
                  <dd>{branchGoalValue > 0 ? money(rNeg.faltan) : '—'}</dd>
                  <small>{branchGoalValue > 0 ? (rNeg.faltan > 0 ? 'para llegar a la meta' : 'meta alcanzada') : 'sin meta definida'}</small>
                </div>
                <div>
                  <dt>Por día</dt>
                  <dd>{porDia > 0 ? money(porDia) : '—'}</dd>
                  <small>{porDia > 0 ? `${diasQuedan} día${diasQuedan === 1 ? '' : 's'} con hoy` : 'nada pendiente'}</small>
                </div>
                <div>
                  <dt>Cierre proyectado</dt>
                  <dd>{dia > 0 ? money(rNeg.proyeccion) : '—'}</dd>
                  <small>al ritmo actual</small>
                </div>
                <div>
                  <dt>Tickets</dt>
                  <dd>{branchTickets.toLocaleString('es-PE')}</dd>
                  <small>ventas del mes</small>
                </div>
              </dl>

              <form className="mt-editar" onSubmit={(e) => { e.preventDefault(); saveBranch(); }}>
                <label htmlFor="mt-meta-negocio">Meta de {mesTxt}</label>
                <div className="mt-editar-fila">
                  <span className="mt-monto-campo">
                    <span aria-hidden="true">S/</span>
                    <input
                      id="mt-meta-negocio"
                      data-metas-meta-input
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      placeholder="0.00"
                      value={branchGoal}
                      onChange={(e) => setBranchGoal(e.target.value)}
                    />
                  </span>
                  <Button type="submit" variant="primary" disabled={savingBranch} data-metas-guardar>
                    {savingBranch ? 'Guardando…' : 'Guardar'}
                  </Button>
                </div>
                <small>
                  {equipo.conMeta > 0
                    ? <>Las metas de los vendedores suman <b className="mt-nw">{money(equipo.metas)}</b>.</>
                    : 'Vale para todo el mes. En 0 se quita.'}
                </small>
              </form>
            </>
          )}
        </section>

        {/* ── Vendedores ── */}
        <section className="mt-panel mt-a-equipo" aria-label="Metas por vendedor">
          <header className="mt-panel-head">
            <div>
              <h3>Vendedores</h3>
              <p>{board ? `${equipo.conMeta} de ${equipo.n} con meta en ${mesTxt}` : 'Meta de cada persona para el mes'}</p>
            </div>
            <label className="mt-buscar">
              <NavIcon name="search" size={15} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar usuario, rol o sucursal…"
                aria-label="Buscar usuario, rol o sucursal"
              />
            </label>
          </header>

          {board && equipo.n > 0 && (
            <div className="mt-seg" role="group" aria-label="Filtrar vendedores">
              {FILTROS.map((f) => (
                <button key={f.key} type="button" className={filtro === f.key ? 'is-on' : ''} aria-pressed={filtro === f.key} onClick={() => setFiltro(f.key)}>
                  {f.label}<span className="mt-seg-n">{cuenta[f.key]}</span>
                </button>
              ))}
            </div>
          )}

          <div className="mt-tabla mt-cuerpo" role="table" aria-label="Avance de cada vendedor">
            {(!board || equipo.n > 0) && <div className="mt-fila mt-fila-head" role="row">
              <span role="columnheader" className="mt-c-nombre">{ordenBtn('nombre', 'Vendedor', '')}</span>
              <span role="columnheader" className="mt-c-vendido">{ordenBtn('vendido', 'Vendido', 'is-num')}</span>
              <span role="columnheader" className="mt-c-meta">Meta</span>
              <span role="columnheader" className="mt-c-avance">{ordenBtn('avance', 'Avance', '')}</span>
              <span role="columnheader" className="mt-c-proy">Falta · cierre</span>
              <span role="columnheader" className="mt-c-estado">Estado</span>
              <span role="columnheader" className="mt-c-acc"><span className="mt-oculto">Acción</span></span>
            </div>}

            <div className="mt-filas" role="rowgroup">
              {cargandoPrimera ? (
                <div className="mt-esqueleto-filas" aria-hidden="true"><i /><i /><i /><i /></div>
              ) : !board ? null : equipo.n === 0 ? (
                <p className="mt-vacio">
                  <strong>Aún no hay usuarios activos en esta empresa.</strong>
                  Cada persona con cuenta aparece aquí con lo que vendió en {mesTxt}, y desde su fila le pones su meta.
                </p>
              ) : visibles.length === 0 ? (
                <p className="mt-vacio">
                  {search.trim()
                    ? <><strong>Nadie coincide con «{search.trim()}».</strong><button type="button" className="mt-link" onClick={() => setSearch('')}>Limpiar la búsqueda</button></>
                    : <><strong>{filtro === 'atras' ? 'Nadie va atrás del ritmo.' : filtro === 'cumplida' ? 'Todavía nadie cumplió su meta.' : 'Todos tienen meta.'}</strong><button type="button" className="mt-link" onClick={() => setFiltro('todos')}>Ver a todos</button></>}
                </p>
              ) : visibles.map(({ u, goal, sales, r, est }) => {
                const editando = editingId === u.id;
                const guardando = savingUserId === u.id;
                const pctU = u.pct != null ? Number(u.pct) : (goal > 0 ? Math.round((sales / goal) * 100) : null);
                const barra = u.status === 'cumplida' ? 'is-lograda' : r.adelante ? '' : 'is-atras';
                return (
                  <div key={u.id} role="row" className={`mt-fila${editando ? ' is-editando' : ''}`}>
                    <span role="cell" className="mt-c-nombre">
                      <strong>{u.name}</strong>
                      <small>{rolTxt(u.role)} · {Number(u.tickets || 0).toLocaleString('es-PE')} ticket{Number(u.tickets) === 1 ? '' : 's'}{u.branch && u.branch !== branch?.name ? ` · ${u.branch}` : ''}</small>
                    </span>
                    <span role="cell" className="mt-c-vendido">{money(sales)}</span>
                    <span role="cell" className="mt-c-meta">{goal > 0 ? money(goal) : <span className="mt-tenue">—</span>}</span>
                    <span role="cell" className="mt-c-avance">
                      {goal > 0 ? (
                        <>
                          <span className="mt-pista mt-pista-fila" role="img" aria-label={`${pct(pctU)} de su meta; se esperaba ${pct(r.esperado)} a hoy.`}>
                            <i className={barra} style={{ width: `${clamp(r.logrado)}%` }} />
                            {u.status !== 'cumplida' && dia > 0 && <b className="mt-ritmo" style={{ left: `${esperadoPos}%` }} />}
                          </span>
                          <b className="mt-pct">{pct(pctU)}</b>
                        </>
                      ) : <span className="mt-tenue mt-guion">—</span>}
                      <small className="mt-solo-movil">{money(sales)}{goal > 0 ? ` de ${money(goal)}` : ' vendido · sin meta'}</small>
                    </span>
                    <span role="cell" className="mt-c-proy">
                      {goal > 0 ? (u.status === 'cumplida'
                        ? <>Superada por {money(sales - goal)}</>
                        : <>Faltan {money(r.faltan)}<small>{dia > 0 ? `cierra en ${money(r.proyeccion)}` : ''}</small></>)
                        : <span className="mt-tenue mt-guion">—</span>}
                    </span>
                    <span role="cell" className="mt-c-estado"><span className={est.cls}><i />{est.txt}</span></span>
                    <span role="cell" className="mt-c-acc">
                      {!editando && (
                        <button type="button" className="mt-editar-btn" data-metas-editar onClick={() => setEditingId(u.id)}
                          aria-label={`${goal > 0 ? 'Cambiar' : 'Poner'} la meta de ${u.name}`}>
                          <NavIcon name="pencil" size={14} /><span>{goal > 0 ? 'Cambiar' : 'Poner meta'}</span>
                        </button>
                      )}
                    </span>
                    {editando && (
                      <form className="mt-editor" onSubmit={(e) => { e.preventDefault(); saveUser(u.id); }}
                        onKeyDown={(e) => { if (e.key === 'Escape') cancelarEdicion(u); }}>
                        <label htmlFor={`mt-meta-u-${u.id}`}>Meta de {mesTxt} para {u.name}</label>
                        <span className="mt-monto-campo">
                          <span aria-hidden="true">S/</span>
                          <input
                            id={`mt-meta-u-${u.id}`}
                            data-metas-user-input
                            type="number"
                            min="0"
                            step="any"
                            inputMode="decimal"
                            placeholder="0.00"
                            autoFocus
                            value={userGoals[u.id] ?? ''}
                            onChange={(e) => setUserGoals((prev) => ({ ...prev, [u.id]: e.target.value }))}
                          />
                        </span>
                        <Button type="submit" size="sm" variant="primary" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
                        <Button type="button" size="sm" onClick={() => cancelarEdicion(u)} disabled={guardando}>Cancelar</Button>
                        <small>En 0 se le quita la meta.</small>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {board && equipo.n > 0 && (
            <footer className="mt-pie">
              <span>Equipo: vendido <b>{money(equipo.vendido)}</b></span>
              <span>Metas asignadas <b>{equipo.conMeta > 0 ? money(equipo.metas) : '—'}</b></span>
              {branchGoalValue > 0 && equipo.conMeta > 0 && (
                <span className={equipo.metas >= branchGoalValue ? 'is-ok' : 'is-aviso'}>
                  {equipo.metas >= branchGoalValue
                    ? `Cubren la meta del negocio${equipo.metas > branchGoalValue ? ` y la pasan por ${money(equipo.metas - branchGoalValue)}` : ''}`
                    : `Faltan ${money(branchGoalValue - equipo.metas)} por repartir`}
                </span>
              )}
            </footer>
          )}
        </section>
      </div>
    </div>
  );
}
