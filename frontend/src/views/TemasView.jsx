// ══════════════════════════════════════════════════════════════════════════
// TemasView — microapp «Temas»: elegir el aspecto del sistema.
//
// Un tema son DOS capas (ver services/temasService.js):
//   · familia  → la paleta completa, vive en styles.css
//   · variante → unos pocos tokens encima, que son DATO y no CSS
//
// Por eso una variante nueva no necesita desplegar el frontend: se guarda en
// los ajustes de la app instalada y se aplica en línea sobre <html>.
//
// Dos ámbitos, y la diferencia importa:
//   · «Para mí»       → la elección personal de siempre (navegador).
//   · «Para la empresa» → ajustes de la app instalada, que son por empresa y
//     por tanto los ven los cajeros. Solo el administrador.
// ══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, Badge, Button, useDialog, useToast } from '../core/shared.jsx';
import { configureApp } from '../services/microHubService.js';
import { getActiveVertical } from '../verticals/index.js';
import {
  ANCHOS_MENU, BARRAS, COMPOSICION_POR_DEFECTO, FAMILIAS, LADOS, LIENZOS, TOKENS, VARIANTES, SLUG_TEMAS,
  aplicarTema, familia as buscarFamilia, normalizarComposicion, previsualizarComposicion,
  sanearTokens, variante as buscarVariante,
} from '../services/temasService.js';

/* ── Vista previa: una maqueta diminuta del sistema ──────────────────────── */
//
// Pinta con los MISMOS tokens que se están editando, tomados de variables en
// línea del propio bloque. Así lo que se ve es lo que se aplicará, en vez de
// una imagen fija que envejece en cuanto alguien toca la hoja de estilos.

function Previsualizacion({ tokens, fam }) {
  const estilo = { ...tokens, background: 'var(--bg)', borderRadius: 'var(--radius, 12px)' };

  return (
    <div style={{ ...estilo, padding: 14, border: '1px solid var(--line,#e5e7eb)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <span style={{ width: 10, height: 10, borderRadius: 999, background: 'var(--primary)' }} />
        <strong style={{ fontSize: 12.5, color: 'var(--text)' }}>{fam?.label || 'Tema'}</strong>
        <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--muted)' }}>vista previa</span>
      </div>
      <div style={{
        background: 'var(--panel)', borderRadius: 'var(--radius, 12px)', padding: 12,
        border: '1px solid var(--line,#e5e7eb)', display: 'grid', gap: 8,
      }}>
        <div style={{ fontSize: 11, color: 'var(--muted)' }}>VENTA DEL DÍA</div>
        <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--text)' }}>S/ 1 248,50</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <span style={{
            background: 'var(--primary)', color: '#fff', fontSize: 11, fontWeight: 700,
            padding: '5px 12px', borderRadius: 'var(--radius, 10px)',
          }}>Cobrar</span>
          <span style={{
            background: 'transparent', color: 'var(--primary)', fontSize: 11, fontWeight: 700,
            padding: '5px 12px', borderRadius: 'var(--radius, 10px)',
            border: '1px solid var(--primary)',
          }}>Cancelar</span>
        </div>
      </div>
    </div>
  );
}

/* ── Maqueta del armazón ─────────────────────────────────────────────────── */
//
// Dibuja dónde queda cada cosa con la composición que se está editando. El
// cambio de verdad también se ve al instante en la pantalla real, pero un
// menú que salta de lado mientras lo eliges desorienta: esto deja mirar la
// consecuencia con calma antes de tocar nada.

function MaquetaArmazon({ comp }) {
  const c = normalizarComposicion(comp);
  const anchoMenu = { estrecho: 26, normal: 34, amplio: 44, iconos: 14 }[c.menu];
  const derecha = c.lado === 'derecha';
  const arriba = c.lado === 'arriba';

  const menu = (
    <div style={{
      width: arriba ? '100%' : anchoMenu,
      background: 'var(--panel)', border: '1px solid var(--line,#e5e7eb)',
      borderRadius: 6, padding: 4, gap: 3,
      display: arriba ? 'flex' : 'grid',
      alignContent: 'start', alignItems: 'center',
    }}>
      {[0, 1, 2, 3, 4, 5].slice(0, arriba ? 6 : 4).map(i => (
        <div key={i} style={{
          height: 6, borderRadius: 3,
          background: i === 1 ? 'var(--primary)' : 'var(--line,#e5e7eb)',
          width: arriba ? 16 : (c.menu === 'iconos' ? 6 : '100%'),
          flex: arriba ? '0 0 auto' : undefined,
          marginInline: !arriba && c.menu === 'iconos' ? 'auto' : 0,
        }} />
      ))}
    </div>
  );

  const contenido = (
    <div style={{ flex: 1, display: 'grid', gap: 4, minWidth: 0 }}>
      {c.barra !== 'oculta' && (
        <div style={{
          height: 10, borderRadius: 4, background: 'var(--panel)',
          border: '1px solid var(--line,#e5e7eb)',
          borderStyle: c.barra === 'suelta' ? 'dashed' : 'solid',
        }} />
      )}
      <div style={{
        flex: 1, minHeight: 54, borderRadius: 6, background: 'var(--panel)',
        border: '1px solid var(--line,#e5e7eb)',
        marginInline: c.lienzo === 'centrado' ? 10 : 0,
      }} />
    </div>
  );

  return (
    <div style={{
      display: 'flex', gap: 5, padding: 7, borderRadius: 8,
      background: 'var(--bg,#f4f7fa)', border: '1px solid var(--line,#e5e7eb)',
      flexDirection: arriba ? 'column' : (derecha ? 'row-reverse' : 'row'),
    }}>
      {menu}{contenido}
    </div>
  );
}

/* ── Vista ───────────────────────────────────────────────────────────────── */

export function TemasView({ toast: toastProp, currentUser }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [familiaId, setFamiliaId] = useState(FAMILIAS[0].id);
  const [varianteId, setVarianteId] = useState('original');
  const [propios, setPropios] = useState({});          // ajustes finos del usuario
  const [forzar, setForzar] = useState(false);
  const [comp, setComp] = useState(COMPOSICION_POR_DEFECTO);
  const [guardando, setGuardando] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [deLaEmpresa, setDeLaEmpresa] = useState(null); // lo que hay guardado hoy

  const esAdmin = (currentUser?.role || '') === 'admin';

  // Los tokens que se aplican = los de la variante, con los ajustes finos
  // encima. El orden importa: lo que el usuario tocó a mano gana.
  const tokens = useMemo(
    () => sanearTokens({ ...buscarVariante(varianteId).tokens, ...propios }),
    [varianteId, propios],
  );

  const fam = buscarFamilia(familiaId);
  const compN = normalizarComposicion(comp);

  // Previsualización EN VIVO sobre la aplicación entera. Es la gracia de todo
  // esto: un tema no se juzga en una tarjeta de 200 píxeles, se juzga viendo
  // la barra lateral, los botones y las tablas de verdad.
  useEffect(() => { aplicarTema(familiaId, tokens); }, [familiaId, tokens]);

  // La composición también se ve al instante. Y al salir de la pantalla se
  // retira la previa: si no, quien la deja a medias y se va al POS se lleva un
  // menú a la derecha que nunca guardó y no sabe cómo deshacer.
  useEffect(() => {
    previsualizarComposicion(comp);
    return () => previsualizarComposicion(null);
  }, [comp]);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const res = await apiFetch('/apphub/installed');
      const app = (res?.apps || []).find(a => a.slug === SLUG_TEMAS);
      const s = app?.settings || {};
      setDeLaEmpresa(s.familia || s.tokens ? s : null);
      if (s.familia && buscarFamilia(s.familia)) setFamiliaId(s.familia);
      if (s.variante) setVarianteId(s.variante);
      if (s.tokens) setPropios(sanearTokens(s.tokens));
      if (s.composicion) setComp(normalizarComposicion(s.composicion));
      setForzar(s.forzar === true);
    } catch (err) {
      toast('No se pudo leer la configuración guardada: ' + err.message, 'warning');
    } finally {
      setCargando(false);
    }
  }, [toast]);

  useEffect(() => { cargar(); }, [cargar]);

  // ¿Se tocó la composición respecto a lo guardado por la empresa?
  const composicionTocada = JSON.stringify(normalizarComposicion(comp))
    !== JSON.stringify(normalizarComposicion(deLaEmpresa?.composicion));

  const guardarParaMi = () => {
    try {
      // Misma llave que usa el selector de la barra lateral: elegir aquí y
      // elegir allí tienen que ser la misma acción, o el usuario acaba con dos
      // temas distintos según por dónde entró. La llave la declara el rubro
      // del build (botica_theme, market_theme_v1…), no se escribe a mano.
      const llave = getActiveVertical()?.theme?.storageKey;
      if (llave) localStorage.setItem(llave, familiaId);
    } catch { /* almacenamiento bloqueado */ }
    // La composición es de empresa y este botón no la guarda. Callarlo sería
    // dejar al usuario mirando una pantalla que vuelve atrás en cuanto recarga,
    // sin una sola pista de por qué.
    if (composicionTocada) {
      toast('Colores aplicados. La composición es de toda la empresa: guárdala con el otro botón.', 'warning');
    } else {
      toast('Tema aplicado para tu usuario.', 'success');
    }
  };

  const guardarParaLaEmpresa = async () => {
    const ok = await dialog.confirm({
      title: 'Aplicar a toda la empresa',
      text: forzar
        ? 'Todos verán este tema y no podrán cambiarlo desde su barra lateral. ¿Seguro?'
        : 'Será el tema por defecto de la empresa. Quien ya eligió el suyo lo conserva.',
    });
    if (!ok) return;

    setGuardando(true);
    try {
      await configureApp(SLUG_TEMAS, {
        settings: {
          familia: familiaId, variante: varianteId, tokens, forzar,
          composicion: normalizarComposicion(comp),
        },
      });
      toast('Tema guardado para la empresa.', 'success');
      await cargar();
    } catch (err) {
      toast(err.message, 'warning');
    } finally {
      setGuardando(false);
    }
  };

  const descartar = async () => {
    const ok = await dialog.confirm({
      title: 'Volver al tema original',
      text: 'Se quitan los ajustes de diseño y vuelve la paleta tal y como se diseñó.',
    });
    if (!ok) return;
    setVarianteId('original');
    setPropios({});
    toast('Ajustes de diseño descartados.', 'info');
  };

  return (
    <>
      {dialogEl}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>Temas</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              Elige la paleta del sistema y ajústala. Los cambios se ven al instante en toda la pantalla.
            </p>
          </div>
          <Button size="sm" onClick={cargar} disabled={cargando}>
            {cargando ? 'Cargando...' : 'Recargar'}
          </Button>
        </div>

        {deLaEmpresa && (
          <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
            La empresa tiene un tema guardado: <strong>{buscarFamilia(deLaEmpresa.familia)?.label || deLaEmpresa.familia}</strong>
            {deLaEmpresa.forzar ? ' · obligatorio para todos' : ' · como valor por defecto'}
          </p>
        )}

        {/* ── Familias ─────────────────────────────────────────────────── */}
        <h3 style={{ fontSize: 13, marginTop: 18, marginBottom: 8 }}>Paleta</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 10 }}>
          {FAMILIAS.map(f => (
            <button key={f.id} type="button" onClick={() => setFamiliaId(f.id)}
              style={{
                textAlign: 'left', padding: 12, cursor: 'pointer',
                borderRadius: 12,
                border: '1.5px solid ' + (familiaId === f.id ? 'var(--primary,#067a6f)' : 'var(--line,#e5e7eb)'),
                background: familiaId === f.id ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'transparent',
              }}>
              <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
                {f.muestra.map((c, i) => (
                  <span key={i} style={{ width: 22, height: 22, borderRadius: 6, background: c, border: '1px solid rgba(0,0,0,.08)' }} />
                ))}
                <span style={{ marginLeft: 'auto' }}>
                  <Badge type={f.tono === 'oscuro' ? 'info' : 'success'}>{f.tono}</Badge>
                </span>
              </div>
              <strong style={{ fontSize: 13.5 }}>{f.label}</strong>
              <p className="muted" style={{ fontSize: 11.5, margin: '2px 0 0' }}>{f.desc}</p>
            </button>
          ))}
        </div>

        {/* ── Variantes + previsualización ─────────────────────────────── */}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(220px,1fr)', gap: 16, marginTop: 20, alignItems: 'start' }}>
          <div>
            <h3 style={{ fontSize: 13, margin: '0 0 8px' }}>Variante</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {VARIANTES.map(v => (
                <button key={v.id} type="button"
                  onClick={() => { setVarianteId(v.id); setPropios({}); }}
                  title={v.desc}
                  style={{
                    padding: '7px 13px', borderRadius: 999, fontSize: 12.5, cursor: 'pointer',
                    fontWeight: varianteId === v.id ? 700 : 500,
                    border: '1.5px solid ' + (varianteId === v.id ? 'var(--primary,#067a6f)' : 'var(--line,#e5e7eb)'),
                    background: varianteId === v.id ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'transparent',
                    color: varianteId === v.id ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)',
                  }}>{v.label}</button>
              ))}
            </div>
            <p className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
              {buscarVariante(varianteId).desc}
            </p>

            {/* ── Composición ───────────────────────────────────────── */}
            <h3 style={{ fontSize: 13, margin: '18px 0 4px' }}>Composición</h3>
            <p className="muted" style={{ fontSize: 11.5, margin: '0 0 10px' }}>
              Dónde va cada cosa. Lo ves al instante mientras eliges. Esto lo fija la empresa
              para todos, aunque el color sea elección de cada uno: «el botón de arriba a la
              izquierda» tiene que significar lo mismo para quien lo dice por teléfono y para
              quien lo escucha.
            </p>
            <p style={{ fontSize: 11.5, margin: '0 0 10px', color: '#c2780a' }}>
              Se guarda con <strong>«Guardar para toda la empresa»</strong>. El botón de
              «Aplicar para mí» solo guarda los colores.
            </p>
            <div style={{ display: 'grid', gap: 12 }}>
              {[
                ['Menú', LADOS, 'lado'],
                ['Ancho del menú', ANCHOS_MENU, 'menu'],
                ['Barra superior', BARRAS, 'barra'],
                ['Contenido', LIENZOS, 'lienzo'],
              ].map(([titulo, opciones, clave]) => (
                <div key={clave}>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                    {titulo.toUpperCase()}
                  </label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                    {opciones.map(o => (
                      <button key={o.id} type="button" title={o.desc}
                        onClick={() => setComp(c => ({ ...c, [clave]: o.id }))}
                        style={{
                          padding: '6px 13px', borderRadius: 999, fontSize: 12.5, cursor: 'pointer',
                          fontWeight: compN[clave] === o.id ? 700 : 500,
                          border: '1.5px solid ' + (compN[clave] === o.id ? 'var(--primary,#067a6f)' : 'var(--line,#e5e7eb)'),
                          background: compN[clave] === o.id ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'transparent',
                          color: compN[clave] === o.id ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)',
                        }}>{o.label}</button>
                    ))}
                  </div>
                  <p className="muted" style={{ fontSize: 10.5, margin: '3px 0 0' }}>
                    {clave === 'menu' && compN.lado === 'arriba'
                      ? 'Con el menú arriba el ancho no aplica: la barra ocupa la fila entera y se desplaza de lado si no cabe.'
                      : opciones.find(o => o.id === compN[clave])?.desc}
                  </p>
                </div>
              ))}
            </div>
            <p className="muted" style={{ fontSize: 11, marginTop: 8 }}>
              En móvil el menú es un cajón aparte, así que el lado y el ancho no se aplican
              y la barra superior no se oculta.
            </p>

            <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>Ajuste fino</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12 }}>
              {TOKENS.map(tk => {
                const actual = tokens[tk.id] || '';
                return (
                  <div key={tk.id}>
                    <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                      {tk.label.toUpperCase()}
                    </label>
                    {tk.tipo === 'color' ? (
                      <div className="app-color">
                        <input type="color" value={/^#[0-9a-f]{6}$/i.test(actual) ? actual : '#000000'}
                          onChange={e => setPropios(p => ({ ...p, [tk.id]: e.target.value }))} />
                        <input value={actual} placeholder="heredado"
                          onChange={e => setPropios(p => ({ ...p, [tk.id]: e.target.value }))} />
                      </div>
                    ) : (
                      <input type="number" min={tk.min} max={tk.max}
                        value={parseInt(actual, 10) || ''} placeholder="heredado"
                        onChange={e => setPropios(p => ({ ...p, [tk.id]: e.target.value ? e.target.value + tk.unidad : '' }))} />
                    )}
                    <p className="muted" style={{ fontSize: 10.5, margin: '2px 0 0' }}>{tk.ayuda}</p>
                  </div>
                );
              })}
            </div>
          </div>

          <div style={{ position: 'sticky', top: 12 }}>
            <h3 style={{ fontSize: 13, margin: '0 0 8px' }}>Cómo se verá</h3>
            <Previsualizacion tokens={tokens} fam={fam} />
            <h3 style={{ fontSize: 13, margin: '14px 0 8px' }}>Dónde irá cada cosa</h3>
            <MaquetaArmazon comp={compN} />
            <p className="muted" style={{ fontSize: 11, marginTop: 8 }}>
              El resto de la pantalla ya cambió: mira la barra lateral y los botones.
            </p>
          </div>
        </div>

        {/* ── Guardar ──────────────────────────────────────────────────── */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 22, paddingTop: 14, borderTop: '1px solid var(--line,#e5e7eb)' }}>
          <Button size="sm" variant="primary" onClick={guardarParaMi}>Aplicar para mí</Button>
          {esAdmin && (
            <>
              <Button size="sm" onClick={guardarParaLaEmpresa} disabled={guardando}>
                {guardando ? 'Guardando...' : 'Guardar para toda la empresa'}
              </Button>
              <label className="app-check" style={{ display: 'flex', gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={forzar} onChange={e => setForzar(e.target.checked)} />
                <span>Obligatorio para todos</span>
              </label>
            </>
          )}
          <Button size="sm" onClick={descartar} style={{ marginLeft: 'auto' }}>Volver al original</Button>
        </div>

        {!esAdmin && (
          <p className="muted" style={{ fontSize: 11.5, marginTop: 8 }}>
            Puedes cambiar tu propio tema. El tema de toda la empresa lo define el administrador.
          </p>
        )}
      </section>
    </>
  );
}

export default TemasView;
