import React, { Suspense, useCallback, useEffect, useState } from 'react';
import * as Shared from '../../core/shared.jsx';
import { activarFlujo, pausarFlujo } from './flujosApi.js';
import '../../styles/flujos-whatsapp.css';

/* ════════════════════════════════════════════════════════════════════════════
 * «Pasar este menú a flujos» — en la pestaña «Menú del bot».
 *
 * Cada menú (clientes y gerencia) puede seguir CLÁSICO o funcionar como
 * FLUJO. Convertir genera el flujo en borrador: nada cambia hasta activarlo.
 * Con el flujo activo, el orquestador de evolution-go calla el menú clásico
 * de esa audiencia; al pausarlo («Volver al menú clásico»), vuelve el clásico.
 * ══════════════════════════════════════════════════════════════════════════ */

const FlujosBuilder = React.lazy(() => import('./FlujosBuilder.jsx'));

const TEXTOS = {
  cliente: { quien: 'los clientes', menu: 'el menú de clientes' },
  gerencia: { quien: 'el dueño y los números autorizados', menu: 'el menú del dueño' },
};

export function MenuAFlujo({ audiencia, toast = () => {}, dialog }) {
  const t = TEXTOS[audiencia] || TEXTOS.cliente;
  const [estado, setEstado] = useState(null); // respuesta de /avisos/flujos/menus
  const [ocupado, setOcupado] = useState(false);
  const [avisos, setAvisos] = useState([]);
  const [abierto, setAbierto] = useState(null); // flujo en el constructor

  const cargar = useCallback(async () => {
    try { setEstado(await Shared.apiFetch('/avisos/flujos/menus')); }
    catch (e) { setEstado({ disponible: false, mensaje: e.message }); }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const menu = estado?.[audiencia];
  const flujo = menu?.flujo || null;
  const activo = flujo?.estado === 'activo';

  const convertir = async () => {
    if (flujo) {
      const ok = await dialog.confirm({
        title: 'Volver a generar el flujo',
        text: `Se reemplaza el flujo «${flujo.nombre}» por lo que hoy tiene ${t.menu}. Los cambios que le hiciste en el constructor se pierden.`,
        confirmText: 'Sí, volver a generar', danger: true,
      });
      if (!ok) return;
    }
    setOcupado(true);
    try {
      const r = await Shared.apiFetch(`/avisos/flujos/menus/${audiencia}/convertir`, { method: 'POST', body: '{}' });
      setAvisos(Array.isArray(r?.avisos) ? r.avisos : []);
      toast(r?.creado ? 'Listo: el flujo quedó en borrador. Revísalo y actívalo cuando quieras.' : 'Flujo actualizado desde el menú.', 'success');
      await cargar();
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo pasar a flujo', text: e.message });
    } finally { setOcupado(false); }
  };

  const activar = async () => {
    const ok = await dialog.confirm({
      title: `¿Activar «${flujo.nombre}»?`,
      text: `Desde ahora a ${t.quien} les contesta este flujo y ${t.menu} clásico deja de contestar. Puedes volver al clásico cuando quieras.`,
      confirmText: 'Sí, activar',
    });
    if (!ok) return;
    setOcupado(true);
    try { await activarFlujo(flujo.id); toast('El menú ya funciona como flujo.', 'success'); await cargar(); }
    catch (e) { await dialog.alert({ icon: '⚠️', title: 'No se pudo activar', text: e.message }); }
    finally { setOcupado(false); }
  };

  const volverAlClasico = async () => {
    const ok = await dialog.confirm({
      title: 'Volver al menú clásico',
      text: `Se pausa el flujo y ${t.menu} clásico vuelve a contestar. El flujo queda guardado para después.`,
      confirmText: 'Sí, volver al clásico',
    });
    if (!ok) return;
    setOcupado(true);
    try { await pausarFlujo(flujo.id); toast('Volvió el menú clásico.', 'success'); await cargar(); }
    catch (e) { await dialog.alert({ icon: '⚠️', title: 'No se pudo pausar', text: e.message }); }
    finally { setOcupado(false); }
  };

  if (abierto) {
    return (
      <Suspense fallback={<div className="wa2-vacio">Cargando constructor…</div>}>
        <FlujosBuilder flujo={abierto} toast={toast} dialog={dialog}
          onVolver={() => setAbierto(null)} onGuardado={() => { setAbierto(null); cargar(); }} />
      </Suspense>
    );
  }

  if (estado === null) return <div className="wa2-linea">Revisando si este menú ya funciona como flujo…</div>;

  if (!estado.disponible) {
    return (
      <p className="wa2-linea">
        Los flujos no están disponibles en esta instancia ({estado.mensaje || 'sin motor de flujos'}). Sigue contestando {t.menu} clásico.
      </p>
    );
  }

  return (
    <div className="wa2-card-bd" aria-label={`Estado de ${t.menu}`}>
      <div className="wa2-bar">
        <span className="wa2-lbl">Cómo contesta</span>
        {activo
          ? <span className="wa2-chip ok">Funciona como flujo</span>
          : flujo
            ? <span className="wa2-chip warn">Clásico · flujo en {flujo.estado}</span>
            : <span className="wa2-chip">Menú clásico</span>}
        <span className="sp" />
        {flujo && <Shared.Button size="sm" onClick={() => setAbierto(flujo)} disabled={ocupado}>Abrir en el constructor</Shared.Button>}
        {flujo && !activo && <Shared.Button size="sm" variant="primary" onClick={activar} disabled={ocupado}>Activar el flujo</Shared.Button>}
        {activo && <Shared.Button size="sm" onClick={volverAlClasico} disabled={ocupado}>Volver al menú clásico</Shared.Button>}
        {!activo && (
          <Shared.Button size="sm" variant={flujo ? 'ghost' : 'primary'} onClick={convertir} disabled={ocupado}>
            {ocupado ? 'Un momento…' : flujo ? 'Volver a generar' : 'Pasar este menú a flujos'}
          </Shared.Button>
        )}
      </div>
      <p className="wa2-linea">
        {activo
          ? `A ${t.quien} les contesta el flujo «${flujo.nombre}». Lo que cambies aquí en el menú clásico no se nota hasta que vuelvas a él (o lo generes de nuevo).`
          : flujo
            ? `El flujo «${flujo.nombre}» está listo pero no contesta todavía: sigue ${t.menu} clásico hasta que lo actives.`
            : `Hoy contesta ${t.menu} clásico. Pasarlo a flujos crea una copia editable en el constructor, en borrador: nada cambia hasta que la actives.`}
      </p>
      {avisos.length > 0 && (
        <div className="wa2-note" role="status">
          <ul className="wfl-fallos">{avisos.map(a => <li key={a}>{a}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

export default MenuAFlujo;
