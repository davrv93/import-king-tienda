import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, beginImpersonation, setPreviewRole, getStoredAuth, Button, Field, useToast } from '../core/shared.jsx';
import { esCuentaSoporte, usePlan } from '../core/PlanGate.jsx';
import { Modal, TableSkeleton, useDialog } from '../components/ui.jsx';
import { fetchActiveRoles } from '../services/rolesService.js';
import { writeRouteString } from '../core/router.js';

/**
 * Simulador de Roles — app del MicroHub (role-simulator).
 *
 * Contesta lo que hoy no se puede ver sin leer código: quién entra con qué rol,
 * qué ve ese rol en el menú y —lo importante— qué alcanza de verdad contra la
 * API, que casi nunca es lo mismo. El menú se filtra en el navegador; la API se
 * filtra con middleware `role:`. Son dos listas distintas y divergen.
 *
 * Dos cosas distintas conviven aquí:
 *   · la TABLA: calcula, contra el middleware real que el backend lee en
 *     runtime, qué alcanza cada rol. No toca ninguna sesión.
 *   · «Ver el sistema como…»: abre de verdad la sesión de ese usuario. Solo
 *     lectura, 30 minutos, nunca sobre otro admin, y con traza de quién entró
 *     en quién. La sesión del administrador queda apartada intacta.
 */

const COLOR_ROL = {
  admin:        { fondo: 'var(--danger-bg)',  borde: 'var(--danger-border)',  texto: 'var(--danger)' },
  farmaceutico: { fondo: 'var(--yape-bg)',    borde: 'var(--yape-border)',    texto: 'var(--yape)' },
  vendedor:     { fondo: 'var(--info-bg)',    borde: 'var(--info-border)',    texto: 'var(--info)' },
  compras:      { fondo: 'var(--warning-bg)', borde: 'var(--warning-border)', texto: 'var(--warning)' },
  visualizador: { fondo: 'var(--panel-3)',    borde: 'var(--line)',           texto: 'var(--muted)' },
};
const tono = (rol) => COLOR_ROL[rol] || COLOR_ROL.visualizador;

function Pastilla({ rol }) {
  const c = tono(rol);
  return (
    <span style={{
      display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700,
      background: c.fondo, border: `1px solid ${c.borde}`, color: c.texto, whiteSpace: 'nowrap',
    }}>{rol}</span>
  );
}

function Cifra({ n, etiqueta, tono: t }) {
  return (
    <div style={{
      flex: '1 1 140px', minWidth: 130, padding: '10px 13px', background: 'var(--panel)',
      border: '1.5px solid var(--line)', borderRadius: 'var(--radius)',
    }}>
      <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums',
                    color: t || 'var(--text)' }}>{n}</div>
      <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.35, marginTop: 2 }}>{etiqueta}</div>
    </div>
  );
}

export function RoleSimulatorView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [usuarios, setUsuarios] = useState([]);
  const [roles, setRoles] = useState([]);
  const [activos, setActivos] = useState(null); // roles ACTIVOS del tenant (null = aún sin cargar)
  const [cobertura, setCobertura] = useState(null);
  const [rol, setRol] = useState('');
  const [sim, setSim] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [simulando, setSimulando] = useState(false);
  const [verProtegidas, setVerProtegidas] = useState(false);

  // ── Solo soporte: aplicaciones y tope del plan ──────────────────────────
  // Esta parte NO la ve el dueño del negocio. Instalar una app es lo que se
  // acuerda y se factura aparte (ver PLAN_TRABAJO_APPHUB_SOPORTE_LIMITES.md),
  // y el tope de usuarios lo hace cumplir el backend en App\Support\LimitePlan.
  const esSoporte = esCuentaSoporte(getStoredAuth()?.user);
  const { planId, limits } = usePlan();
  const [catalogo, setCatalogo] = useState([]);
  const [cargandoCat, setCargandoCat] = useState(false);
  const [ocupada, setOcupada] = useState('');   // slug en curso de instalar/quitar

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const [u, c, act] = await Promise.all([
        apiFetch('/apphub/apps/role-simulator/users'),
        apiFetch('/apphub/apps/role-simulator/coverage'),
        fetchActiveRoles(),
      ]);
      setUsuarios(asArray(u?.usuarios));
      setRoles(asArray(u?.roles));
      setActivos(asArray(act));
      setCobertura(c || null);
    } catch (e) {
      aviso(e?.message || 'No se pudo cargar el simulador.', 'error');
    } finally { setCargando(false); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { cargar(); }, [cargar]);

  /** Catálogo de apps con el estado de instalación de ESTA empresa. */
  const cargarCatalogo = useCallback(async () => {
    setCargandoCat(true);
    try {
      const res = await apiFetch('/apphub/catalog');
      setCatalogo(asArray(res?.apps));
    } catch (e) {
      aviso(e?.message || 'No se pudo cargar el catálogo de aplicaciones.', 'error');
    } finally { setCargandoCat(false); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (esSoporte) cargarCatalogo(); }, [esSoporte, cargarCatalogo]);

  /**
   * Instala o desinstala una app para esta empresa.
   *
   * Desinstalar se pregunta primero: la app puede estar en uso ahora mismo y
   * el dueño del negocio no tiene forma de volver a ponerla él solo.
   */
  const alternarApp = useCallback(async (app) => {
    const instalada = app.state === 'active' || app.state === 'paused';
    if (instalada) {
      const ok = await dialog.confirm({
        title: `Desinstalar «${app.name}»`,
        text: 'Deja de verse en esta empresa. El cliente no puede volver a instalarla por su cuenta: tendría que pedírnoslo.',
        danger: true,
      });
      if (!ok) return;
    }
    setOcupada(app.slug);
    try {
      await apiFetch(`/apphub/apps/${encodeURIComponent(app.slug)}/${instalada ? 'uninstall' : 'install'}`, {
        method: 'POST', body: JSON.stringify({}),
      });
      aviso(`«${app.name}» ${instalada ? 'desinstalada' : 'instalada'}.`, 'success');
      // Avisa al resto de la app: el menú y los gates releen las activas.
      try { window.dispatchEvent(new Event('microhub:changed')); } catch { /* noop */ }
      await cargarCatalogo();
    } catch (e) {
      aviso(e?.message || 'No se pudo cambiar la aplicación.', 'error');
    } finally { setOcupada(''); }
  }, [cargarCatalogo]); // eslint-disable-line react-hooks/exhaustive-deps

  const simular = useCallback(async (r) => {
    if (!r) return;
    setRol(r); setSimulando(true); setSim(null);
    try { setSim(await apiFetch(`/apphub/apps/role-simulator/simulate?role=${encodeURIComponent(r)}`)); }
    catch (e) { aviso(e?.message || 'No se pudo simular ese rol.', 'error'); }
    finally { setSimulando(false); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Vista previa de ROL: pinta la app como la ve ese rol (sin usuario ni token). */
  const verComoRol = useCallback((r) => {
    if (!r) return;
    setPreviewRole(r);
    writeRouteString('dashboard', { replace: true });
    window.location.reload();
  }, []);

  /** Abre la sesión de ese usuario y recarga la app tal cual él la ve. */
  const verComo = useCallback(async (u) => {
    if (u.role === 'admin') {
      await dialog.alert({
        icon: '🔒', title: 'No se puede entrar como otro administrador',
        text: 'Si un admin actúa a nombre de otro, la traza deja de distinguir quién hizo qué. Para revisar el sistema de un admin, usa su propia cuenta.',
      });
      return;
    }
    const ok = await dialog.confirm({
      title: `¿Entrar como ${u.name}?`,
      text: `Verás el sistema exactamente como lo ve un ${u.role}: su menú, sus permisos y sus datos. `
          + 'La sesión es de SOLO LECTURA y dura 30 minutos. Tu sesión de administrador queda apartada '
          + 'y vuelves a ella con un clic. Queda registrado quién entró, en quién y cuándo.',
    });
    if (!ok) return;
    try {
      const r = await apiFetch(`/apphub/apps/role-simulator/impersonate/${u.id}`, { method: 'POST' });
      beginImpersonation({ token: r.access_token, expiresAt: r.expires_at, usuario: r.usuario });
      writeRouteString('dashboard', { replace: true });
      window.location.reload();
    } catch (e) {
      aviso(e?.message || 'No se pudo abrir esa sesión.', 'error');
    }
  }, [dialog]); // eslint-disable-line react-hooks/exhaustive-deps

  // Solo se ofrecen para simular/previsualizar los roles ACTIVOS del tenant. Los
  // inactivos siguen existiendo (reactivables), pero no se listan aquí. Si aún no
  // cargó la lista de activos, no filtramos (evita un select vacío momentáneo).
  const rolesSimulables = useMemo(() => {
    if (!activos || !activos.length) return roles;
    return roles.filter(r => activos.includes(r));
  }, [roles, activos]);

  const fugas = useMemo(
    () => asArray(sim?.modulos).filter(m => !m.en_el_menu && m.permitidas > 0),
    [sim],
  );
  const alineados = useMemo(
    () => asArray(sim?.modulos).filter(m => m.en_el_menu || m.permitidas === 0),
    [sim],
  );

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>🎭 Simulador de Roles</h2>
          <p className="muted" style={{ margin: '2px 0 0', maxWidth: '76ch' }}>
            Quién entra con qué rol, qué ve en el menú y qué alcanza de verdad contra la API.
            Y si quieres verlo con sus ojos, entra en su sesión: solo lectura, 30 minutos y
            vuelves a la tuya con un clic.
          </p>
        </div>
        <Button size="sm" onClick={cargar} disabled={cargando}>{cargando ? '…' : 'Actualizar'}</Button>
      </div>

      {cargando && <TableSkeleton rows={5} label="Cargando usuarios y rutas…" />}

      {/* ── Cobertura global ─────────────────────────────────────────────── */}
      {!cargando && cobertura && (
        <>
          <h3 style={{ margin: '18px 0 8px', fontSize: 14 }}>Cuánto protege el backend hoy</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Cifra n={cobertura.autenticadas} etiqueta="Rutas que alcanza cualquier sesión" />
            <Cifra n={cobertura.con_rol} etiqueta="Rutas que comprueban el rol" tono="var(--success)" />
            <Cifra n={cobertura.sin_rol} etiqueta="Rutas sin ninguna regla de rol" tono="var(--danger)" />
            <Cifra n={cobertura.escrituras_sin_rol} etiqueta="Escrituras sin regla (crean, cambian, borran)" tono="var(--danger)" />
            <Cifra n={`${cobertura.cobertura_pct} %`} etiqueta="Cobertura de la API" tono="var(--warning)" />
          </div>
          <div style={{ marginTop: 8 }}>
            <Button size="sm" onClick={() => setVerProtegidas(true)}>
              Ver las {cobertura.con_rol} rutas protegidas
            </Button>
          </div>
        </>
      )}

      {/* ── Usuarios ─────────────────────────────────────────────────────── */}
      {!cargando && (
        <>
          <h3 style={{ margin: '20px 0 8px', fontSize: 14 }}>
            Tus usuarios <span className="muted" style={{ fontWeight: 400 }}>({usuarios.length})</span>
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(268px, 1fr))', gap: 8 }}>
            {usuarios.map(u => {
              const activo = rol === u.role;
              return (
                <button
                  key={u.id}
                  onClick={() => simular(u.role)}
                  style={{
                    display: 'flex', flexDirection: 'column', gap: 5, padding: '11px 13px', textAlign: 'left',
                    cursor: 'pointer', fontFamily: 'inherit',
                    background: activo ? 'var(--primary-bg)' : 'var(--panel)',
                    border: `1.5px solid ${activo ? 'var(--primary)' : 'var(--line)'}`,
                    borderRadius: 'var(--radius)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <strong style={{ fontSize: 13 }}>{u.name}</strong>
                    <Pastilla rol={u.role} />
                  </div>
                  <span className="muted" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{u.email}</span>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {u.vistas === null ? 'Ve todo el menú' : `Ve ${u.vistas} entradas del menú`}
                    {!u.is_active && ' · inactivo'}
                  </span>
                  {u.role !== 'admin' && u.is_active && (
                    <span
                      role="button" tabIndex={0}
                      onClick={(e) => { e.stopPropagation(); verComo(u); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); verComo(u); } }}
                      style={{
                        marginTop: 4, alignSelf: 'flex-start', padding: '4px 9px', fontSize: 11, fontWeight: 700,
                        color: '#fff', background: 'var(--primary)', border: '1.5px solid var(--primary)',
                        borderRadius: 9, cursor: 'pointer',
                      }}
                    >👁 Ver el sistema como {u.name.split(' ')[0]}</span>
                  )}
                </button>
              );
            })}
          </div>
          {!usuarios.length && (
            <p className="muted" style={{ fontSize: 13 }}>No hay usuarios en esta empresa.</p>
          )}
        </>
      )}

      {/* ── Selector de rol suelto ───────────────────────────────────────── */}
      {!cargando && (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
          <div style={{ minWidth: 210 }}>
            <Field label="Simular un rol" hint="Aunque todavía no exista ningún usuario con él.">
              <select value={rol} onChange={e => simular(e.target.value)}>
                <option value="">Elige un rol…</option>
                {rolesSimulables.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </Field>
          </div>
          {rol && (
            <Button variant="primary" onClick={() => verComoRol(rol)} style={{ marginBottom: 2 }}>
              🎭 Ver el sistema como {rol}
            </Button>
          )}
          {simulando && <span className="muted" style={{ fontSize: 12, paddingBottom: 10 }}>Calculando…</span>}
        </div>
      )}
      {!cargando && (
        <p className="muted" style={{ fontSize: 12, marginTop: 6, maxWidth: 640 }}>
          «Ver el sistema como…» pinta el sidebar y los dashboards tal como los ve ese rol, sin necesitar un usuario de ese rol.
          Tu sesión sigue siendo la tuya (solo cambia lo que se dibuja) y sales con un clic desde el aviso de arriba.
        </p>
      )}

      {/* ── Resultado ────────────────────────────────────────────────────── */}
      {sim && (
        <>
          <h3 style={{ margin: '20px 0 8px', fontSize: 14 }}>
            Si alguien entra como <Pastilla rol={sim.rol} />
          </h3>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Cifra n={sim.vistas === 'todas' ? 'todas' : sim.vistas} etiqueta="Entradas visibles en el menú" />
            <Cifra n={sim.resumen.permitidas} etiqueta="Rutas de la API que puede llamar" tono="var(--danger)" />
            <Cifra n={sim.resumen.bloqueadas} etiqueta="Rutas que el backend le niega" tono="var(--success)" />
            <Cifra n={sim.resumen.rutas_fuera_del_menu} etiqueta="Rutas de módulos que NO están en su menú" tono="var(--danger)" />
            <Cifra n={sim.resumen.escrituras_fuera_del_menu} etiqueta="…y que además escriben datos" tono="var(--danger)" />
          </div>

          {fugas.length > 0 && (
            <div style={{
              marginTop: 12, padding: '11px 13px', background: 'var(--danger-bg)',
              border: '1.5px solid var(--danger-border)', borderRadius: 'var(--radius)',
            }}>
              <strong style={{ fontSize: 13, color: 'var(--danger)' }}>
                {fugas.length} módulo(s) ocultos en su menú, pero abiertos en la API
              </strong>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12, lineHeight: 1.5 }}>
                Ocultar la entrada del sidebar no impide la petición. Con el token de este rol y
                una consola del navegador, todo lo de abajo responde.
              </p>
            </div>
          )}

          <div style={{ marginTop: 10, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 620 }}>
              <thead>
                <tr>
                  {['Módulo', 'En su menú', 'Alcanza', 'Escrituras', 'Le niegan', 'Ejemplos de lo que sí responde'].map((h, i) => (
                    <th key={h} style={{
                      textAlign: i >= 1 && i <= 4 ? 'center' : 'left', padding: '7px 9px',
                      borderBottom: '1.5px solid var(--line)', fontSize: 10.5, textTransform: 'uppercase',
                      letterSpacing: '.04em', color: 'var(--muted)', whiteSpace: 'nowrap',
                    }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...fugas, ...alineados].map(m => (
                  <tr key={m.modulo} style={{ background: !m.en_el_menu && m.permitidas > 0 ? 'var(--danger-bg)' : undefined }}>
                    <td style={{ padding: '7px 9px', borderBottom: '1px solid var(--line)', fontWeight: 600 }}>{m.modulo}</td>
                    <td style={{ padding: '7px 9px', borderBottom: '1px solid var(--line)', textAlign: 'center' }}>
                      {m.en_el_menu
                        ? <span style={{ color: 'var(--success)', fontWeight: 700 }}>sí</span>
                        : <span className="muted">no</span>}
                    </td>
                    <td style={{ padding: '7px 9px', borderBottom: '1px solid var(--line)', textAlign: 'center',
                                 fontVariantNumeric: 'tabular-nums', fontWeight: 600,
                                 color: m.permitidas && !m.en_el_menu ? 'var(--danger)' : undefined }}>{m.permitidas}</td>
                    <td style={{ padding: '7px 9px', borderBottom: '1px solid var(--line)', textAlign: 'center',
                                 fontVariantNumeric: 'tabular-nums' }}>{m.escritura}</td>
                    <td style={{ padding: '7px 9px', borderBottom: '1px solid var(--line)', textAlign: 'center',
                                 fontVariantNumeric: 'tabular-nums',
                                 color: m.bloqueadas ? 'var(--success)' : 'var(--muted-2)' }}>{m.bloqueadas}</td>
                    <td style={{ padding: '7px 9px', borderBottom: '1px solid var(--line)', fontFamily: 'monospace',
                                 fontSize: 11, color: 'var(--muted)' }}>
                      {m.ejemplos?.length ? m.ejemplos.slice(0, 3).join('  ·  ') : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ── Solo soporte: aplicaciones y tope del plan ─────────────────────
          No la ve el dueño del negocio. Instalar una app se acuerda y se
          factura aparte; el tope de usuarios lo hace cumplir el backend. */}
      {esSoporte && (
        <>
          <h3 style={{ margin: '26px 0 8px', fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
            🛠️ Aplicaciones y límites
            <span style={{
              fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 999,
              background: 'var(--danger-bg)', border: '1px solid var(--danger-border)', color: 'var(--danger)',
            }}>SOLO SOPORTE</span>
          </h3>
          <p className="muted" style={{ margin: '0 0 12px', maxWidth: '76ch', fontSize: 12.5 }}>
            Esto no lo ve el cliente. Instalar una aplicación y crear usuarios por encima de su
            plan son cosas que se acuerdan y se facturan aparte — por eso pasan por aquí y no por
            su pantalla de Aplicaciones.
          </p>

          {/* Tope de usuarios del plan */}
          {(() => {
            const reales = asArray(usuarios).filter((u) => !esCuentaSoporte(u));
            const tope = limits?.maxUsers ?? null;
            const lleno = tope !== null && reales.length >= tope;
            return (
              <div style={{
                padding: '11px 13px', borderRadius: 'var(--radius)', marginBottom: 14,
                background: lleno ? 'var(--warning-bg)' : 'var(--panel-2)',
                border: `1px solid ${lleno ? 'var(--warning-border)' : 'var(--line)'}`,
              }}>
                <strong style={{ fontSize: 13 }}>
                  Usuarios: {reales.length}{tope !== null ? ` de ${tope}` : ''} · plan {planId}
                </strong>
                <p className="muted" style={{ margin: '3px 0 0', fontSize: 12 }}>
                  {tope === null
                    ? 'Este plan no tiene tope de usuarios.'
                    : lleno
                      ? 'El cliente ya no puede crear más por su cuenta: la pantalla se lo rechaza. Tú sí puedes, desde «Usuarios y roles», y queda anotado en la bitácora para facturarlo.'
                      : 'Todavía le quedan cupos de su plan; no hace falta que intervengas.'}
                  {' '}Las cuentas de soporte no cuentan para el tope.
                </p>
              </div>
            );
          })()}

          {/* Catálogo instalable */}
          {cargandoCat && <TableSkeleton rows={4} label="Cargando el catálogo…" />}
          {!cargandoCat && (
            <div style={{ maxHeight: 360, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 'var(--radius)' }}>
              {asArray(catalogo).map((app) => {
                const instalada = app.state === 'active' || app.state === 'paused';
                return (
                  <div key={app.slug} style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px',
                    borderBottom: '1px solid var(--line)',
                  }}>
                    <span style={{ fontSize: 17, width: 22, textAlign: 'center' }}>{app.icon || '📦'}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>
                        {app.name}
                        {!app.is_implemented && (
                          <span className="muted" style={{ fontSize: 11, fontWeight: 400 }}> · sin pantalla todavía</span>
                        )}
                      </div>
                      <div className="muted" style={{ fontSize: 11, fontFamily: 'monospace' }}>{app.slug}</div>
                    </div>
                    <span style={{
                      fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 999, whiteSpace: 'nowrap',
                      background: instalada ? 'var(--success-bg)' : 'var(--panel-3)',
                      border: `1px solid ${instalada ? 'var(--success-border)' : 'var(--line)'}`,
                      color: instalada ? 'var(--success)' : 'var(--muted)',
                    }}>{app.state === 'paused' ? 'PAUSADA' : instalada ? 'INSTALADA' : 'DISPONIBLE'}</span>
                    <Button
                      size="sm"
                      variant={instalada ? undefined : 'primary'}
                      disabled={ocupada === app.slug}
                      onClick={() => alternarApp(app)}
                    >
                      {ocupada === app.slug ? '…' : instalada ? 'Quitar' : 'Instalar'}
                    </Button>
                  </div>
                );
              })}
              {!catalogo.length && (
                <p className="muted" style={{ margin: 0, padding: '14px 12px', fontSize: 12.5 }}>
                  El catálogo vino vacío. Revisa que el seeder del MicroHub se haya ejecutado en esta instancia.
                </p>
              )}
            </div>
          )}
        </>
      )}

      <Modal
        open={verProtegidas} width="lg" title={`Rutas con regla de rol (${cobertura?.con_rol || 0})`}
        onClose={() => setVerProtegidas(false)}
        footer={<Button onClick={() => setVerProtegidas(false)}>Cerrar</Button>}
      >
        <p className="muted" style={{ marginTop: 0, fontSize: 12.5 }}>
          Son las únicas rutas de la API que comprueban quién llama. El resto responde a cualquier
          sesión válida, sea cual sea su rol.
        </p>
        <div style={{ maxHeight: 380, overflowY: 'auto', fontFamily: 'monospace', fontSize: 11.5, lineHeight: 1.8 }}>
          {asArray(cobertura?.rutas_protegidas).map((r, i) => (
            <div key={i} style={{ borderBottom: '1px solid var(--line)', padding: '2px 0' }}>{r}</div>
          ))}
        </div>
      </Modal>

      {dialogEl}
    </section>
  );
}

export default RoleSimulatorView;
