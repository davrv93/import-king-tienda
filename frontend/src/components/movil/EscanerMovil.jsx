// ══════════════════════════════════════════════════════════════════════════
// EscanerMovil — leer el código de barras con la cámara del teléfono.
//
// El POS de escritorio da por hecho un lector USB que teclea el código en el
// buscador. En el celular no hay lector: hay cámara. La mesa «Punto de venta»
// del lienzo pone el botón de escanear al lado del buscador, a 52px.
//
// Usa `BarcodeDetector` del navegador (Chrome y Edge en Android, Safari 17+
// con la bandera). Donde no existe, el botón no se ofrece: el cajero teclea o
// usa el lector. Nada de librerías de decodificación: pesan más que el POS.
// ══════════════════════════════════════════════════════════════════════════
import React, { useEffect, useRef, useState } from 'react';
import { HojaMovil } from '../ui.jsx';

const FORMATOS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'];

export function escanerDisponible() {
  try {
    return typeof window !== 'undefined'
      && 'BarcodeDetector' in window
      && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  } catch {
    return false;
  }
}

export function EscanerMovil({ open, onClose, onCodigo }) {
  const videoRef = useRef(null);
  const [estado, setEstado] = useState('pidiendo'); // pidiendo | leyendo | sin-camara

  useEffect(() => {
    if (!open) return undefined;
    let vivo = true;
    let stream = null;
    let temporizador = null;
    setEstado('pidiendo');

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (!vivo) { stream.getTracks().forEach((t) => t.stop()); return; }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => {});
        setEstado('leyendo');
        const detector = new window.BarcodeDetector({ formats: FORMATOS });
        let ocupado = false;
        temporizador = setInterval(async () => {
          if (!vivo || ocupado || !videoRef.current || videoRef.current.readyState < 2) return;
          ocupado = true;
          try {
            const codigos = await detector.detect(videoRef.current);
            const primero = codigos?.find((c) => c.rawValue);
            if (primero && vivo) {
              try { navigator.vibrate?.(40); } catch { /* sin vibración */ }
              onCodigo?.(String(primero.rawValue).trim());
            }
          } catch {
            // Un cuadro que no se pudo leer no es un error: se intenta el siguiente.
          } finally {
            ocupado = false;
          }
        }, 220);
      } catch {
        if (vivo) setEstado('sin-camara');
      }
    })();

    return () => {
      vivo = false;
      if (temporizador) clearInterval(temporizador);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <HojaMovil open={open} title="Escanear código" onClose={onClose} className="mv-escaner">
      <div className="mv-escaner-visor">
        <video ref={videoRef} playsInline muted autoPlay />
        <span className="mv-escaner-marco" aria-hidden="true" />
      </div>
      {estado === 'pidiendo' && <p className="mv-escaner-texto">Pidiendo permiso para usar la cámara…</p>}
      {estado === 'leyendo' && <p className="mv-escaner-texto">Apunta al código de barras. Se lee solo.</p>}
      {estado === 'sin-camara' && (
        <p className="mv-escaner-texto mv-escaner-fallo">No se pudo abrir la cámara. Revisa el permiso del navegador o teclea el código en el buscador.</p>
      )}
    </HojaMovil>
  );
}

export default EscanerMovil;
