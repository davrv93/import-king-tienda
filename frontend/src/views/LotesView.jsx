// Inventario por lotes de ingreso con PEPS (docs/PLAN_TRABAJO_LOTES_PEPS.md).
// Ruta: «lotes» (tablero y lista) y «lotes/<id>» (detalle de un lote).

import '../styles/vistas/lotes.css';
import React, { useCallback, useRef, useState } from 'react';
import { useDialog, useToast } from '../core/shared.jsx';
import LotesTablero from '../components/lotes/LotesTablero.jsx';
import LoteDetalle from '../components/lotes/LoteDetalle.jsx';
import { NuevoLoteModal, SimularVentaModal } from '../components/lotes/LoteModales.jsx';

export default function LotesView({ toast: toastProp, navigate, routeParams }) {
  const ft = useToast();
  // Referencia estable: si `aviso` cambiara en cada render, las cargas que
  // dependen de él se dispararían en bucle.
  const toastRef = useRef(null);
  toastRef.current = toastProp || ft?.toast || null;
  const aviso = useCallback((msg, tipo = 'success') => toastRef.current?.(msg, tipo), []);
  const { dialog, dialogEl } = useDialog();
  const [modal, setModal] = useState(null);
  const [version, setVersion] = useState(0);
  const id = routeParams?.id ? Number(routeParams.id) : null;

  const ir = (loteId) => (typeof navigate === 'function' ? navigate('lotes', loteId ? { id: loteId } : undefined) : null);

  return (
    <>
      {dialogEl}
      {id ? (
        <LoteDetalle key={id} id={id} aviso={aviso} dialog={dialog} navigate={navigate} onVolver={() => { ir(null); setVersion((v) => v + 1); }} />
      ) : (
        <section className="panel span-12 lt-raiz">
          <LotesTablero aviso={aviso} recargar={version} onAbrir={ir} onNuevo={() => setModal('nuevo')} onSimular={() => setModal('simular')} />
        </section>
      )}
      <NuevoLoteModal open={modal === 'nuevo'} onClose={() => setModal(null)} aviso={aviso} dialog={dialog}
        onCreado={(nuevoId) => { setModal(null); if (nuevoId) ir(nuevoId); else setVersion((v) => v + 1); }} />
      <SimularVentaModal open={modal === 'simular'} onClose={() => setModal(null)}
        onIrAlPos={() => { setModal(null); if (typeof navigate === 'function') navigate('pos'); }} />
    </>
  );
}
