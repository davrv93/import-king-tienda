import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { usePermission } from '../core/permissions.js';
import { useRouteTab } from '../core/routeState.js';
import { ProcesadorWhatsApp } from './AvisosProcesador.jsx';

const { apiFetch, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Avisos por WhatsApp — pantalla de configuración.
 *
 * ORDEN DE LECTURA. El estado del canal va ARRIBA y ocupa el ancho completo
 * porque manda sobre todo lo demás: con la sesión caída, cada interruptor de
 * abajo es decorativo. Quien no ve eso primero enciende avisos, no recibe nada
 * y concluye que el módulo no funciona.
 *
 * DUEÑO ANTES QUE CLIENTE. Los avisos al dueño se mandan a su propio teléfono:
 * el peor caso es molestarse a sí mismo. Los del cliente van a un TERCERO, y
 * ahí el peor caso es un reporte que cuesta el número de la botica. Por eso van
 * en un bloque aparte, después, con la advertencia de consentimiento y baja
 * delante — y encenderlos pide una confirmación explícita.
 *
 * PROBAR. Es la función que convence: manda un ejemplo con DATOS REALES al
 * teléfono del dueño y le muestra el texto exacto que salió. El backend puede
 * responder 200 sin `texto` cuando hoy no hay datos reales para ese aviso; eso
 * NO es un fallo (es la política de no inventar datos) y se presenta como
 * información, no como error.
 * ══════════════════════════════════════════════════════════════════════════ */

const CONSOLA_URL = 'https://pjgfactsalud.com.pe/wa/consola';

const TABS = [
  { id: 'menu',     label: 'Menú del bot' },
  { id: 'equipo',   label: 'Equipo y permisos' },
  { id: 'avisos',   label: 'Catálogo de avisos' },
  { id: 'bitacora', label: 'Bitácora de envíos' },
];

// Pestañas de la v2 (AvisosWhatsAppV2View) con equivalente en esta pantalla.
const TABS_DE_V2 = { ajustes: 'equipo', vinculacion: 'equipo', reglas: 'equipo' };

// La frecuencia se dice con palabras del negocio, no con la clave técnica: al
// boticario «continuo» no le dice nada, «vigilancia continua» sí.
const FRECUENCIAS = {
  evento:   { corta: 'Al ocurrir',   larga: 'Sale en cuanto pasa el hecho' },
  diario:   { corta: 'Una vez al día', larga: 'Se agrupa y sale una vez al día' },
  mediodia: { corta: 'A las 12:30',  larga: 'Todos los días al mediodía (hora de Lima)' },
  diario_12: { corta: 'A las 12:00', larga: 'Todos los días a las 12 en punto (hora de Lima)' },
  cortes:   { corta: '1 p. m. y 6 p. m.', larga: 'Se agrupa y sale en dos cortes al día' },
  continuo: { corta: 'Continuo',     larga: 'Vigilancia permanente' },
};

// Estados de la bitácora. Cada uno lleva PALABRA propia: el color solo refuerza.
const ESTADOS = {
  pendiente:  { palabra: 'En cola',    clase: 'warn' },
  enviando:   { palabra: 'Saliendo',   clase: 'warn' },
  enviado:    { palabra: 'Entregado',  clase: 'ok' },
  error:      { palabra: 'Falló',      clase: 'bad' },
  descartado: { palabra: 'Descartado', clase: 'off' },
};

const CSS = `
.wav { display: flex; flex-direction: column; gap: 14px; }

/* ── Estado del canal: la tarjeta que manda ──
   Ocupa el ancho completo y se tiñe con el estado real. El borde grueso a la
   izquierda es lo que se ve de reojo desde cualquier punto de la pantalla. */
.wav-canal { background: var(--panel); border: 1px solid var(--line); border-left: 4px solid var(--line-strong);
  border-radius: var(--radius); box-shadow: var(--shadow-sm); padding: 16px 18px;
  display: flex; align-items: flex-start; gap: 14px; flex-wrap: wrap; }
.wav-canal.ok   { border-left-color: #047857; }
.wav-canal.warn { border-left-color: #c2780a; }
.wav-canal.bad  { border-left-color: #b3122e; }
.wav-canal.off  { border-left-color: var(--line-strong); }
.wav-canal-ico { width: 40px; height: 40px; flex-shrink: 0; border-radius: 11px; display: grid;
  place-items: center; background: var(--panel-2); border: 1px solid var(--line); }
.wav-canal.ok   .wav-canal-ico { color: #047857; border-color: rgba(4,120,87,.28);  background: rgba(4,120,87,.07); }
.wav-canal.warn .wav-canal-ico { color: #c2780a; border-color: rgba(194,120,10,.28); background: rgba(194,120,10,.07); }
.wav-canal.bad  .wav-canal-ico { color: #b3122e; border-color: rgba(179,18,46,.28);  background: rgba(179,18,46,.07); }
.wav-canal.off  .wav-canal-ico { color: var(--muted); }
.wav-canal-txt { flex: 1 1 320px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.wav-canal-tag { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start;
  font-size: 10px; font-weight: 800; letter-spacing: .6px; border-radius: 999px; padding: 3px 9px;
  border: 1px solid var(--line); color: var(--muted); background: var(--panel-2); }
.wav-canal.ok   .wav-canal-tag { color: #047857; border-color: rgba(4,120,87,.28);  background: rgba(4,120,87,.08); }
.wav-canal.warn .wav-canal-tag { color: #c2780a; border-color: rgba(194,120,10,.28); background: rgba(194,120,10,.08); }
.wav-canal.bad  .wav-canal-tag { color: #b3122e; border-color: rgba(179,18,46,.28);  background: rgba(179,18,46,.08); }
.wav-canal-txt b { font-size: 15px; font-weight: 800; line-height: 1.3; }
.wav-canal-txt p { margin: 0; font-size: 12px; color: var(--text-2); line-height: 1.55; max-width: 62ch; }
.wav-canal-meta { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 4px; }
.wav-canal-meta div { display: flex; flex-direction: column; gap: 1px; }
.wav-canal-meta .k { font-size: 9.5px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }
.wav-canal-meta .v { font-size: 12px; font-weight: 650; color: var(--text); font-variant-numeric: tabular-nums; }
.wav-canal-meta .v.dim { color: var(--muted-2); font-weight: 500; }
.wav-canal-act { display: flex; flex-direction: column; align-items: flex-end; gap: 9px; flex: 0 0 auto; }

/* Enlace a la consola de vinculación: es una ACCIÓN, no un pie de página. */
.wav-link { display: inline-flex; align-items: center; gap: 7px; min-height: 44px; box-sizing: border-box;
  border: 1.5px solid var(--primary); border-radius: var(--radius-sm); background: var(--primary-bg);
  color: var(--primary); font-family: inherit; font-size: 12.5px; font-weight: 700;
  padding: 0 15px; text-decoration: none; cursor: pointer; }
.wav-link:hover { background: var(--panel); }
.wav-link:focus-visible { outline: none; box-shadow: var(--focus); }

/* ── Botones ── */
.wav-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px;
  box-sizing: border-box; border: 1.5px solid var(--line); border-radius: var(--radius-sm);
  background: var(--panel); color: var(--text-2); font-family: inherit; font-size: 12.5px;
  font-weight: 650; padding: 0 15px; cursor: pointer; }
.wav-btn svg { stroke: var(--muted); flex-shrink: 0; }
.wav-btn:hover:not(:disabled) { border-color: var(--primary); color: var(--primary); }
.wav-btn:hover:not(:disabled) svg { stroke: var(--primary); }
.wav-btn:focus-visible { outline: none; box-shadow: var(--focus); }
.wav-btn:disabled { opacity: .45; cursor: not-allowed; }
.wav-btn.primary { border-color: var(--primary); background: var(--primary); color: #fff; font-weight: 750; }
.wav-btn.primary svg { stroke: #fff; }
.wav-btn.primary:hover:not(:disabled) { filter: brightness(1.06); color: #fff; }

/* ── Pestañas ── */
.wav-tabs { display: flex; background: var(--panel-2); border: 1px solid var(--line);
  border-radius: var(--radius-sm); padding: 3px; align-self: flex-start; }
.wav-tabs button { border: 0; background: none; min-height: 38px; padding: 0 15px; border-radius: 8px;
  font-family: inherit; font-size: 12.5px; font-weight: 650; color: var(--muted); cursor: pointer; }
.wav-tabs button.on { background: var(--panel); color: var(--primary); font-weight: 750;
  box-shadow: 0 1px 3px rgba(15,23,42,.08); }
.wav-tabs button:focus-visible { outline: none; box-shadow: var(--focus); }

/* ── Bloques de avisos ── */
.wav-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; display: flex; flex-direction: column; }
.wav-card-hd { padding: 13px 16px; border-bottom: 1px solid var(--line); display: flex;
  align-items: flex-start; gap: 11px; }
.wav-card-hd svg { stroke: var(--muted); flex-shrink: 0; margin-top: 2px; }
.wav-card-hd-txt { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.wav-card-hd b { font-size: 13.5px; font-weight: 750; }
.wav-card-hd span { font-size: 11.5px; color: var(--muted); line-height: 1.5; }

/* La advertencia de los avisos a clientes va DENTRO de su bloque y antes de la
   primera fila: si estuviera al pie, se encendería el interruptor sin leerla. */
.wav-warn { margin: 0; padding: 12px 16px; border-bottom: 1px solid var(--line);
  background: rgba(194,120,10,.06); display: flex; gap: 10px; align-items: flex-start; }
.wav-warn svg { stroke: #c2780a; flex-shrink: 0; margin-top: 1px; }
.wav-warn-txt { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.wav-warn-txt b { font-size: 11.5px; font-weight: 800; letter-spacing: .3px; color: #c2780a; }
.wav-warn-txt span { font-size: 11.5px; color: var(--text-2); line-height: 1.55; }

.wav-row { padding: 14px 16px; border-bottom: 1px solid var(--line); display: flex;
  align-items: center; gap: 14px; }
.wav-row:last-child { border-bottom: 0; }
.wav-row-txt { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.wav-row-tit { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wav-row-tit b { font-size: 13px; font-weight: 750; }
.wav-freq { font-size: 9.5px; font-weight: 800; letter-spacing: .4px; border-radius: 5px; padding: 2px 7px;
  color: var(--muted); background: var(--panel-2); border: 1px solid var(--line); white-space: nowrap; }
.wav-row-txt p { margin: 0; font-size: 11.5px; color: var(--text-2); line-height: 1.55; max-width: 74ch; }
.wav-row-act { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; }

/* ── Interruptor ──
   Checkbox REAL escondido bajo una pista: así funciona con teclado (Tab +
   Espacio) y con lector de pantalla sin reimplementar nada, y el foco se pinta
   sobre la pista con la misma sombra del sistema. El estado se dice también
   con PALABRA, porque «verde» no es una respuesta para quien no distingue el
   color ni para quien mira la pantalla de reojo. */
.wav-sw { display: inline-flex; align-items: center; gap: 9px; min-height: 44px; cursor: pointer;
  user-select: none; }
.wav-sw input { position: absolute; opacity: 0; width: 0; height: 0; }
.wav-sw-t { position: relative; width: 42px; height: 24px; flex-shrink: 0; border-radius: 999px;
  background: var(--panel-3); border: 1px solid var(--line-strong); transition: background .15s, border-color .15s; }
.wav-sw-t i { position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%;
  background: var(--panel); box-shadow: 0 1px 3px rgba(15,23,42,.28); transition: transform .15s; }
.wav-sw input:checked + .wav-sw-t { background: #047857; border-color: #047857; }
.wav-sw input:checked + .wav-sw-t i { transform: translateX(18px); }
.wav-sw input:focus-visible + .wav-sw-t { outline: none; box-shadow: var(--focus); }
.wav-sw input:disabled + .wav-sw-t { opacity: .45; }
.wav-sw input:disabled ~ .wav-sw-w { opacity: .55; }
.wav-sw:has(input:disabled) { cursor: not-allowed; }
.wav-sw-w { font-size: 11.5px; font-weight: 700; color: var(--muted); width: 62px; }
.wav-sw input:checked ~ .wav-sw-w { color: #047857; }

/* ── Ajustes del canal (plegado: se tocan una vez y no se vuelven a mirar) ── */
.wav-cfg { border-top: 1px solid var(--line); padding: 13px 16px; display: flex; gap: 12px;
  align-items: flex-end; flex-wrap: wrap; background: var(--panel-2); }
.wav-f { display: flex; flex-direction: column; gap: 5px; flex: 1 1 190px; min-width: 0; }
.wav-f label { font-size: 10px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }
.wav-f input { width: 100%; box-sizing: border-box; min-height: 44px; border: 1.5px solid var(--line-strong);
  border-radius: var(--radius-sm); padding: 0 12px; background: var(--panel); font: inherit; font-size: 12.5px;
  font-weight: 600; color: var(--text); outline: none; }
.wav-f input:focus { border-color: var(--primary); box-shadow: var(--focus); }
.wav-f small { font-size: 10.5px; color: var(--muted-2); line-height: 1.45; }

/* ── Bitácora ── */
.wav-tbl { width: 100%; border-collapse: collapse; }
.wav-tbl th { text-align: left; font-size: 9.5px; font-weight: 800; letter-spacing: .5px; color: var(--muted);
  padding: 9px 14px; border-bottom: 1px solid var(--line); background: var(--panel-2); white-space: nowrap; }
.wav-tbl td { font-size: 12px; padding: 10px 14px; border-bottom: 1px solid var(--line);
  vertical-align: top; color: var(--text-2); }
.wav-tbl tr:last-child td { border-bottom: 0; }
.wav-tbl td.num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.wav-tbl td b { font-weight: 700; color: var(--text); }
.wav-est { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; font-weight: 800;
  border-radius: 999px; padding: 3px 10px; border: 1px solid var(--line); color: var(--muted);
  background: var(--panel-2); white-space: nowrap; }
.wav-est.ok   { color: #047857; border-color: rgba(4,120,87,.26);  background: rgba(4,120,87,.08); }
.wav-est.warn { color: #c2780a; border-color: rgba(194,120,10,.26); background: rgba(194,120,10,.08); }
.wav-est.bad  { color: #b3122e; border-color: rgba(179,18,46,.26);  background: rgba(179,18,46,.08); }
.wav-est.off  { color: #6d28d9; border-color: rgba(109,40,217,.24); background: rgba(109,40,217,.07); }
.wav-err { display: block; margin-top: 3px; font-size: 10.5px; color: #b3122e; line-height: 1.45;
  max-width: 46ch; }

/* ── Vinculación del teléfono ──
   Va antes del catálogo porque es el requisito de todo lo demás: sin teléfono
   vinculado, cada interruptor de abajo es una promesa vacía. */
.wav-vinc-body { padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.wav-vinc-cab { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.wav-vinc-est { margin: 0; display: inline-flex; align-items: center; gap: 8px;
  font-size: 12.5px; font-weight: 750; border: 1px solid var(--line); border-radius: 999px;
  padding: 6px 13px; background: var(--panel-2); color: var(--muted); }
.wav-vinc-est.ok   { color: #047857; border-color: rgba(4,120,87,.28);  background: rgba(4,120,87,.08); }
.wav-vinc-est.warn { color: #c2780a; border-color: rgba(194,120,10,.28); background: rgba(194,120,10,.08); }
.wav-vinc-est.bad  { color: #b3122e; border-color: rgba(179,18,46,.28);  background: rgba(179,18,46,.08); }
.wav-punto { width: 9px; height: 9px; border-radius: 999px; background: currentColor; flex-shrink: 0; }
.wav-num { font-size: 21px; font-weight: 800; letter-spacing: .6px; font-variant-numeric: tabular-nums;
  color: var(--text); }
.wav-vinc-p { margin: 0; font-size: 12px; color: var(--text-2); line-height: 1.6; max-width: 74ch; }
.wav-vinc-p b { color: var(--text); }

/* Las dos vías conviven a la vista, sin pestañas: el código escrito es la
   opción de quien no puede escanear, y esconderlo tras una pestaña la
   convierte en un camino que hay que descubrir. */
.wav-vias { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
.wav-via { border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--panel-2);
  padding: 14px; display: flex; flex-direction: column; gap: 11px; }
.wav-via h4 { margin: 0; font-size: 12.5px; font-weight: 800; color: var(--text); }
.wav-via ol { margin: 0; padding-left: 18px; font-size: 11.5px; color: var(--text-2); line-height: 1.65; }
.wav-via ol strong { color: var(--text); }
.wav-qr { align-self: center; width: 236px; height: 236px; max-width: 100%; background: #fff;
  border: 1px solid var(--line); border-radius: 12px; padding: 10px; box-sizing: border-box; }

/* Encabezado de cada vía con la etiqueta de A QUIÉN sirve.
   Un usuario tecleó el código de ocho caracteres en un teléfono distinto al
   número asociado: no podía funcionar nunca y la pantalla no se lo decía en
   ninguna parte. La etiqueta va pegada al título, no en una nota al pie. */
.wav-via-hd { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wav-tag { font-size: 9.5px; font-weight: 800; letter-spacing: .45px; border-radius: 999px;
  padding: 3px 9px; border: 1px solid var(--line); color: var(--muted); background: var(--panel);
  white-space: nowrap; }
.wav-tag.ok   { color: #047857; border-color: rgba(4,120,87,.28);  background: rgba(4,120,87,.08); }
.wav-tag.warn { color: #c2780a; border-color: rgba(194,120,10,.28); background: rgba(194,120,10,.08); }

/* Indicador de «esto está vivo», en lugar de la vieja cuenta atrás.
   No dice cuánto falta —WhatsApp no lo dice y fingirlo fue justo el error—,
   dice que la pantalla está trayendo el código bueno y cuántas veces ya lo
   renovó sola. El punto late para que se vea sin leer. */
.wav-vivo { margin: 0; display: flex; align-items: center; justify-content: center; gap: 7px;
  flex-wrap: wrap; text-align: center; font-size: 11px; color: var(--muted); line-height: 1.5; }
.wav-vivo .wav-punto { background: #047857; animation: wav-late 1.8s ease-in-out infinite; }
.wav-vivo.roto { color: #c2780a; }
.wav-vivo.roto .wav-punto { background: #c2780a; animation: none; }
@keyframes wav-late { 0%, 100% { opacity: 1; } 50% { opacity: .22; } }
@media (prefers-reduced-motion: reduce) { .wav-vivo .wav-punto { animation: none; } }

/* Hueco del QR mientras llega el primero. Reserva el sitio a propósito: sin
   él la columna pega un salto de 236 px justo cuando el ojo está puesto ahí. */
.wav-qr-hueco { align-self: center; width: 236px; height: 236px; max-width: 100%; box-sizing: border-box;
  border: 1.5px dashed var(--line-strong); border-radius: 12px; display: grid; place-items: center;
  padding: 18px; text-align: center; font-size: 11.5px; color: var(--muted); line-height: 1.55; }

/* Consejo antes de apuntar la cámara. Ámbar y no rojo: no ha fallado nada,
   es lo que hay que saber ANTES de escanear. */
.wav-tip { margin: 0; display: flex; gap: 9px; align-items: flex-start; padding: 10px 12px;
  border-radius: var(--radius-sm); border: 1px solid rgba(194,120,10,.28);
  background: rgba(194,120,10,.07); }
.wav-tip svg { stroke: #c2780a; flex-shrink: 0; margin-top: 1px; }
.wav-tip span { font-size: 11px; color: var(--text-2); line-height: 1.55; }
.wav-tip b { color: var(--text); font-weight: 750; }

/* Paso previo: el número. Bloque propio porque es una decisión, no un campo
   más — y se toma ANTES de crear nada en el servidor de mensajería. */
.wav-paso { border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--panel-2);
  padding: 14px; display: flex; flex-direction: column; gap: 11px; max-width: 620px; }
.wav-paso h4 { margin: 0; font-size: 12.5px; font-weight: 800; color: var(--text); }
.wav-paso-act { display: flex; gap: 10px; flex-wrap: wrap; }

/* El código se lee en voz alta y se teclea en otro aparato: grande, espaciado
   y con foco al aparecer. */
.wav-cod { margin: 0; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 28px;
  font-weight: 700; letter-spacing: 7px; text-align: center; padding: 16px 8px; color: var(--text);
  background: var(--panel); border: 2px dashed var(--line-strong); border-radius: 12px; user-select: all;
  word-break: break-all; }
.wav-cod:focus-visible { outline: none; box-shadow: var(--focus); }
.wav-vinc-err { margin: 0; font-size: 11.5px; color: #b3122e; line-height: 1.55; }

/* ── Interruptor de motor ──
   El programa que habla con WhatsApp por esta botica. No es un ajuste de
   usuario: al cambiarlo se pierde la sesión y hay que volver a escanear, así
   que la pantalla lo dice ANTES y pide confirmación si hoy hay teléfono. */
.wav-mot { border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--panel-2);
  padding: 14px; display: flex; flex-direction: column; gap: 11px; }
.wav-mot-hd { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wav-mot-hd b { font-size: 12.5px; font-weight: 800; color: var(--text); }
.wav-mot-op { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.wav-mot-btn { display: flex; flex-direction: column; align-items: flex-start; gap: 5px;
  text-align: left; font: inherit; cursor: pointer; min-height: 44px; padding: 11px 13px;
  border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--panel); }
.wav-mot-btn b { display: flex; align-items: center; gap: 7px; flex-wrap: wrap;
  font-size: 12px; font-weight: 800; color: var(--text); }
.wav-mot-btn span { font-size: 11px; line-height: 1.5; color: var(--muted); }
.wav-mot-btn:hover:not(:disabled) { border-color: var(--primary); }
.wav-mot-btn:focus-visible { outline: none; box-shadow: var(--focus); }
.wav-mot-btn[aria-checked="true"] { border-color: var(--primary); }
.wav-mot-btn[aria-checked="true"] b { color: var(--primary); }
.wav-mot-btn:disabled { opacity: .5; cursor: not-allowed; }
@media (max-width: 640px) { .wav-mot-op { grid-template-columns: minmax(0, 1fr); } }
.wav-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

/* ── Vacíos y carga ── */
.wav-empty { padding: 42px 24px; display: flex; flex-direction: column; align-items: center; gap: 8px; }
.wav-empty > svg { stroke: var(--line-strong); }
.wav-empty b { font-size: 13.5px; font-weight: 750; }
.wav-empty p { margin: 0; max-width: 400px; text-align: center; font-size: 11.5px; color: var(--muted);
  line-height: 1.55; }
.wav-loading { padding: 34px 16px; text-align: center; font-size: 12px; color: var(--muted); }

/* ── Resultado de «Probar» ── */
.wav-prueba { display: flex; flex-direction: column; gap: 12px; }
.wav-prueba .lab { font-size: 10px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }
.wav-msg { background: var(--panel-2); border: 1px solid var(--line); border-radius: 12px;
  padding: 12px 14px; font-size: 12.5px; line-height: 1.6; white-space: pre-wrap; word-break: break-word;
  color: var(--text); }
.wav-prueba p { margin: 0; font-size: 12px; color: var(--text-2); line-height: 1.55; }

@media (max-width: 820px) {
  .wav-row { flex-wrap: wrap; }
  .wav-row-act { width: 100%; justify-content: space-between; }
  .wav-canal-act { align-items: flex-start; width: 100%; }
  .wav-vias { grid-template-columns: 1fr; }
}
`;

/* ── Iconografía en línea (SVG, nunca emoji). El color lo pone el CSS. ── */
const svgBase = {
  viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2,
  strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
};

const IcoChat = (
  <svg {...svgBase} width="21" height="21">
    <path d="M21 11.5a8.4 8.4 0 01-9 8.4 9 9 0 01-4.2-1L3 20l1.2-4.3A8.4 8.4 0 0112 3.1a8.4 8.4 0 019 8.4z" />
  </svg>
);
const IcoAlerta = (
  <svg {...svgBase} width="21" height="21">
    <path d="M12 9v4M12 17h.01" />
    <path d="M10.3 3.9L2.6 17a2 2 0 001.7 3h15.4a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
  </svg>
);
const IcoAlertaChica = (
  <svg {...svgBase} width="15" height="15">
    <path d="M12 9v4M12 17h.01" />
    <path d="M10.3 3.9L2.6 17a2 2 0 001.7 3h15.4a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
  </svg>
);
const IcoApagado = (
  <svg {...svgBase} width="21" height="21">
    <path d="M12 3v9" /><path d="M18.4 6.6a9 9 0 11-12.8 0" />
  </svg>
);
const IcoTienda = (
  <svg {...svgBase} width="17" height="17">
    <path d="M3 9l1.5-5h15L21 9" /><path d="M4 9v11h16V9" /><path d="M9 20v-6h6v6" />
  </svg>
);
const IcoPersonas = (
  <svg {...svgBase} width="17" height="17">
    <path d="M16 20v-1.5a4 4 0 00-4-4H6a4 4 0 00-4 4V20" /><circle cx="9" cy="7" r="3.5" />
    <path d="M22 20v-1.5a4 4 0 00-3-3.9" /><path d="M16.5 3.7a4 4 0 010 6.6" />
  </svg>
);
const IcoEnviar = (
  <svg {...svgBase} width="14" height="14">
    <path d="M21 3L10.5 13.5" /><path d="M21 3l-6.8 18-3.7-7.5L3 9.8 21 3z" />
  </svg>
);
const IcoEnlace = (
  <svg {...svgBase} width="14" height="14">
    <path d="M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7" />
    <path d="M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7L12.2 19" />
  </svg>
);
const IcoRecargar = (
  <svg {...svgBase} width="14" height="14">
    <path d="M20 11a8 8 0 10-1.9 6.3" /><path d="M20 4v6h-6" />
  </svg>
);
const IcoTelefono = (
  <svg {...svgBase} width="21" height="21">
    <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" /><path d="M11 18.5h2" />
  </svg>
);
const IcoDesvincular = (
  <svg {...svgBase} width="14" height="14">
    <path d="M9.5 14.5l-1.7 1.7a5 5 0 01-7-7l1.7-1.7" />
    <path d="M14.5 9.5l1.7-1.7a5 5 0 017 7l-1.7 1.7" />
    <path d="M2 2l20 20" />
  </svg>
);
const IcoBandeja = (
  <svg {...svgBase} width="34" height="34" strokeWidth="1.5">
    <path d="M3 13h5l1.6 3h4.8L16 13h5" />
    <path d="M5.5 5h13l2.5 8v6H3v-6l2.5-8z" />
  </svg>
);

/* Fecha corta con hora: la bitácora se lee para saber «¿salió hace rato?», y
   para eso el año sobra pero la hora no. */
function fmtCuando(ts) {
  if (!ts) return '—';
  const d = new Date(String(ts).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString('es-PE', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

/**
 * Traduce el estado del canal a algo accionable.
 *
 * Los cuatro casos se distinguen porque piden cosas DISTINTAS: sin servidor lo
 * arregla el soporte, apagado lo arregla el propio dueño con un clic, y la
 * sesión caída se arregla vinculando el teléfono en el bloque de abajo. Un solo
 * mensaje genérico («WhatsApp no disponible») dejaría a los tres esperando al otro.
 */
function leerCanal(canal) {
  const c = canal || {};
  if (!c.configurado) {
    return {
      nivel: 'bad', icono: IcoAlerta, etiqueta: 'SIN SERVIDOR',
      titulo: 'Esta instancia no tiene servidor de WhatsApp',
      texto: 'No hay por dónde enviar: el servidor de mensajería no está configurado en el sistema. '
        + 'Escríbele a soporte para que lo habilite; los interruptores de abajo no harán nada hasta entonces.',
    };
  }
  if (!c.habilitado) {
    return {
      nivel: 'off', icono: IcoApagado, etiqueta: 'APAGADO',
      titulo: 'El canal está apagado, no averiado',
      texto: 'Nadie recibe nada mientras esté así, aunque haya avisos encendidos abajo. '
        + 'Enciéndelo cuando quieras empezar a recibir.',
    };
  }
  if (c.sesion === 'sin_respuesta') {
    // El SERVIDOR no contesta: el teléfono puede seguir vinculado. Pedir que
    // se vincule sería mandar a rehacer algo que no está roto.
    const servidor = c.motor === 'go' ? 'Evolution Go' : 'Evolution API';
    return {
      nivel: 'bad', icono: IcoAlerta, etiqueta: 'SERVIDOR SIN RESPUESTA',
      titulo: `El servidor de WhatsApp (${servidor}) no responde`,
      texto: 'No es el teléfono: es el servidor por el que salen los mensajes, que no contesta. Mientras siga así '
        + 'no sale ningún aviso ni se puede probar. Si esta instalación tiene el otro servidor, puedes cambiarlo en '
        + '«El WhatsApp de esta botica»; si no, escríbele a soporte.',
    };
  }
  if (c.sesion !== 'open') {
    return {
      nivel: 'warn', icono: IcoAlerta, etiqueta: 'TELÉFONO SIN VINCULAR',
      titulo: 'Falta vincular el teléfono',
      texto: 'El canal está encendido, pero la sesión de WhatsApp no está conectada'
        + (c.sesion && c.sesion !== 'sin_revisar' ? ` (estado: ${c.sesion})` : '')
        + '. Vincula el teléfono del negocio en «El WhatsApp de esta botica», aquí mismo. '
        + 'Hasta que la sesión quede abierta no sale ningún aviso ni se puede probar.',
    };
  }
  return {
    nivel: 'ok', icono: IcoChat, etiqueta: 'CONECTADO',
    titulo: 'El canal está conectado y enviando',
    texto: 'La sesión de WhatsApp está abierta. Los avisos encendidos abajo salen al teléfono indicado; '
      + 'usa «Probar» para ver exactamente qué texto recibirás.',
  };
}

/* Frases con las que el backend PIDE algo en vez de fallar.
 *
 * `apiFetch` lanza un `Error` pelado que solo conserva `payload.message`: las
 * banderas del cuerpo (`requiere_numero`, `requiere_confirmacion`) no
 * sobreviven al throw, así que se reconocen por su texto — el mismo recurso
 * que usa Analytics360View con «app_not_installed». Se mira antes la bandera
 * por si algún día el cuerpo llega intacto.
 *
 * Distinguirlo importa: que falte el celular no es una avería, y pintarlo en
 * rojo hace que el boticario abandone creyendo que el sistema está roto. */
const RE_PIDE_NUMERO = /requiere_numero|celular con el que se va a vincular|hace falta desde el inicio/i;
const RE_PIDE_CONFIRMAR = /requiere_confirmacion|rehacer la conexión/i;

function pide(err, bandera, patron) {
  const cuerpo = err && typeof err === 'object' ? (err.body || err.data) : null;
  if (cuerpo && typeof cuerpo === 'object' && cuerpo[bandera]) return true;
  return patron.test(String((err && err.message) || ''));
}

/* Explicación larga de la vinculación.
 *
 * Sin `compacto` (la v1) pinta el mismo <p> de siempre, byte a byte. Con
 * `compacto` (la v2) deja a la vista una frase y pliega el resto tras
 * «¿Por qué?»: el texto se conserva entero, pero no ocupa tres líneas encima
 * de cada control. */
function Explica({ compacto, corto, style, children }) {
  if (!compacto) return <p className="wav-vinc-p" style={style}>{children}</p>;
  return (
    <div className="wav-vinc-p wav-explica" style={style}>
      {corto}{' '}
      <details><summary>¿Por qué?</summary><p className="wav-vinc-p">{children}</p></details>
    </div>
  );
}

/* Cada cuántos milisegundos se pregunta por el código vivo. Cuatro segundos y
   medio caben de sobra dentro de la ventana más corta que se midió (el mismo
   código aguantó hasta el segundo 50 en un caso, hasta el 90 en otro), así que
   la pantalla nunca enseña un QR muerto más de un turno. */
const SONDEO_MS = 4500;

/* Los dos servidores con los que puede hablar esta botica. El orden es el de
   la pantalla y NO es casual: primero el de siempre, que es el que está en uso
   por defecto; el nuevo se presenta como la alternativa, no como el estado. */
const MOTORES = [
  {
    id: 'node',
    nombre: 'Evolution API',
    etiqueta: 'DE SIEMPRE',
    detalle: 'El servidor clásico de WhatsApp: es el que llevan las boticas salvo que se cambie.',
  },
  {
    id: 'go',
    nombre: 'Evolution Go',
    etiqueta: 'NUEVO',
    detalle: 'El servidor nuevo: ocupa menos memoria y responde más rápido al enviar.',
  },
];

/* ════════════════════════════════════════════════════════════════════════════
 * Interruptor de motor — con qué servidor habla WhatsApp por esta botica.
 *
 * El dueño elige entre el servidor de siempre (Evolution API) y el nuevo
 * (Evolution Go) sin llamar a soporte ni entrar al servidor. Existe porque los
 * dos motores NO comparten la sesión de WhatsApp: pasar de uno a otro deja el
 * teléfono sin enviar hasta volver a escanear, así que la pantalla lo avisa,
 * pide confirmación si hoy hay sesión abierta y, en cuanto cambia, el bloque de
 * arriba se queda solo en «sin vincular» con su QR para rehacer la conexión.
 *
 * NO se enseña cuando no hay un Go al que poder cambiarse: un interruptor con
 * una sola opción real es ruido que hace dudar de si falta algo.
 *
 * Vive FUERA de VinculacionWhatsApp igual que BloqueAvisos: declarado dentro,
 * React lo remontaría en cada render del padre y se perdería el estado (y la
 * confirmación abierta) a media pulsación.
 * ══════════════════════════════════════════════════════════════════════════ */
function InterruptorMotor({ motor, hayGo, vinculada, numero, dialog, toast, onCambiado, compacto = false }) {
  const [ocupado, setOcupado] = useState(false);
  const [nota, setNota] = useState('');       // lo que dijo el backend tras cambiar
  const [error, setError] = useState('');

  // Sin Go disponible y sin estar ya en Go, no hay nada que elegir.
  if (!hayGo && motor !== 'go') return null;

  const enUso = (MOTORES.find(m => m.id === motor) || MOTORES[0]).nombre;

  const cambiar = async (destino) => {
    if (ocupado || (destino !== 'go' && destino !== 'node') || destino === motor) return;
    setError('');
    setNota('');

    // Con una sesión VIVA hay algo que perder, y el backend también lo exige
    // (409). Se confirma aquí para que lo que se lee sea la frase de la
    // pantalla y no un error que llega del servidor.
    if (vinculada) {
      const ok = await dialog.confirm({
        title: `Pasar esta botica a ${destino === 'go' ? 'Evolution Go' : 'Evolution API'}`,
        text: 'Los dos servidores no comparten la sesión de WhatsApp: el teléfono'
          + `${numero ? ` del ${numero}` : ''} dejará de enviar en cuanto cambie el motor, y para volver a `
          + 'enviar hay que escanear el QR otra vez desde el celular de la botica.\n\n'
          + 'No se pierde ningún aviso: los que salgan mientras tanto quedan en cola y se envían al vincular.',
        confirmText: 'Cambiar y volver a vincular',
        danger: true,
      });
      if (!ok) return;
    }

    setOcupado(true);
    try {
      const res = await apiFetch('/avisos/vinculacion/motor', {
        method: 'POST',
        body: JSON.stringify({ motor: destino, confirmar: true }),
      });
      // El cambio YA está hecho en el servidor, así que se avisa al padre antes
      // de nada: si no, la pantalla seguiría diciendo «conectado» sobre una
      // sesión que acaba de dejar de existir.
      onCambiado?.(res);
      setNota(res?.message || 'Motor cambiado. Vincula el teléfono otra vez para volver a enviar avisos.');
      toast?.(`Esta botica ahora usa ${destino === 'go' ? 'Evolution Go' : 'Evolution API'}.`, 'success');
    } catch (err) {
      // El backend no cambia nada cuando el motor no está disponible: su
      // mensaje explica qué pasa, así que es el que se enseña.
      setError(err.message || 'No se pudo cambiar el servidor de WhatsApp.');
    } finally {
      setOcupado(false);
    }
  };

  const cabecera = (
    <>
      <b>Servidor de WhatsApp</b>
      <span className="wav-tag">EN USO: {enUso.toUpperCase()}</span>
    </>
  );
  const cuerpo = (
    <>
      <p className="wav-vinc-p">
        El programa que esta botica usa para hablar con WhatsApp. Se elige desde aquí, sin llamar a
        soporte. Los dos servidores <b>no comparten la sesión</b>, así que cambiar de uno a otro
        obliga a vincular el teléfono otra vez.
      </p>

      <div className="wav-mot-op" role="radiogroup" aria-label="Servidor de WhatsApp de esta botica">
        {MOTORES.map(op => (
          <button
            key={op.id}
            type="button"
            role="radio"
            aria-checked={motor === op.id}
            className="wav-mot-btn"
            disabled={ocupado || (op.id === 'go' && !hayGo)}
            onClick={() => cambiar(op.id)}
          >
            <b>
              {op.nombre}
              <span className="wav-tag">{op.etiqueta}</span>
              {motor === op.id && <span className="wav-tag ok">EN USO</span>}
            </b>
            <span>{op.detalle}</span>
          </button>
        ))}
      </div>

      {ocupado && <p className="wav-vinc-p">Cambiando el servidor de WhatsApp…</p>}

      {nota && (
        <p className="wav-tip" role="status">
          {IcoAlertaChica}<span>{nota}</span>
        </p>
      )}

      {error && <p className="wav-vinc-err" role="alert">{error}</p>}
    </>
  );

  // En la v2 el motor se toca casi nunca: va plegado, con lo que está en uso
  // a la vista en la propia línea que lo abre.
  if (compacto) {
    return (
      <details className="wav-mot wav-mot-plegable">
        <summary className="wav-mot-hd">{cabecera}</summary>
        {cuerpo}
      </details>
    );
  }

  return (
    <div className="wav-mot">
      <div className="wav-mot-hd">{cabecera}</div>
      {cuerpo}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * «El WhatsApp de esta botica» — vincular el teléfono sin salir de la pantalla.
 *
 * Antes esto se hacía en una consola aparte que pedía la clave de la API: había
 * que dársela al boticario, o vincularle el teléfono uno mismo. Aquí la clave
 * se queda en el backend y el dueño hace su propia vinculación.
 *
 * EL QR LO MANDA EL SERVIDOR, NO UN CRONÓMETRO. WhatsApp rota el código cada
 * 40–60 segundos y no avisa; tampoco dice «caducado» al escanear uno viejo:
 * simplemente falla sin explicación, y ese fue el motivo real de que un usuario
 * no pudiera vincular. Una cuenta atrás fija de 50 s se desfasa al primer
 * segundo. Así que se pregunta al backend por el código VIVO cada pocos
 * segundos y la imagen se cambia SOLO cuando cambia la huella, que es lo que
 * se mueve exactamente cuando WhatsApp rota.
 *
 * DOS CAMINOS A LA VISTA, Y CADA UNO CON SU LETRERO. El QR sirve desde
 * cualquier teléfono; el código de ocho caracteres SOLO desde el número con el
 * que se creó la conexión. Un usuario lo intentó desde otro teléfono y no podía
 * funcionar nunca, así que ahora cada vía dice a quién sirve.
 *
 * Vive FUERA del componente de la vista, igual que BloqueAvisos: declarado
 * dentro, React lo desmontaría en cada render del padre y se perderían el QR y
 * el foco del campo justo mientras se usan.
 * ══════════════════════════════════════════════════════════════════════════ */
// `negocio` y `uso` dejan que otro rubro lo diga con sus palabras: la perfumería
// vincula «el WhatsApp de esta tienda» y por él salen «mensajes», no avisos.
// `conMotor` en false oculta la elección de servidor: donde solo hay uno, elegir no tiene sentido.
function VinculacionWhatsApp({ dialog, toast, onCambio, compacto = false, negocio = 'botica', uso = 'avisos', conMotor = true }) {
  const [datos, setDatos] = useState(null);       // respuesta de /avisos/vinculacion
  const [cargando, setCargando] = useState(true);
  const [iniciado, setIniciado] = useState(false); // hay una conexión en curso que sondear
  const [qr, setQr] = useState('');               // data URI del QR VIVO
  const [renovaciones, setRenovaciones] = useState(0); // veces que WhatsApp lo rotó a la vista
  const [codigo, setCodigo] = useState('');
  const [numero, setNumero] = useState('');
  const [faltaNumero, setFaltaNumero] = useState(''); // el backend pidió el celular (no es error)
  const [sondeoRoto, setSondeoRoto] = useState(false);
  const [ocupado, setOcupado] = useState('');     // '' | 'crear' | 'salir'
  const [error, setError] = useState('');
  const codigoRef = useRef(null);
  const numeroRef = useRef(null);

  // Huella del QR que está en pantalla. Va en ref y no en estado porque la
  // compara el sondeo, y un estado obligaría a rehacer el intervalo en cada
  // rotación — dejándolo sin llegar nunca a cumplir su turno.
  const huellaRef = useRef('');
  const fallosRef = useRef(0);

  // El toast y el aviso al padre se guardan en refs para que cambiar de
  // identidad en un render del padre no reinicie el sondeo: reiniciarlo cada
  // vez lo dejaría sin llegar nunca a disparar.
  const toastRef = useRef(toast);
  const cambioRef = useRef(onCambio);
  useEffect(() => { toastRef.current = toast; }, [toast]);
  useEffect(() => { cambioRef.current = onCambio; }, [onCambio]);

  const vinculada = !!datos?.vinculada;
  const sinServidor = !!datos && datos.configurado === false;
  // El servidor elegido no contesta (p. ej. el Node apagado). No es «sin
  // vincular»: el teléfono puede seguir vinculado y crear una conexión nueva
  // no arreglaría nada. Se dice cuál falla y cómo salir.
  const servidorCaido = !!datos && !sinServidor && datos.estado === 'sin_respuesta';
  const nombreServidor = datos?.motor === 'go' ? 'Evolution Go' : 'Evolution API';

  // El backend distingue «todavía no existe» («inexistente») de «existe pero
  // está cerrada». Solo en el primer caso el número es obligatorio para crear;
  // si no se pudo leer el estado se asume lo primero, que es lo prudente.
  const instanciaNueva = !datos?.estado || datos.estado === 'inexistente' || datos.estado === 'sin_respuesta';

  const limpio = numero.replace(/\D/g, '');

  // El número que se nombra junto al código escrito solo se dice si de verdad
  // hay un código Y lo pidió este usuario con ese celular. Nombrar el que está
  // tecleado en el campo cuando la conexión se hizo sin él sería exactamente
  // la confusión que se quiere cortar: alguien tecleando el código desde un
  // teléfono que nunca iba a servir.
  const numeroDelCodigo = codigo && limpio ? limpio : '';

  const leer = useCallback(async () => {
    const res = await apiFetch('/avisos/vinculacion');
    setDatos(res || null);
    return res;
  }, []);

  /** Todo lo que hay que soltar cuando ya no hay conexión que sondear. */
  const olvidarConexion = useCallback(() => {
    huellaRef.current = '';
    fallosRef.current = 0;
    setIniciado(false);
    setQr('');
    setCodigo('');
    setRenovaciones(0);
    setSondeoRoto(false);
  }, []);

  /**
   * El interruptor acaba de cambiar el motor de WhatsApp.
   *
   * Se repinta el estado con lo que devolvió el backend y se suelta cualquier
   * conexión a medias: el QR que hubiera en pantalla era del OTRO motor y ya no
   * sirve para nada. También se avisa al padre, porque la cabecera de la
   * pantalla dice si el canal está conectado y eso acaba de cambiar.
   */
  const motorCambiado = useCallback((res) => {
    setDatos(res || null);
    olvidarConexion();
    setError('');
    setFaltaNumero('');
    cambioRef.current?.();
  }, [olvidarConexion]);

  const marcarVinculada = useCallback((res) => {
    // `/codigo` no devuelve `configurado`; se fija a mano porque haber llegado
    // hasta aquí ya demuestra que el servidor de mensajería existe.
    setDatos(d => ({ ...(d || {}), ...(res || {}), configurado: true, vinculada: true }));
    olvidarConexion();
    setError('');
    toastRef.current?.(`WhatsApp vinculado${res?.numero ? ` al ${res.numero}` : ''}.`, 'success');
    cambioRef.current?.();
  }, [olvidarConexion]);

  /**
   * Coloca en pantalla el código que acaba de traer el sondeo.
   *
   * La imagen cambia SOLO cuando cambia la huella. Repintar el `<img>` en cada
   * vuelta lo haría parpadear cuatro veces por minuto sin motivo, y la cámara
   * del teléfono pierde el enfoque con cada parpadeo justo mientras apunta.
   */
  const aplicarVivo = useCallback((res) => {
    if (!res) return;
    const nuevo = res.qr ? String(res.qr) : '';
    // Sin huella se cae al propio data URI: sirve para lo mismo, solo que
    // comparando mucho más texto.
    const h = String(res.huella || nuevo);
    if (nuevo && h !== huellaRef.current) {
      const primera = huellaRef.current === '';
      huellaRef.current = h;
      setQr(nuevo);
      // La primera lectura no es una rotación, es el código de siempre visto
      // por fin desde el servidor: contarla mentiría sobre lo que hizo WhatsApp.
      if (!primera) setRenovaciones(n => n + 1);
    }
    // El código de emparejamiento NO se borra cuando una vuelta viene sin él:
    // es el mismo mientras dure la conexión, y hacerlo desaparecer bajo los
    // dedos de quien lo está tecleando es peor que dejarlo de más.
    if (res.codigo) setCodigo(String(res.codigo));
  }, []);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        await leer();
      } catch (err) {
        if (vivo) setError(err.message || 'No se pudo consultar el estado de la vinculación.');
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => { vivo = false; };
  }, [leer]);

  /**
   * Sondeo del código VIVO mientras hay una conexión en curso.
   *
   * Este endpoint no crea ni rehace nada —solo mira—, así que preguntarle cada
   * cuatro segundos y medio es seguro. Trae de paso si el teléfono ya conectó,
   * cosa que la pantalla no puede saber por ningún clic: el escaneo ocurre en
   * OTRO aparato.
   */
  useEffect(() => {
    if (cargando || vinculada || sinServidor || !iniciado) return undefined;

    let vivo = true;
    const tic = async () => {
      try {
        const res = await apiFetch('/avisos/vinculacion/codigo');
        if (!vivo) return;
        fallosRef.current = 0;
        setSondeoRoto(false);
        if (res?.vinculada) { marcarVinculada(res); return; }
        aplicarVivo(res);
      } catch {
        if (!vivo) return;
        // Un fallo suelto NO borra el QR: el que está puesto puede seguir
        // siendo válido, y quitarlo obligaría a empezar de cero por una vuelta
        // perdida. Solo tras varios seguidos —unos quince segundos— se avisa,
        // porque a partir de ahí ya no se puede prometer que el código sirva.
        fallosRef.current += 1;
        if (fallosRef.current >= 3) setSondeoRoto(true);
      }
    };

    const t = setInterval(tic, SONDEO_MS);
    tic();
    // Se corta al desmontar y en cuanto cambia cualquier condición (vincularse
    // incluido): un sondeo huérfano cada cuatro segundos contra producción no
    // lo nota nadie hasta que son cien pestañas.
    return () => { vivo = false; clearInterval(t); };
  }, [cargando, vinculada, sinServidor, iniciado, aplicarVivo, marcarVinculada]);

  /**
   * Vigilancia en reposo, sin conexión en curso.
   *
   * Aquí no hay nada que rotar, pero el teléfono se puede haber vinculado desde
   * la consola de soporte. Es una sola llamada barata y va más espaciada porque
   * nadie está esperando delante de la pantalla.
   */
  useEffect(() => {
    if (cargando || vinculada || sinServidor || iniciado) return undefined;
    let vivo = true;
    const t = setInterval(async () => {
      try {
        const res = await leer();
        if (vivo && res?.vinculada) marcarVinculada(res);
      } catch { /* un fallo suelto no importa: se reintenta al siguiente turno */ }
    }, 10000);
    return () => { vivo = false; clearInterval(t); };
  }, [cargando, vinculada, sinServidor, iniciado, leer, marcarVinculada]);

  // El foco va al código en cuanto aparece: así el lector de pantalla lo lee
  // sin que haya que ir a buscarlo, y quien usa teclado lo tiene ya a mano.
  useEffect(() => {
    if (codigo) codigoRef.current?.focus();
  }, [codigo]);

  /**
   * Crea (o reconecta) la conexión de esta botica.
   *
   * No se lanza sola al abrir la pantalla a propósito: esta petición CREA algo
   * en el servidor de mensajería, y no se crea nada porque alguien pase a mirar
   * cómo va la configuración.
   */
  const conectar = async ({ conNumero = true } = {}) => {
    if (conNumero && limpio.length < 9) {
      setFaltaNumero(`Escribe el celular de la ${negocio}: los 9 dígitos que empiezan en 9, o con el 51 delante.`);
      numeroRef.current?.focus();
      return;
    }

    setOcupado('crear');
    setError('');
    setFaltaNumero('');
    const cuerpo = conNumero ? { numero: limpio } : {};

    try {
      let res;
      try {
        res = await apiFetch('/avisos/vinculacion/crear', { method: 'POST', body: JSON.stringify(cuerpo) });
      } catch (err) {
        if (pide(err, 'requiere_numero', RE_PIDE_NUMERO)) {
          // Falta un dato, no se ha roto nada: el campo se enseña en ámbar y
          // con el foco puesto. En rojo, el boticario cierra la pantalla.
          setFaltaNumero(err.message || `Escribe el celular de la ${negocio} antes de conectar.`);
          numeroRef.current?.focus();
          return;
        }
        if (!pide(err, 'requiere_confirmacion', RE_PIDE_CONFIRMAR)) throw err;
        // Rehacer la conexión es la única forma de que WhatsApp entregue el
        // código de ocho caracteres, y hay que avisar porque invalida cualquier
        // QR que ya estuviera puesto.
        const ok = await dialog.confirm({
          title: `Rehacer la conexión de esta ${negocio}`,
          text: 'WhatsApp solo entrega el código de ocho caracteres cuando la conexión se crea junto al '
            + `número, así que hay que rehacer la de esta ${negocio}.\n\n`
            + 'No hay ningún teléfono vinculado ahora mismo, de modo que no se pierde ningún mensaje; lo '
            + 'que sí deja de servir es cualquier código QR que tengas ya en pantalla.',
          confirmText: 'Rehacer y continuar',
        });
        if (!ok) return;
        res = await apiFetch('/avisos/vinculacion/crear', {
          method: 'POST',
          body: JSON.stringify({ ...cuerpo, confirmar: true }),
        });
      }

      if (res?.vinculada) { marcarVinculada(res); return; }   // alguien la vinculó mientras tanto

      // Lo que devuelve «crear» es solo la semilla: desde aquí manda el sondeo,
      // que es quien sabe cuándo WhatsApp cambia el código.
      huellaRef.current = '';
      fallosRef.current = 0;
      setRenovaciones(0);
      setSondeoRoto(false);
      setQr(res?.qr ? String(res.qr) : '');
      setCodigo(res?.codigo ? String(res.codigo) : '');
      if (res?.instancia) setDatos(d => ({ ...(d || {}), instancia: res.instancia }));
      setIniciado(true);
    } catch (err) {
      setError(err.message || 'No se pudo preparar la vinculación.');
    } finally {
      setOcupado('');
    }
  };

  // Volver al paso del número. No toca el servidor: solo suelta lo que hay en
  // pantalla para que se pueda conectar otro celular sin recargar la página.
  const volverAlNumero = () => {
    olvidarConexion();
    setError('');
    // El foco tiene que ir al campo que acaba de aparecer, o quien usa teclado
    // se queda en un botón que ya no existe.
    setTimeout(() => numeroRef.current?.focus(), 0);
  };

  const cambiarNumero = async () => {
    const ok = await dialog.confirm({
      title: 'Cambiar de número',
      text: `Se cerrará la sesión de WhatsApp${datos?.numero ? ` del ${datos.numero}` : ''}. `
        + `Esta ${negocio} dejará de enviar ${uso} hasta que vincules otro teléfono, y para volver a este `
        + 'número habría que vincularlo de nuevo desde cero.',
      confirmText: 'Sí, desvincular',
      danger: true,
    });
    if (!ok) return;

    setOcupado('salir');
    setError('');
    try {
      const res = await apiFetch('/avisos/vinculacion/desvincular', {
        method: 'POST',
        body: JSON.stringify({ confirmar: true }),
      });
      setDatos(res || null);
      olvidarConexion();
      toastRef.current?.(`Teléfono desvinculado. Vincula otro para volver a enviar ${uso}.`, 'success');
      cambioRef.current?.();
    } catch (err) {
      setError(err.message || 'No se pudo desvincular.');
    } finally {
      setOcupado('');
    }
  };

  return (
    <section className="wav-card" aria-labelledby="wav-vinc-h">
      {compacto ? (
        /* La v2 ya dice dónde está (Ajustes › Teléfono): basta el título en una línea. */
        <header className="wav-card-hd">
          <div className="wav-card-hd-txt">
            <b id="wav-vinc-h">El WhatsApp de esta {negocio}</b>
            <span>El número desde el que salen tus {uso}. Solo lo usa esta {negocio}.</span>
          </div>
        </header>
      ) : (
        <header className="wav-card-hd">
          {IcoTelefono}
          <div className="wav-card-hd-txt">
            <b id="wav-vinc-h">El WhatsApp de esta {negocio}</b>
            <span>
              El número desde el que salen tus {uso}. Es solo tuyo: ninguna otra {negocio} del sistema
              escribe desde él.
            </span>
          </div>
        </header>
      )}

      <div className="wav-vinc-body">
        {/* Región viva ÚNICA de este bloque, siempre montada y vacía hasta que
            hay algo que decir. Ni el sondeo ni las rotaciones pasan por aquí:
            repetir «renovado» cada cuatro segundos convertiría el lector de
            pantalla en ruido y la página en algo inservible. Solo se anuncia lo
            que el usuario está esperando oír — que ya quedó vinculada. */}
        <p className="wav-sr" role="status" aria-live="polite">
          {vinculada ? `WhatsApp vinculado${datos?.numero ? ` al número ${datos.numero}` : ''}.` : ''}
        </p>

        {/* El motor va PRIMERO: es lo que decide contra qué servidor se vincula
            el teléfono de abajo, y cambiarlo rehace esa vinculación. */}
        {conMotor && !cargando && !sinServidor && (
          <InterruptorMotor
            motor={datos?.motor}
            hayGo={!!datos?.motor_go}
            vinculada={vinculada}
            numero={datos?.numero}
            dialog={dialog}
            toast={toast}
            onCambiado={motorCambiado}
            compacto={compacto}
          />
        )}

        {/* Quién procesa (PHP o motor Go). Se recarga al cambiar de servidor:
            el reparto depende de él. */}
        {!cargando && !sinServidor && (
          <ProcesadorWhatsApp dialog={dialog} toast={toast} compacto={compacto} recargar={datos?.motor} />
        )}

        {cargando ? (
          <p className="wav-vinc-p">Consultando el estado de la vinculación…</p>
        ) : sinServidor ? (
          <>
            {/* El estado se dice con PALABRA además de con color: «rojo» no es
                una respuesta para quien no distingue el color. */}
            <p className="wav-vinc-est bad" role="status">
              <span className="wav-punto" aria-hidden="true" />No disponible
            </p>
            <p className="wav-vinc-p">
              {datos?.message
                || 'Esta instalación no tiene servidor de WhatsApp. Escríbele a soporte: no es algo que '
                 + 'se pueda resolver desde esta pantalla.'}
            </p>
          </>
        ) : servidorCaido && !iniciado ? (
          <>
            <p className="wav-vinc-est bad" role="status">
              <span className="wav-punto" aria-hidden="true" />Sin respuesta del servidor
            </p>
            <p className="wav-vinc-p">
              El servidor <b>{nombreServidor}</b> no contesta, así que ahora no se puede saber si el teléfono sigue
              vinculado ni enviar {uso}. No hace falta volver a vincular: en cuanto el servidor vuelva, todo sigue
              como estaba. Si esta instalación tiene el otro servidor, puedes cambiarlo arriba; si no, escríbele a soporte.
            </p>
            <div>
              <button type="button" className="wav-btn" disabled={cargando} onClick={() => { leer().catch(() => {}); }}>
                {IcoRecargar}Volver a consultar
              </button>
            </div>
          </>
        ) : vinculada ? (
          <>
            <div className="wav-vinc-cab">
              <p className="wav-vinc-est ok" role="status">
                <span className="wav-punto" aria-hidden="true" />Conectado
              </p>
              <span className="wav-num">{datos?.numero || 'Número no informado'}</span>
              <button
                type="button"
                className="wav-btn"
                style={{ marginLeft: 'auto' }}
                disabled={ocupado === 'salir'}
                onClick={cambiarNumero}
              >
                {IcoDesvincular}{ocupado === 'salir' ? 'Desvinculando…' : 'Cambiar de número'}
              </button>
            </div>
            <Explica compacto={compacto} corto="Mantén este teléfono encendido y con internet.">
              Este teléfono está vinculado y es el que envía. Mantenlo encendido y con internet:
              WhatsApp usa el aparato para enviar, y si se apaga durante días la sesión se cae sola.
              {' '}Cambiar de número cierra esta sesión y deja la {negocio} sin {uso} hasta vincular otra.
            </Explica>
          </>
        ) : (
          <>
            <p className="wav-vinc-est warn" role="status">
              <span className="wav-punto" aria-hidden="true" />Sin vincular
            </p>
            <Explica compacto={compacto} corto={<>Vincula el WhatsApp <b>del negocio</b>, no el personal. Esta pantalla detecta sola cuando el teléfono confirma.</>}>
              Vincula el WhatsApp del negocio, <b>no el personal</b>: si algún cliente reporta los
              mensajes, el número puede quedar suspendido, y con el personal perderías también tu
              WhatsApp de siempre. En cuanto el teléfono confirme, esta pantalla lo dirá sola.
            </Explica>

            {!iniciado ? (
              /* ══ Paso 1: el celular, ANTES de crear nada ══
                 Antes se creaba la conexión sin número y el celular se pedía
                 solo si alguien quería el código escrito. Eso dejó una botica
                 con una conexión sin teléfono asociado: para darle el código
                 había que rehacerla, y rehacerla corta la sesión. Ahora se
                 pregunta primero y se crea una sola vez, bien. */
              <div className="wav-paso">
                <h4>Primero, el celular de la {negocio}</h4>

                <div className="wav-f">
                  <label htmlFor="wav-vinc-num">CELULAR DE LA {negocio.toUpperCase()}</label>
                  <input
                    id="wav-vinc-num"
                    ref={numeroRef}
                    type="tel"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="51987654321"
                    value={numero}
                    aria-describedby="wav-vinc-num-ayuda"
                    onChange={e => { setNumero(e.target.value); setFaltaNumero(''); }}
                  />
                  <small id="wav-vinc-num-ayuda">
                    El del negocio, no el personal ni el de tus clientes. Con el 51 delante, o los
                    9 dígitos que empiezan en 9.
                  </small>
                </div>

                <Explica compacto={compacto} style={{ color: 'var(--muted)' }}
                  corto="Se pide antes de conectar para que WhatsApp entregue también el código escrito.">
                  Se pide ahora y no después por un motivo concreto: WhatsApp solo entrega el código
                  de ocho caracteres cuando la conexión se crea junto al número. Añadirlo más tarde
                  obliga a rehacer la conexión, y rehacerla corta la sesión y deja la {negocio} sin {uso}{' '}
                  hasta volver a vincular.
                </Explica>

                {/* Que falte el celular no es una avería: va en ámbar, con la
                    frase del backend y anunciado una sola vez. */}
                {faltaNumero && (
                  <p className="wav-tip" role="status">
                    {IcoAlertaChica}<span>{faltaNumero}</span>
                  </p>
                )}

                <div className="wav-paso-act">
                  <button
                    type="button"
                    className="wav-btn primary"
                    disabled={!!ocupado}
                    onClick={() => conectar()}
                  >
                    {ocupado === 'crear' ? 'Conectando…' : 'Conectar este número'}
                  </button>
                  {/* Salida para una conexión que YA existe: si se creó sin
                      número, exigirlo ahora obligaría a rehacerla. Quien solo
                      quiere escanear no tiene por qué pasar por eso. */}
                  {!instanciaNueva && (
                    <button
                      type="button"
                      className="wav-btn"
                      disabled={!!ocupado}
                      onClick={() => conectar({ conNumero: false })}
                    >
                      Solo el código QR, sin número
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="wav-vias">
                {/* ── Vía A: escanear. Vale desde cualquier teléfono. ── */}
                <div className="wav-via">
                  <div className="wav-via-hd">
                    <h4>Escanear el código QR</h4>
                    <span className="wav-tag ok">SIRVE DESDE CUALQUIER TELÉFONO</span>
                  </div>
                  <ol>
                    <li>En el teléfono, abre <strong>WhatsApp</strong>.</li>
                    <li>Entra en <strong>Ajustes → Dispositivos vinculados</strong>.</li>
                    <li>Pulsa <strong>Vincular un dispositivo</strong> y apunta a este código.</li>
                  </ol>

                  {qr ? (
                    <img
                      className="wav-qr"
                      src={qr}
                      alt={`Código QR para vincular el WhatsApp de la ${negocio}. Si no puedes escanearlo, usa el código de ocho caracteres.`}
                    />
                  ) : (
                    <div className="wav-qr-hueco">
                      {sondeoRoto
                        ? 'No se pudo traer el código QR. Se sigue intentando.'
                        : 'Preparando el código QR…'}
                    </div>
                  )}

                  {/* El estado del código se dice con PALABRA, no solo con el
                      punto de color, y va oculto al lector de pantalla: es lo
                      único de esta pantalla que cambia cada pocos segundos. */}
                  <p className={`wav-vivo${sondeoRoto ? ' roto' : ''}`} aria-hidden="true">
                    <span className="wav-punto" />
                    {sondeoRoto
                      ? 'No se está pudiendo consultar el servidor: el código de arriba puede haber caducado.'
                      : ocupado === 'crear'
                        ? 'Pidiendo la conexión…'
                        : `Código en vivo, se renueva solo${renovaciones > 0
                            ? ` · renovado ${renovaciones} ${renovaciones === 1 ? 'vez' : 'veces'}`
                            : ''}`}
                  </p>
                  {/* Dicho UNA vez y en reposo, no en una región viva. */}
                  <p className="wav-sr">
                    Esta pantalla trae del servidor el código válido cada pocos segundos y lo cambia
                    sola cuando WhatsApp lo renueva. No tienes que hacer nada.
                  </p>

                  <p className="wav-tip">
                    {IcoAlertaChica}
                    {compacto ? (
                      <span>
                        <b>Escanéalo en los primeros 30 segundos</b>: cambia cada minuto sin avisar.
                        Si WhatsApp lo rechaza varias veces, <b>espera media hora</b>.
                      </span>
                    ) : (
                      <span>
                        <b>Escanéalo dentro de los primeros 30 segundos.</b> WhatsApp lo renueva cada
                        minuto aproximadamente y no avisa: si escaneas uno que acaba de cambiar, la
                        vinculación falla sin decir por qué. Y si WhatsApp la rechaza varias veces
                        seguidas, <b>espera media hora</b> antes de volver a intentarlo: bloquea el
                        número un rato tras varios intentos.
                      </span>
                    )}
                  </p>
                </div>

                {/* ── Vía B: código escrito. Solo desde el número asociado. ── */}
                <div className="wav-via">
                  <div className="wav-via-hd">
                    <h4>Código de ocho caracteres</h4>
                    <span className="wav-tag warn">
                      {numeroDelCodigo ? `SOLO DESDE EL ${numeroDelCodigo}` : 'SOLO DESDE EL NÚMERO ASOCIADO'}
                    </span>
                  </div>
                  <Explica compacto={compacto}
                    corto={<>Solo funciona en el teléfono <b>{numeroDelCodigo ? `del ${numeroDelCodigo}` : 'del número asociado'}</b>.</>}>
                    Sin cámara y sin apuntar a nada: WhatsApp te pide un código y lo escribes en el
                    teléfono. Ojo, este código <b>solo funciona en el teléfono que tiene
                    {numeroDelCodigo ? ` el número ${numeroDelCodigo}` : ' el número asociado a esta conexión'}</b>.
                    Desde otro teléfono no va a funcionar por bien que se teclee.
                  </Explica>

                  {codigo ? (
                    <>
                      <p
                        className="wav-cod"
                        ref={codigoRef}
                        tabIndex={-1}
                        aria-label={`Código de vinculación: ${codigo.split('').join(' ')}`}
                      >{codigo}</p>
                      <ol>
                        <li>En el teléfono: <strong>WhatsApp → Ajustes → Dispositivos vinculados</strong>.</li>
                        <li>Pulsa <strong>Vincular un dispositivo</strong> y luego
                          {' '}<strong>Vincular con el número de teléfono</strong>.</li>
                        <li>Escribe el código de arriba.</li>
                      </ol>
                    </>
                  ) : (
                    <Explica compacto={compacto} style={{ color: 'var(--muted)' }}
                      corto="Esta conexión no tiene número asociado: usa el QR.">
                      Esta conexión no tiene ningún número asociado, así que WhatsApp no entrega
                      código para ella: solo queda el QR de al lado. Para conseguirlo, pulsa
                      «Cambiar el número», escribe el celular de la {negocio} y vuelve a conectar; la
                      conexión se rehace con el número y entonces sí aparece aquí.
                    </Explica>
                  )}
                </div>
              </div>
            )}

            {iniciado && (
              <div className="wav-paso-act">
                <button type="button" className="wav-btn" disabled={!!ocupado} onClick={volverAlNumero}>
                  {IcoRecargar}Cambiar el número
                </button>
              </div>
            )}
          </>
        )}

        {error && <p className="wav-vinc-err" role="alert">{error}</p>}

        {!cargando && !sinServidor && datos?.instancia && (
          <Explica compacto={compacto} style={{ color: 'var(--muted)' }}
            corto={<>Conexión en el servidor de mensajería: <b>{datos.instancia}</b>.</>}>
            Conexión de esta {negocio} en el servidor de mensajería: <b>{datos.instancia}</b>. La elige
            el sistema a partir del identificador del negocio, para que dos {negocio}s con el mismo
            nombre no compartan sesión.
          </Explica>
        )}
      </div>
    </section>
  );
}

/**
 * Bloque de avisos de un mismo público.
 *
 * Vive FUERA del componente a propósito: declarado dentro, React lo trataría
 * como un tipo nuevo en cada render y desmontaría las filas enteras al mover
 * un interruptor — el foco del teclado se perdería justo al usarlo.
 */
function BloqueAvisos({
  icono, titulo, subtitulo, advertencia, lista, vacio,
  conectado, probando, onToggle, onProbar,
}) {
  return (
    <section className="wav-card">
      <header className="wav-card-hd">
        {icono}
        <div className="wav-card-hd-txt">
          <b>{titulo}</b>
          <span>{subtitulo}</span>
        </div>
      </header>

      {advertencia && (
        <div className="wav-warn">
          {IcoAlertaChica}
          <div className="wav-warn-txt">
            <b>ESTOS MENSAJES VAN A TERCEROS</b>
            <span>{advertencia}</span>
          </div>
        </div>
      )}

      {lista.length === 0 ? (
        <div className="wav-empty">
          {IcoBandeja}
          <b>Todavía no hay avisos de este tipo</b>
          <p>{vacio}</p>
        </div>
      ) : lista.map(a => {
        const frec = FRECUENCIAS[a.frecuencia] || { corta: a.frecuencia || 'Sin definir', larga: '' };
        return (
          <div className="wav-row" key={a.clave}>
            <div className="wav-row-txt">
              <div className="wav-row-tit">
                <b>{a.titulo}</b>
                <span className="wav-freq" title={frec.larga}>{frec.corta}</span>
              </div>
              <p>{a.descripcion}</p>
            </div>
            <div className="wav-row-act">
              <label className="wav-sw">
                <input
                  type="checkbox"
                  checked={!!a.activo}
                  aria-label={`${a.titulo}: ${a.activo ? 'encendido' : 'apagado'}`}
                  onChange={e => onToggle(a, e.target.checked)}
                />
                <span className="wav-sw-t" aria-hidden="true"><i /></span>
                <span className="wav-sw-w">{a.activo ? 'Encendido' : 'Apagado'}</span>
              </label>
              <button
                type="button"
                className="wav-btn"
                disabled={!conectado || probando === a.clave}
                onClick={() => onProbar(a)}
                title={conectado
                  ? 'Envía un ejemplo con datos reales a tu propio teléfono'
                  : 'Necesitas la sesión de WhatsApp conectada para probar'}
              >
                {IcoEnviar}{probando === a.clave ? 'Enviando…' : 'Probar'}
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}


/* ════════════════════════════════════════════════════════════════════════════
 * Constructor del menú conversacional del bot.
 *
 * Lo que ve quien le escribe al WhatsApp de la botica. Las 6 consultas fijas
 * (ventas, caja, stock, quiebres, comprobantes, semana) y las 2 de la casa
 * (Reportes, Números autorizados) SIEMPRE están; aquí el gestor escribe la
 * FRASE de cada una con sus palabras (el chat las muestra tal cual) y añade
 * hasta 3 OPCIONES DINÁMICAS, cada una validada contra el dispatcher analítico
 * antes de entrar al menú. Saludo y cierre también son suyos.
 *
 * Backend: GET/PUT /avisos/menu (opciones dinámicas) + POST /avisos/menu/probar.
 * ══════════════════════════════════════════════════════════════════════════ */

const CSS_MENU = `
.wav-mnu { display:flex; flex-direction:column; gap:12px; }
.wav-mnu-grid { display:grid; grid-template-columns:minmax(0,1fr) 340px; gap:16px; align-items:start; }
@media (max-width:920px){ .wav-mnu-grid { grid-template-columns:minmax(0,1fr); } }
.wav-mnu-hd { display:flex; flex-direction:column; gap:4px; }
.wav-mnu-saludo { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
@media (max-width:640px){ .wav-mnu-saludo { grid-template-columns:minmax(0,1fr); } }
.wav-opt { display:flex; align-items:center; gap:12px; border:1px solid var(--line,#dde4ec);
  border-radius:var(--radius-sm,9px); padding:10px 14px; background:var(--panel,#fff); }
.wav-opt.dyn { border-color:rgba(4,120,87,.35); background:rgba(4,120,87,.03); }
.wav-opt.new { border-style:dashed; }
.wav-opt-n { width:26px; height:26px; border-radius:8px; background:var(--primary-bg,rgba(6,122,111,.1));
  color:var(--primary,#067a6f); display:grid; place-items:center; font-weight:800; font-size:13px; flex-shrink:0; }
.wav-opt-n.mut { background:var(--panel-3,#eaeff4); color:var(--muted-2,#94a3b8); }
.wav-opt-body { display:flex; flex-direction:column; gap:3px; flex:1; min-width:0; }
.wav-opt-body input { border:1px solid var(--line,#dde4ec); border-radius:6px; padding:5px 9px;
  font:750 13px var(--font,Inter,sans-serif); color:var(--text,#0f172a); background:var(--panel,#fff);
  width:100%; box-sizing:border-box; }
.wav-opt-body input.err { border-color:#b3122e; }
.wav-opt-hint { font-size:11.5px; color:var(--muted,#64748b); }
.wav-opt-aud { font-size:10.5px; font-weight:750; border:1px solid var(--line,#dde4ec); color:var(--muted,#64748b);
  background:var(--panel-2,#f4f7fa); border-radius:999px; padding:3px 10px; white-space:nowrap; }
.wav-opt-aud.tit { border-color:rgba(6,122,111,.3); color:var(--primary,#067a6f); background:rgba(6,122,111,.07); }
.wav-tag-ok { display:inline-flex; align-items:center; gap:5px; align-self:flex-start; font-size:10.5px;
  font-weight:750; border:1px solid rgba(4,120,87,.3); color:#047857; background:rgba(4,120,87,.08);
  border-radius:999px; padding:3px 10px; }
.wav-tag-no { display:inline-flex; align-items:center; gap:5px; align-self:flex-start; font-size:10.5px;
  font-weight:750; border:1px solid rgba(179,18,46,.3); color:#b3122e; background:rgba(179,18,46,.06);
  border-radius:999px; padding:3px 10px; }
.wav-chat { background:#efe7dc; border:1px solid var(--line,#dde4ec); border-radius:12px; padding:12px 10px;
  display:flex; flex-direction:column; gap:8px; min-height:420px; }
.wav-bub { background:#fff; border-radius:10px; border-top-left-radius:3px; box-shadow:0 1px 2px rgba(15,23,42,.12);
  padding:10px 12px; max-width:92%; align-self:flex-start; font-size:12.5px; line-height:1.6; white-space:pre-line; }
.wav-mnu-div { display:flex; align-items:center; gap:10px; margin-top:2px; }
.wav-mnu-div span.k { font-size:10px; font-weight:800; letter-spacing:.5px; color:var(--muted-2,#94a3b8); }
.wav-mnu-div span.l { flex:1; height:1px; background:var(--line,#dde4ec); }
`;

const REPORTES_INTENTS = [
  { intent: 'ventas_por_dia',      label: 'Ventas por día' },
  { intent: 'ventas_por_mes',      label: 'Ventas por mes' },
  { intent: 'comparativo_mes',     label: 'Este mes vs. el anterior' },
  { intent: 'top_productos',       label: 'Productos más vendidos' },
  { intent: 'top_clientes',        label: 'Mejores clientes' },
  { intent: 'productos_sin_venta', label: 'Productos sin venta' },
  { intent: 'por_vencer',          label: 'Por vencer' },
  { intent: 'metodos_pago',        label: 'Ventas por método de pago' },
  { intent: 'ticket_promedio',     label: 'Ticket promedio' },
  { intent: 'stock_critico',       label: 'Stock crítico' },
];

const FIJAS = [
  { n: 1, label: 'Ventas de hoy',        hint: 'Total, número de ventas, ticket promedio y lo más vendido.', tit: false },
  { n: 2, label: 'Caja',                 hint: 'Sesión abierta, apertura, ventas y movimientos.',            tit: false },
  { n: 3, label: 'Stock de un producto', hint: 'Pide el nombre y responde stock por lotes, precio y vencimiento.', tit: false },
  { n: 4, label: 'Quiebres y por vencer',hint: 'Agotados, bajo el mínimo y lotes que vencen en 60 días.',    tit: false },
  { n: 5, label: 'Últimos comprobantes', hint: 'Los 5 más recientes con su estado en SUNAT.',                tit: false },
  { n: 6, label: 'Ventas de la semana',  hint: 'Día por día, con total y comparación.',                      tit: false },
  { n: 7, label: 'Números autorizados',  hint: 'Agregar o quitar gente del equipo, desde el propio chat.',   tit: true },
  { n: 8, label: 'Reportes',             hint: 'Elige un reporte; responde con tabla, gráfico, PDF y Excel.', tit: false },
];

function ConstructorMenu({ toast }) {
  const [extras, setExtras] = useState(null);     // opciones dinámicas guardadas
  const [nuevaFrase, setNuevaFrase] = useState('');
  const [prueba, setPrueba] = useState(null);     // {ok, intent, titulo, vista_previa} | {ok:false, message}
  const [probando, setProbando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [saludo, setSaludo] = useState('🏪 (Nombre de la botica) — Asistente de gerencia');
  const [cierre, setCierre] = useState('También puedes escribirme o mandarme una nota de voz: «¿cuánto vendimos hoy?», «stock de panadol»…');

  const cargar = useCallback(async () => {
    try {
      const r = await apiFetch('/avisos/menu');
      setExtras(r.extras || []);
    } catch (e) { toast(e.message || 'No se pudo cargar el menú', 'error'); setExtras([]); }
  }, [toast]);
  useEffect(() => { cargar(); }, [cargar]);

  const probar = async () => {
    const frase = nuevaFrase.trim();
    if (frase.length < 3) { toast('Escribe la frase de la opción', 'error'); return; }
    setProbando(true); setPrueba(null);
    try {
      const r = await apiFetch('/avisos/menu/probar', { method: 'POST', body: JSON.stringify({ frase }) });
      setPrueba(r);
    } catch (e) { setPrueba({ ok: false, message: e.message || 'No se pudo probar' }); }
    finally { setProbando(false); }
  };

  const agregarDinamica = async () => {
    if (!prueba?.ok) return;
    if ((extras || []).length >= 3) { toast('Máximo 3 opciones dinámicas', 'error'); return; }
    const nuevas = [...(extras || []), { frase: nuevaFrase.trim(), intent: prueba.intent }];
    setGuardando(true);
    try {
      const r = await apiFetch('/avisos/menu', { method: 'PUT', body: JSON.stringify({ extras: nuevas }) });
      setExtras(r.extras || nuevas);
      setNuevaFrase(''); setPrueba(null);
      toast('Opción agregada al menú');
    } catch (e) { toast(e.message || 'No se pudo guardar', 'error'); }
    finally { setGuardando(false); }
  };

  const quitarDinamica = async (i) => {
    const nuevas = (extras || []).filter((_, j) => j !== i);
    try {
      const r = await apiFetch('/avisos/menu', { method: 'PUT', body: JSON.stringify({ extras: nuevas }) });
      setExtras(r.extras || nuevas);
    } catch (e) { toast(e.message || 'No se pudo quitar', 'error'); }
  };

  // Vista previa del chat: refleja saludo + fijas + dinámicas + cierre.
  const lineasMenu = [
    ...FIJAS.map(f => `${f.n}️⃣ ${f.label}`),
    ...(extras || []).map((e, i) => `${9 + i}️⃣ ${e.frase}`),
    '0️⃣ Volver a este menú',
  ].join('\n');

  const dinamicas = extras || [];
  const puedeAgregar = dinamicas.length < 3;

  return (
    <section className="wav-card">
      <style>{CSS_MENU}</style>
      <header className="wav-card-hd">
        {IcoChat}
        <div className="wav-card-hd-txt">
          <b>Menú del bot</b>
          <span>Escribe cada frase con tus palabras — el chat las muestra tal cual. Las 8 opciones fijas siempre están; puedes sumar hasta 3 propias.</span>
        </div>
      </header>

      <div className="wav-mnu-grid">
        {/* ── Columna izquierda: constructor ── */}
        <div className="wav-mnu">
          {/* saludo y cierre */}
          <div className="wav-mnu-saludo">
            <div className="wav-f">
              <label>SALUDO DEL MENÚ</label>
              <input type="text" value={saludo} onChange={e => setSaludo(e.target.value)} />
            </div>
            <div className="wav-f">
              <label>FRASE DE CIERRE</label>
              <input type="text" value={cierre} onChange={e => setCierre(e.target.value)} />
            </div>
          </div>

          {/* opciones fijas */}
          {FIJAS.map(f => (
            <div className="wav-opt" key={f.n}>
              <span className="wav-opt-n">{f.n}</span>
              <div className="wav-opt-body">
                <input type="text" defaultValue={f.label} />
                <span className="wav-opt-hint">{f.hint}</span>
              </div>
              <span className={`wav-opt-aud${f.tit ? ' tit' : ''}`}>
                {f.tit ? '🔒 Solo titular' : 'Todos los autorizados'}
              </span>
            </div>
          ))}

          {/* dinámicas */}
          <div className="wav-mnu-div">
            <span className="k">OPCIONES DINÁMICAS (MÁX. 3)</span>
            <span className="l" />
            <span className="wav-opt-hint">cada frase se prueba contra la analítica</span>
          </div>

          {dinamicas.map((e, i) => (
            <div className="wav-opt dyn" key={i}>
              <span className="wav-opt-n">{9 + i}</span>
              <div className="wav-opt-body">
                <input type="text" defaultValue={e.frase} readOnly />
                <span className="wav-tag-ok">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5L20 7"/></svg>
                  Validada — responde: {REPORTES_INTENTS.find(r => r.intent === e.intent)?.label || e.intent}
                </span>
              </div>
              <button type="button" className="wav-btn" onClick={() => quitarDinamica(i)}>Quitar</button>
            </div>
          ))}

          {/* alta de una dinámica nueva */}
          {puedeAgregar && (
            <div className="wav-opt new">
              <span className="wav-opt-n mut">+</span>
              <div className="wav-opt-body">
                <input
                  type="text"
                  className={prueba && !prueba.ok ? 'err' : ''}
                  value={nuevaFrase}
                  placeholder="Escribe una opción con tus palabras: «¿quién me compra más?»"
                  onChange={e => { setNuevaFrase(e.target.value); setPrueba(null); }}
                />
                {prueba?.ok && (
                  <span className="wav-tag-ok">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5L20 7"/></svg>
                    Validada — responde: {prueba.titulo || prueba.consulta_desc}
                  </span>
                )}
                {prueba && !prueba.ok && (
                  <span className="wav-tag-no">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
                    {prueba.message || 'No hay datos para responder eso'}
                  </span>
                )}
              </div>
              {prueba?.ok ? (
                <button type="button" className="wav-btn primary" disabled={guardando} onClick={agregarDinamica}>
                  {guardando ? 'Agregando…' : 'Agregar'}
                </button>
              ) : (
                <button type="button" className="wav-btn" disabled={probando} onClick={probar}>
                  {probando ? 'Probando…' : 'Probar'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* ── Columna derecha: vista previa ── */}
        <div className="wav-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {IcoChat}
            <b style={{ fontSize: 13 }}>Vista previa</b>
            <span style={{ fontSize: 11, color: 'var(--muted-2,#94a3b8)', marginLeft: 'auto' }}>tus frases, tal cual</span>
          </div>
          <div className="wav-chat">
            <div className="wav-bub">{saludo}
{'\n\n'}{lineasMenu}
{'\n\n'}<i style={{ color: 'var(--muted,#64748b)' }}>{cierre}</i></div>
          </div>
          <span style={{ fontSize: 11, color: 'var(--muted-2,#94a3b8)', textAlign: 'center' }}>
            Así lo ve el titular. Quien no está autorizado no recibe respuesta.
          </span>
        </div>
      </div>
    </section>
  );
}


/* ════════════════════════════════════════════════════════════════════════════
 * Equipo y flujos del bot.
 *
 * DESTINATARIOS. El teléfono del dueño siempre lo puede todo; aquí se suman
 * números del equipo con permisos por persona: usar el asistente de gerencia,
 * recibir copia de los avisos (todos o solo algunos tipos) y registrar
 * facturas mandando la foto. El titular también puede administrarlos desde el
 * propio chat (opción «Números autorizados» de su menú).
 *
 * FLUJOS. Interruptores de lo que el webhook ofrece por chat. Apagar un flujo
 * lo silencia al instante para todos los números, incluido el dueño.
 * ══════════════════════════════════════════════════════════════════════════ */

const CSS_EQUIPO = `
.wav-chips { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
.wav-chip { border:1px solid var(--border, #d8dee8); background:transparent; color:inherit;
  border-radius:14px; padding:3px 10px; font-size:12px; cursor:pointer; opacity:.65; }
.wav-chip.on { border-color:#0e9384; background:rgba(14,147,132,.12); opacity:1; }
.wav-chip:disabled { cursor:default; opacity:.35; }
.wav-dest { border-top:1px dashed var(--border, #d8dee8); padding:10px 0 2px; }
.wav-dest-hd { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.wav-dest-hd b { font-size:14px; }
.wav-dest-hd .num { opacity:.7; font-size:13px; }
.wav-dest-acc { margin-left:auto; display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
.wav-add { display:flex; gap:10px; flex-wrap:wrap; align-items:flex-end; margin-top:10px; }
.wav-add .wav-f { flex:1 1 160px; margin:0; }
.wav-prox { opacity:.55; font-size:12.5px; margin:8px 0 0; }
`;

function DestinatariosYFlujos({ dialog, toast, tipos }) {
  const [datos, setDatos] = useState(null);
  const [numero, setNumero] = useState('');
  const [nombre, setNombre] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [abierto, setAbierto] = useState(null);

  const cargar = useCallback(async () => {
    try { setDatos(await apiFetch('/avisos/contactos')); }
    catch (e) { toast(e.message || 'No se pudo cargar los destinatarios', 'error'); }
  }, [toast]);
  useEffect(() => { cargar(); }, [cargar]);

  const contactos = datos?.contactos || [];
  const flujos = datos?.flujos || { gerencia: true, facturas: true };

  const cambiarFlujo = async (k, v) => {
    try {
      const r = await apiFetch('/avisos/flujos', { method: 'PUT', body: JSON.stringify({ [k]: v }) });
      setDatos(d => ({ ...d, flujos: r.flujos }));
    } catch (e) { toast(e.message || 'No se pudo guardar', 'error'); }
  };

  const agregar = async () => {
    if (!numero.trim()) { toast('Escribe el número del destinatario', 'error'); return; }
    setGuardando(true);
    try {
      const r = await apiFetch('/avisos/contactos', {
        method: 'POST',
        body: JSON.stringify({ numero, nombre, puede_gerencia: true, recibe_avisos: true }),
      });
      setDatos(d => ({ ...d, contactos: r.contactos }));
      setNumero(''); setNombre('');
      toast('Destinatario agregado');
    } catch (e) { toast(e.message || 'No se pudo agregar', 'error'); }
    finally { setGuardando(false); }
  };

  const actualizar = async (c, cambios) => {
    try {
      const r = await apiFetch(`/avisos/contactos/${c.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          nombre: c.nombre,
          puede_gerencia: c.puede_gerencia, recibe_avisos: c.recibe_avisos,
          puede_facturas: c.puede_facturas, avisos: c.avisos, ...cambios,
        }),
      });
      setDatos(d => ({ ...d, contactos: r.contactos }));
    } catch (e) { toast(e.message || 'No se pudo guardar', 'error'); }
  };

  const quitar = async (c) => {
    const ok = await dialog.confirm({
      title: '¿Quitar este número?',
      text: `+${c.numero} dejará de recibir avisos y de poder usar el asistente.`,
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await apiFetch(`/avisos/contactos/${c.id}`, { method: 'DELETE' });
      setDatos(d => ({ ...d, contactos: r.contactos }));
    } catch (e) { toast(e.message || 'No se pudo quitar', 'error'); }
  };

  const claves = (tipos || []).map(t => t.clave);
  const toggleTipo = (c, clave) => {
    let lista = c.avisos === null ? [...claves] : [...(c.avisos || [])];
    lista = lista.includes(clave) ? lista.filter(x => x !== clave) : [...lista, clave];
    const todas = claves.length > 0 && claves.every(k => lista.includes(k));
    actualizar(c, { avisos: todas ? null : lista });
  };

  const Permiso = ({ c, campo, etiqueta, titulo }) => (
    <button
      type="button"
      className={`wav-chip${c[campo] ? ' on' : ''}`}
      title={titulo}
      onClick={() => actualizar(c, { [campo]: !c[campo] })}
    >{etiqueta}</button>
  );

  return (
    <section className="wav-card">
      <style>{CSS_EQUIPO}</style>
      <header className="wav-card-hd">
        {IcoPersonas}
        <div className="wav-card-hd-txt">
          <b>Equipo y flujos del bot</b>
          <span>Quién más puede consultar por WhatsApp, quién recibe cada aviso y qué ofrece el chat.</span>
        </div>
      </header>

      {/* ── Flujos ── */}
      <div className="wav-row">
        <div className="wav-row-txt">
          <div className="wav-row-tit"><b>Asistente de gerencia</b></div>
          <p>Menú de consultas (ventas, caja, stock, quiebres…) para el dueño y los números autorizados. Acepta texto y notas de voz.</p>
        </div>
        <div className="wav-row-act">
          <label className="wav-sw">
            <input type="checkbox" checked={!!flujos.gerencia}
              onChange={e => cambiarFlujo('gerencia', e.target.checked)} />
            <span className="wav-sw-t" aria-hidden="true"><i /></span>
            <span className="wav-sw-w">{flujos.gerencia ? 'Encendido' : 'Apagado'}</span>
          </label>
        </div>
      </div>
      <div className="wav-row">
        <div className="wav-row-txt">
          <div className="wav-row-tit"><b>Facturas por foto</b></div>
          <p>El dueño (y quien tenga el permiso) manda la foto de una factura de proveedor y se registra sola en Compras.</p>
        </div>
        <div className="wav-row-act">
          <label className="wav-sw">
            <input type="checkbox" checked={!!flujos.facturas}
              onChange={e => cambiarFlujo('facturas', e.target.checked)} />
            <span className="wav-sw-t" aria-hidden="true"><i /></span>
            <span className="wav-sw-w">{flujos.facturas ? 'Encendido' : 'Apagado'}</span>
          </label>
        </div>
      </div>
      <p className="wav-prox">🛒 Bot de venta online — próximamente.</p>

      {/* ── Destinatarios ── */}
      {contactos.map(c => (
        <div className="wav-dest" key={c.id}>
          <div className="wav-dest-hd">
            <b>{c.nombre || 'Sin nombre'}</b>
            <span className="num">+{c.numero}</span>
            <div className="wav-dest-acc">
              <Permiso c={c} campo="puede_gerencia" etiqueta="Consultas"
                titulo="Puede usar el asistente de gerencia" />
              <Permiso c={c} campo="recibe_avisos" etiqueta="Avisos"
                titulo="Recibe copia de los avisos del negocio" />
              <Permiso c={c} campo="puede_facturas" etiqueta="Facturas"
                titulo="Puede registrar facturas mandando la foto" />
              {c.recibe_avisos && (
                <button type="button" className="wav-btn"
                  onClick={() => setAbierto(abierto === c.id ? null : c.id)}>
                  {c.avisos === null ? 'Todos los avisos' : `${(c.avisos || []).length} tipo(s)`}
                </button>
              )}
              <button type="button" className="wav-btn" onClick={() => quitar(c)}>Quitar</button>
            </div>
          </div>
          {c.recibe_avisos && abierto === c.id && (
            <div className="wav-chips">
              {(tipos || []).map(t => {
                const incluido = c.avisos === null || (c.avisos || []).includes(t.clave);
                return (
                  <button key={t.clave} type="button"
                    className={`wav-chip${incluido ? ' on' : ''}`}
                    title={t.descripcion}
                    onClick={() => toggleTipo(c, t.clave)}>{t.titulo}</button>
                );
              })}
            </div>
          )}
        </div>
      ))}
      {datos && contactos.length === 0 && (
        <p className="wav-prox">Por ahora solo el teléfono del dueño tiene acceso. Agrega aquí a tu equipo.</p>
      )}

      {/* ── Alta ── */}
      <div className="wav-add">
        <div className="wav-f">
          <label htmlFor="wav-dnum">CELULAR</label>
          <input id="wav-dnum" type="tel" inputMode="tel" value={numero}
            placeholder="986123456" onChange={e => setNumero(e.target.value)} />
        </div>
        <div className="wav-f">
          <label htmlFor="wav-dnom">NOMBRE</label>
          <input id="wav-dnom" type="text" value={nombre}
            placeholder="Juan (turno tarde)" onChange={e => setNombre(e.target.value)} />
        </div>
        <button type="button" className="wav-btn primary" disabled={guardando} onClick={agregar}>
          {guardando ? 'Agregando…' : 'Agregar'}
        </button>
      </div>
    </section>
  );
}

export function AvisosWhatsAppView({ toast = () => {}, currentUser, navigate, routeParams }) {
  // TODOS los hooks van aquí arriba, sin ningún return de por medio: un hook
  // detrás de un return condicional ya reventó esta aplicación con el error
  // #310 de React.
  const { dialog, dialogEl } = useDialog();

  const [canal, setCanal] = useState(null);
  const [avisos, setAvisos] = useState([]);
  const [nota, setNota] = useState('');
  const [cargando, setCargando] = useState(true);
  // Pestaña en la ruta: 'avisos_whatsapp/<tab>'. La ruta es la MISMA que la de
  // la v2, así que con la v2 recién pausada o desinstalada puede llegar una
  // pestaña que aquí no existe («conversaciones», «flujos»…): antes caía en el
  // último `else` y pintaba la bitácora vacía sin ninguna pestaña marcada. Las
  // de la v2 que tienen equivalente van a él; el resto, al menú.
  const [tabRuta, setTab] = useRouteTab({
    routeParams, navigate, view: 'avisos_whatsapp', defaultTab: 'menu',
    tabs: [...TABS.map(t => t.id), ...Object.keys(TABS_DE_V2)],
  });
  const tab = TABS_DE_V2[tabRuta] || tabRuta;

  const [instancia, setInstancia] = useState('');
  const [destino, setDestino] = useState('');
  const [guardando, setGuardando] = useState(false);

  const [probando, setProbando] = useState('');   // clave del aviso en curso
  const [prueba, setPrueba] = useState(null);     // resultado a mostrar en el modal

  const [bitacora, setBitacora] = useState(null); // null = todavía no se pidió
  const [cargandoBit, setCargandoBit] = useState(false);

  const aplicar = useCallback((res) => {
    const c = res?.canal || {};
    setCanal(c);
    setInstancia(c.instancia || '');
    setDestino(c.destino || '');
    if (Array.isArray(res?.avisos)) setAvisos(res.avisos);
    if (res?.nota_cliente) setNota(res.nota_cliente);
  }, []);

  const cargar = useCallback(async () => {
    const res = await apiFetch('/avisos');
    aplicar(res);
  }, [aplicar]);

  // Al vincular o desvincular cambia la sesión, y con ella la tarjeta de
  // estado de arriba y el botón «Probar»: se releen sin molestar al usuario si
  // la recarga falla, porque el bloque de vinculación ya le contó lo que pasó.
  const refrescarCanal = useCallback(() => { cargar().catch(() => {}); }, [cargar]);

  const cargarBitacora = useCallback(async () => {
    setCargandoBit(true);
    try {
      const res = await apiFetch('/avisos/bitacora');
      setBitacora(Array.isArray(res?.items) ? res.items : []);
    } catch (err) {
      setBitacora([]);
      toast(err.message || 'No se pudo leer la bitácora.', 'warning');
    } finally {
      setCargandoBit(false);
    }
  }, [toast]);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        await cargar();
      } catch (err) {
        if (vivo) toast(err.message || 'No se pudo cargar la configuración de avisos.', 'warning');
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // La bitácora se pide al abrir su pestaña y no en la carga inicial: son 40
  // filas que la mayoría de las visitas no llega a mirar.
  useEffect(() => {
    if (tab === 'bitacora' && bitacora === null && !cargandoBit) cargarBitacora();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const estado = useMemo(() => leerCanal(canal), [canal]);
  const conectado = estado.nivel === 'ok';

  const delDueno  = useMemo(() => avisos.filter(a => a.publico !== 'cliente'), [avisos]);
  const delCliente = useMemo(() => avisos.filter(a => a.publico === 'cliente'), [avisos]);

  // ── Canal ─────────────────────────────────────────────────────────────────

  const avCan = usePermission(currentUser).can;
  const guardarCanal = async (payload, exito) => {
    if (! avCan('wa:config')) { toast('La configuración del canal es del titular (acción wa:config, no delegable).', 'warning'); return; }
    setGuardando(true);
    try {
      const res = await apiFetch('/avisos/canal', { method: 'PUT', body: JSON.stringify(payload) });
      aplicar({ canal: res?.canal });
      if (exito) toast(exito, 'success');
    } catch (err) {
      toast(err.message || 'No se pudo guardar el canal.', 'warning');
      // Se recarga para que la pantalla no se quede mostrando lo que se quiso
      // guardar en vez de lo que de verdad quedó guardado.
      try { await cargar(); } catch { /* el toast anterior ya explicó el fallo */ }
    } finally {
      setGuardando(false);
    }
  };

  const cambiarCanal = async (on) => {
    // Apagar el canal silencia TODO, incluido el botón de pánico. Eso merece
    // una confirmación; encenderlo no rompe nada y va directo.
    if (!on) {
      const ok = await dialog.confirm({
        title: 'Apagar todos los avisos por WhatsApp',
        text: 'Dejarás de recibir absolutamente todo por WhatsApp, incluidas las alertas del botón de pánico '
          + 'y los avisos de caja. Los interruptores de cada aviso se conservan tal como están.',
        confirmText: 'Sí, apagar el canal',
        danger: true,
      });
      if (!ok) return;
    }
    await guardarCanal({ habilitado: on }, on ? 'Canal encendido.' : 'Canal apagado.');
  };

  const guardarDatos = () => guardarCanal(
    { instancia: instancia.trim(), destino: destino.trim() },
    'Datos del canal guardados.',
  );

  const datosSucios = (instancia.trim() !== (canal?.instancia || ''))
    || (destino.trim() !== (canal?.destino || ''));

  // ── Avisos ────────────────────────────────────────────────────────────────

  const cambiarAviso = async (aviso, on) => {
    // Encender un aviso al CLIENTE compromete a la botica frente a terceros:
    // se pide una confirmación explícita para que nadie lo active de paso.
    if (on && aviso.publico === 'cliente') {
      const ok = await dialog.confirm({
        title: `Encender «${aviso.titulo}»`,
        text: `${nota || 'Este aviso va a clientes: exige que hayan aceptado recibirlo y respeta la baja.'}\n\n`
          + 'Enciéndelo solo si tus clientes aceptaron que les escribas. Quien responda BAJA deja de recibir '
          + 'automáticamente.',
        confirmText: 'Tengo su consentimiento',
      });
      if (!ok) return;
    }

    // Se pinta el cambio de una vez: el interruptor tiene que responder al
    // dedo, no a la latencia. Si el servidor lo rechaza, se revierte.
    const antes = avisos;
    setAvisos(prev => prev.map(a => (a.clave === aviso.clave ? { ...a, activo: on } : a)));
    try {
      const res = await apiFetch('/avisos/toggle', {
        method: 'PUT',
        body: JSON.stringify({ clave: aviso.clave, activo: on }),
      });
      const real = !!res?.activo;
      if (real !== on) setAvisos(prev => prev.map(a => (a.clave === aviso.clave ? { ...a, activo: real } : a)));
    } catch (err) {
      setAvisos(antes);
      toast(err.message || 'No se pudo cambiar el aviso.', 'warning');
    }
  };

  const probar = async (aviso) => {
    setProbando(aviso.clave);
    try {
      const res = await apiFetch('/avisos/probar', {
        method: 'POST',
        body: JSON.stringify({ clave: aviso.clave }),
      });
      setPrueba({ aviso, ...(res || {}) });
      // La prueba deja rastro en el canal aunque no pase por la cola: si la
      // bitácora ya se miró, se refresca para que no quede desactualizada.
      if (bitacora !== null) cargarBitacora();
    } catch (err) {
      toast(err.message || 'No se pudo enviar el ejemplo.', 'warning');
    } finally {
      setProbando('');
    }
  };

  return (
    <div className="wav">
      <style>{CSS}</style>
      {dialogEl}

      {/* ══════════ Estado del canal — primero y a lo ancho ══════════ */}
      <section className={`wav-canal ${estado.nivel}`} aria-label="Estado del canal de WhatsApp">
        <div className="wav-canal-ico">{estado.icono}</div>

        <div className="wav-canal-txt">
          <span className="wav-canal-tag">{estado.etiqueta}</span>
          <b>{estado.titulo}</b>
          <p>{estado.texto}</p>

          <div className="wav-canal-meta">
            <div>
              <span className="k">TELÉFONO QUE RECIBE</span>
              <span className={`v${canal?.destino ? '' : ' dim'}`}>
                {canal?.destino || 'Sin teléfono en Configuración'}
              </span>
            </div>
            <div>
              <span className="k">INSTANCIA</span>
              <span className={`v${canal?.instancia ? '' : ' dim'}`}>
                {canal?.instancia || 'Sin definir'}
              </span>
            </div>
            <div>
              <span className="k">SESIÓN</span>
              <span className={`v${conectado ? '' : ' dim'}`}>
                {conectado ? 'Abierta' : (canal?.sesion === 'sin_revisar' ? 'Sin revisar' : (canal?.sesion || 'Cerrada'))}
              </span>
            </div>
          </div>
        </div>

        <div className="wav-canal-act">
          {canal?.configurado && (
            <label className="wav-sw">
              <input
                type="checkbox"
                checked={!!canal?.habilitado}
                disabled={guardando}
                aria-label={`Canal de WhatsApp: ${canal?.habilitado ? 'encendido' : 'apagado'}`}
                onChange={e => cambiarCanal(e.target.checked)}
              />
              <span className="wav-sw-t" aria-hidden="true"><i /></span>
              <span className="wav-sw-w">{canal?.habilitado ? 'Encendido' : 'Apagado'}</span>
            </label>
          )}
          {/* La consola externa queda solo como herramienta de soporte cuando
              ya hay sesión: vincular se hace aquí abajo, en la propia pantalla,
              sin repartir la clave de la API a nadie. */}
          {conectado && (
            <a className="wav-link" href={CONSOLA_URL} target="_blank" rel="noopener noreferrer">
              {IcoEnlace}Abrir la consola
            </a>
          )}
        </div>

        {/* Instancia y teléfono: se tocan una vez al instalar. Van al pie de la
            tarjeta, no en un modal escondido, porque cuando algo falla es lo
            primero que hay que poder mirar y corregir. */}
        <div className="wav-cfg" style={{ width: '100%', marginTop: 4, borderRadius: 'var(--radius-sm)' }}>
          <div className="wav-f">
            <label htmlFor="wav-inst">INSTANCIA DE WHATSAPP</label>
            <input
              id="wav-inst"
              type="text"
              value={instancia}
              placeholder="nombre-de-la-instancia"
              onChange={e => setInstancia(e.target.value)}
            />
            <small>El nombre con el que este negocio está dado de alta en el servidor de mensajería.</small>
          </div>
          <div className="wav-f">
            <label htmlFor="wav-dest">TELÉFONO DEL DUEÑO</label>
            <input
              id="wav-dest"
              type="tel"
              inputMode="tel"
              value={destino}
              placeholder="51999888777"
              onChange={e => setDestino(e.target.value)}
            />
            <small>Con código de país y sin espacios. Aquí llegan los avisos del dueño y las pruebas.</small>
          </div>
          <button
            type="button"
            className="wav-btn primary"
            disabled={guardando || !datosSucios}
            onClick={guardarDatos}
          >
            {guardando ? 'Guardando…' : 'Guardar datos'}
          </button>
        </div>
      </section>

      {/* ══════════ El teléfono de la botica — antes que el catálogo ══════════
          Ningún aviso de abajo sirve de nada mientras no haya un WhatsApp
          vinculado, así que la vinculación va delante del catálogo y no
          escondida en una consola aparte. */}
      {/* ══════════ Pestañas ══════════ */}
      <div className="wav-tabs" role="tablist" aria-label="Secciones de avisos">
        {TABS.map(t => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? 'on' : ''}
            onClick={() => setTab(t.id)}
          >{t.label}</button>
        ))}
      </div>

      {tab === 'menu' ? (
        <ConstructorMenu toast={toast} />
      ) : tab === 'equipo' ? (
        <>
          <VinculacionWhatsApp dialog={dialog} toast={toast} onCambio={refrescarCanal} />
          <DestinatariosYFlujos dialog={dialog} toast={toast} tipos={avisos} />
        </>
      ) : cargando ? (
        <div className="wav-card"><div className="wav-loading">Cargando los avisos…</div></div>
      ) : tab === 'avisos' ? (
        <>
          <BloqueAvisos
            icono={IcoTienda}
            titulo="Avisos para ti (el dueño)"
            subtitulo="Llegan a tu propio teléfono. No necesitan permiso de nadie: puedes encenderlos sin más."
            lista={delDueno}
            vacio="Cuando se instalen avisos para el dueño aparecerán en esta lista."
            conectado={conectado}
            probando={probando}
            onToggle={cambiarAviso}
            onProbar={probar}
          />
          <BloqueAvisos
            icono={IcoPersonas}
            titulo="Avisos para tus clientes"
            subtitulo="Salen al teléfono del cliente, no al tuyo. Vienen apagados de fábrica."
            advertencia={nota || 'Exigen que el cliente haya aceptado recibirlos y respetan la baja: quien responde BAJA deja de recibir.'}
            lista={delCliente}
            vacio="Cuando se instalen avisos para clientes aparecerán en esta lista."
            conectado={conectado}
            probando={probando}
            onToggle={cambiarAviso}
            onProbar={probar}
          />
        </>
      ) : (
        <section className="wav-card">
          <header className="wav-card-hd">
            {IcoChat}
            <div className="wav-card-hd-txt">
              <b>Lo último que salió</b>
              <span>Los 40 mensajes más recientes de esta botica, con lo que pasó con cada uno.</span>
            </div>
            <span style={{ flex: 1 }} />
            <button type="button" className="wav-btn" disabled={cargandoBit} onClick={cargarBitacora}>
              {IcoRecargar}{cargandoBit ? 'Actualizando…' : 'Actualizar'}
            </button>
          </header>

          {cargandoBit && bitacora === null ? (
            <div className="wav-loading">Cargando la bitácora…</div>
          ) : !bitacora || bitacora.length === 0 ? (
            <div className="wav-empty">
              {IcoBandeja}
              <b>Todavía no ha salido ningún mensaje</b>
              <p>
                Cuando un aviso encendido se dispare, aquí quedará la constancia: a qué número fue,
                si se entregó y, si falló, por qué.
              </p>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="wav-tbl">
                <thead>
                  <tr>
                    <th scope="col">AVISO</th>
                    <th scope="col">NÚMERO</th>
                    <th scope="col">ESTADO</th>
                    <th scope="col">INTENTOS</th>
                    <th scope="col">ENVIADO</th>
                    <th scope="col">EN COLA DESDE</th>
                  </tr>
                </thead>
                <tbody>
                  {bitacora.map(it => {
                    const est = ESTADOS[it.estado] || { palabra: it.estado || 'Desconocido', clase: 'off' };
                    return (
                      <tr key={it.id}>
                        <td><b>{it.aviso || '—'}</b></td>
                        <td className="num">{it.numero || '—'}</td>
                        <td>
                          <span className={`wav-est ${est.clase}`}>{est.palabra}</span>
                          {it.error && <span className="wav-err">{it.error}</span>}
                        </td>
                        <td className="num">{it.intentos ?? 0}</td>
                        <td className="num">{fmtCuando(it.enviado_at)}</td>
                        <td className="num">{fmtCuando(it.created_at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ══════════ Resultado de «Probar» ══════════
          Se muestra el texto EXACTO que salió: la promesa del botón es que el
          dueño vea qué va a recibir, y un «enviado con éxito» a secas no
          cumple esa promesa. Cuando el backend responde sin `texto` es porque
          hoy no hay datos reales, y eso se cuenta como información. */}
      <Shared.Modal
        open={!!prueba}
        title={prueba ? `Prueba: ${prueba.aviso?.titulo || ''}` : ''}
        width="md"
        onClose={() => setPrueba(null)}
        footer={<Shared.Button variant="primary" onClick={() => setPrueba(null)}>Entendido</Shared.Button>}
      >
        {prueba && (
          <div className="wav-prueba">
            {prueba.texto ? (
              <>
                <p>
                  {prueba.destino
                    ? `Se envió a ${prueba.destino}. Esto es lo que llegó, palabra por palabra:`
                    : 'Esto es lo que se envió, palabra por palabra:'}
                </p>
                <div>
                  <span className="lab">MENSAJE ENVIADO</span>
                  <div className="wav-msg" style={{ marginTop: 6 }}>{prueba.texto}</div>
                </div>
                <p>
                  Los datos son reales, tomados de tu propia operación: lo que ves aquí es exactamente
                  lo que recibirás cuando el aviso se dispare solo.
                </p>
              </>
            ) : (
              <>
                <p>{prueba.message || 'Ahora mismo no hay datos reales para este aviso.'}</p>
                <p style={{ color: 'var(--muted)' }}>
                  No se manda un ejemplo inventado: probaría el envío, pero no el aviso. Vuelve a
                  intentarlo cuando haya movimiento que reportar.
                </p>
              </>
            )}
          </div>
        )}
      </Shared.Modal>
    </div>
  );
}

export default AvisosWhatsAppView;

// Piezas que reutiliza la v2 (AvisosWhatsAppV2View.jsx, app del Hub): la
// vinculación, el equipo, el catálogo y la hoja de estilos son los MISMOS en
// las dos versiones — la v2 añade pantallas, no reescribe estas.
export {
  CSS as AVISOS_CSS, leerCanal, VinculacionWhatsApp, DestinatariosYFlujos,
  ConstructorMenu, BloqueAvisos, ESTADOS as ESTADOS_BITACORA, fmtCuando,
  IcoTienda, IcoPersonas, FRECUENCIAS,
};
