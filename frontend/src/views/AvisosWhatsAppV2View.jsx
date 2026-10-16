import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { useRouteTab } from '../core/routeState.js';
import { FlujosTab } from './FlujosWhatsAppTab.jsx';
import { MenuAFlujo } from './flujos/MenuAFlujo.jsx';
import { usePermission } from '../core/permissions.js';
import { useEsMovil } from '../core/movil.js';
import {
  AvisosWhatsAppView, AVISOS_CSS, leerCanal, VinculacionWhatsApp, DestinatariosYFlujos,
  ConstructorMenu, ESTADOS_BITACORA, fmtCuando, FRECUENCIAS,
} from './AvisosWhatsAppView.jsx';

const { apiFetch, useDialog, useActiveMicroApps, fetchApiBlob } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Avisos por WhatsApp — VERSIÓN 2 (app del Hub «avisos-whatsapp-v2»).
 *
 * EL EQUILIBRIO. La v2 no reemplaza a la v1: se monta encima. El canal, la
 * vinculación, el equipo y el menú del dueño son las MISMAS piezas de la v1
 * (importadas de AvisosWhatsAppView.jsx); la v2 añade las pantallas que la v1
 * no tenía — reglas del canal, menú de nodos, conversaciones, facturas por
 * foto y la bitácora con filtros.
 *
 * <AvisosWhatsAppPuerta> decide cuál se pinta: con la app activa en el Hub, la
 * v2; pausada o desinstalada, la v1 tal cual. El backend hace lo mismo en el
 * webhook, así que lo que se ve y lo que se aplica nunca se desalinean. Los
 * datos de la v2 (lista blanca, nodos, borradores) se conservan al pausarla.
 *
 * ORDEN DE LA PANTALLA (rediseño 25-09-2026). Una franja con el estado del
 * canal y seis pestañas ordenadas por uso: primero lo que se atiende a diario
 * y trae contador (la bandeja y las facturas por revisar), después lo que se
 * enciende y se apaga (avisos, menú), la bitácora para cuando algo falla y al
 * final los ajustes que se tocan al instalar. Los ids viejos de la ruta
 * (`reglas`, `vinculacion`, `equipo`) siguen valiendo: abren su apartado
 * dentro de «Ajustes».
 * ══════════════════════════════════════════════════════════════════════════ */

const SLUG_V2 = 'avisos-whatsapp-v2';

const TABS = [
  { id: 'conversaciones', label: 'Conversaciones' },
  { id: 'facturas',       label: 'Facturas' },
  { id: 'avisos',         label: 'Avisos' },
  { id: 'menu',           label: 'Menú del bot' },
  { id: 'flujos',         label: 'Flujos' },
  { id: 'bitacora',       label: 'Bitácora' },
  { id: 'ajustes',        label: 'Ajustes' },
];
const TAB_IDS = TABS.map(t => t.id);

// Pestañas que existían antes del rediseño y ahora son un apartado de Ajustes.
// Enlaces guardados (`avisos_whatsapp/vinculacion`) e `irA('vinculacion')`
// siguen llevando al mismo sitio.
const ALIAS_AJUSTES = { reglas: 'reglas', vinculacion: 'vinculacion', equipo: 'equipo' };
const seccionDe = (t) => (Object.prototype.hasOwnProperty.call(ALIAS_AJUSTES, t) ? ALIAS_AJUSTES[t] : null);

const SECCIONES = [
  ['reglas',      'Reglas del canal', 'Quién puede escribir, adjuntos, privacidad y horario'],
  ['vinculacion', 'Teléfono',         'Vincular el WhatsApp de la botica'],
  ['equipo',      'Equipo',           'Números autorizados y qué recibe cada uno'],
];

const TIPOS = {
  texto:     { label: 'Responde un texto',        ayuda: 'Contesta siempre lo mismo: formas de pago, delivery…' },
  submenu:   { label: 'Abre un submenú',          ayuda: 'Agrupa otras opciones debajo (máximo dos niveles).' },
  stock:     { label: 'Consulta stock',           ayuda: 'Pide el nombre del producto y responde con el stock real del catálogo.' },
  horario:   { label: 'Muestra el horario',       ayuda: 'Lee el horario de Ajustes › Reglas del canal.' },
  ubicacion: { label: 'Cómo llegar',              ayuda: 'Dirección y enlace del mapa.' },
  humano:    { label: 'Pasa con una persona',     ayuda: 'El bot se calla con ese cliente y te avisa.' },
  pedido:    { label: 'Toma un pedido',           ayuda: 'Le cede la conversación al bot de ventas.' },
};

const QUIEN = { todos: 'Todos', clientes: 'Solo clientes', equipo: 'Solo el equipo' };

const DIAS = [
  ['lu', 'Lu'], ['ma', 'Ma'], ['mi', 'Mi'], ['ju', 'Ju'], ['vi', 'Vi'], ['sa', 'Sá'], ['do', 'Do'],
];

const MOTIVOS = {
  fuera_de_cartera:    'Número fuera de la cartera',
  fuera_de_lista:      'Número fuera de la lista blanca',
  adjunto_no_aceptado: 'Adjunto de un tipo que no se acepta',
};

const EST_FACTURA = {
  pendiente:  { palabra: 'Por revisar', clase: 'warn' },
  procesando: { palabra: 'Registrando', clase: 'warn' },
  registrada: { palabra: 'Registrada',  clase: 'ok' },
  descartada: { palabra: 'Descartada',  clase: 'off' },
};

const MODOS_ENTRADA = [
  ['todos',    'Todos',        'Responde a cualquier número'],
  ['clientes', 'Mis clientes', 'Solo a los clientes de la cartera'],
  ['lista',    'Lista blanca', 'Solo a los números que elijas'],
];

const ADJUNTOS = [
  ['imagen',    'Fotos',        'Recetas, vouchers, facturas'],
  ['audio',     'Notas de voz', 'Se transcriben si el bot está encendido'],
  ['documento', 'Documentos',   'PDF y otros archivos'],
  ['video',     'Videos',       'Pesan mucho: vienen apagados'],
];

/* ── Hoja de estilos de la v2 ──────────────────────────────────────────────
   Solo tokens. Las reglas `.wa2 .wav-*` retocan las piezas de la v1 SOLO
   dentro de la v2: la v1 sigue pintándose como siempre para quien no tiene la
   app. Parte de ese retoque es pasar a tokens los colores que la v1 lleva
   escritos a mano, que en el tema oscuro dejaban burbujas blancas con texto
   claro. */
const CSS2 = `
.wa2.wav { gap: 10px; min-width: 0; }
.wa2-ver { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--text-2);
  background: var(--primary-bg); border: 1px solid var(--primary-border); border-radius: var(--radius-sm); padding: 8px 12px; }
.wa2-ver b { color: var(--primary); font-weight: 800; letter-spacing: .4px; font-size: 10.5px; }
.wa2-ver button { margin-left: auto; }

/* ── Piezas pequeñas ── */
.wa2-in { width: auto; min-height: 32px; box-sizing: border-box; border: 1.5px solid var(--line); border-radius: var(--radius-sm);
  background: var(--panel); color: var(--text); font: inherit; font-size: 12.5px; padding: 0 9px; }
.wa2-in:focus { outline: none; border-color: var(--primary); box-shadow: var(--focus); }
textarea.wa2-in { padding: 7px 9px; min-height: 64px; resize: vertical; width: 100%; }
.wa2-ico { display: inline-grid; place-items: center; width: 30px; height: 30px; flex-shrink: 0; padding: 0; cursor: pointer;
  border: 1px solid var(--line); border-radius: var(--radius-xs); background: var(--panel); color: var(--text-2); }
.wa2-ico svg { width: 15px; height: 15px; }
.wa2-ico:hover:not(:disabled) { border-color: var(--primary-border); color: var(--primary); background: var(--primary-bg); }
.wa2-ico.peligro:hover:not(:disabled) { border-color: var(--danger-border); color: var(--danger); background: var(--danger-bg); }
.wa2-ico.plano { border-color: transparent; background: transparent; }
.wa2-ico:disabled { opacity: .35; cursor: default; }
.wa2-ico:focus-visible { outline: none; box-shadow: var(--focus); }
.wa2-seg { display: inline-flex; gap: 2px; padding: 2px; max-width: 100%; overflow-x: auto; scrollbar-width: none;
  background: var(--panel-2); border: 1px solid var(--line); border-radius: var(--radius-sm); }
.wa2-seg::-webkit-scrollbar { display: none; }
.wa2-seg button { flex: 0 0 auto; border: 0; background: none; font: inherit; font-size: 12px; font-weight: 650; color: var(--muted);
  min-height: 28px; padding: 0 10px; border-radius: var(--radius-xs); white-space: nowrap; cursor: pointer; }
.wa2-seg button:hover:not(:disabled) { color: var(--text); }
.wa2-seg button[aria-checked="true"] { background: var(--panel); color: var(--primary); font-weight: 750; box-shadow: var(--shadow-sm); }
.wa2-seg button:focus-visible { outline: none; box-shadow: var(--focus); }
.wa2-seg button:disabled { opacity: .5; cursor: not-allowed; }
.wa2 .wa2-sw { min-height: 30px; gap: 7px; flex-shrink: 0; }
.wa2 .wa2-sw .wav-sw-t { width: 36px; height: 20px; }
.wa2 .wa2-sw .wav-sw-t i { width: 14px; height: 14px; }
.wa2 .wa2-sw input:checked + .wav-sw-t i { transform: translateX(16px); }
.wa2 .wa2-sw .wav-sw-w { width: 58px; font-size: 11px; }
.wa2 .wa2-sw.corta .wav-sw-w { width: 18px; }
.wa2-chip { display: inline-flex; align-items: center; flex-shrink: 0; font-size: 10px; font-weight: 800; letter-spacing: .3px;
  border-radius: 999px; padding: 1px 7px; border: 1px solid var(--line); color: var(--muted); background: var(--panel-2); white-space: nowrap; }
.wa2-chip.ok   { color: var(--success); border-color: var(--success-border); background: var(--success-bg); }
.wa2-chip.warn { color: var(--warning); border-color: var(--warning-border); background: var(--warning-bg); }
.wa2-chip.bad  { color: var(--danger); border-color: var(--danger-border); background: var(--danger-bg); }
.wa2-chip.info { color: var(--info); border-color: var(--info-border); background: var(--info-bg); }
.wa2-meta { font-size: 11.5px; color: var(--muted); }
.wa2-lbl { font-size: 11px; font-weight: 700; color: var(--muted); white-space: nowrap; }
.wa2-linea { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.5; }
.wa2-note { font-size: 12px; line-height: 1.5; border-radius: var(--radius-sm); padding: 7px 10px; display: flex; align-items: center;
  gap: 8px; flex-wrap: wrap; background: var(--warning-bg); border: 1px solid var(--warning-border); color: var(--text-2); }
.wa2-note.bad { background: var(--danger-bg); border-color: var(--danger-border); }
.wa2-vacio { padding: 28px 16px; text-align: center; color: var(--muted); font-size: 12.5px; }
.wa2-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.wa2-bar > .sp { flex: 1; }
.wa2-bar > .grow { flex: 1 1 200px; min-width: 0; }
.wa2-que { font-size: 11.5px; color: var(--muted); }
.wa2-que > summary { display: inline; cursor: pointer; list-style: none; color: var(--primary); font-weight: 650; }
.wa2-que > summary::-webkit-details-marker { display: none; }
.wa2-que > p { margin: 4px 0 0; line-height: 1.5; color: var(--text-2); }
.wa2-sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* ── Menú «⋯» ── */
.wa2-mas-pop { position: fixed; z-index: 60; min-width: 210px; max-width: calc(100vw - 24px); padding: 4px; display: flex;
  flex-direction: column; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius-sm); box-shadow: var(--shadow-lg); }
.wa2-mas-pop button { text-align: left; border: 0; background: none; font: inherit; font-size: 12.5px; color: var(--text);
  padding: 0 10px; min-height: 34px; border-radius: var(--radius-xs); cursor: pointer; }
.wa2-mas-pop button:hover:not(:disabled), .wa2-mas-pop button:focus-visible { background: var(--panel-2); outline: none; }
.wa2-mas-pop button.peligro { color: var(--danger); }
.wa2-mas-pop button:disabled { opacity: .45; cursor: not-allowed; }
.wa2-mas-nota { font-size: 11px; color: var(--muted); padding: 6px 10px 8px; margin-bottom: 4px; line-height: 1.45;
  border-bottom: 1px solid var(--line); max-width: 280px; }

/* ── Cabecera: una franja ── */
.wa2-hd { background: var(--panel); border: 1px solid var(--line); border-left: 3px solid var(--line-strong); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); padding: 8px 12px; display: flex; flex-direction: column; gap: 6px; }
.wa2-hd.ok { border-left-color: var(--success); }
.wa2-hd.warn { border-left-color: var(--warning); }
.wa2-hd.bad { border-left-color: var(--danger); }
.wa2-hd-l1 { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; }
.wa2-hd-meta { flex: 1 1 280px; min-width: 0; display: flex; flex-wrap: wrap; gap: 2px 14px; font-size: 12px; color: var(--muted); }
.wa2-hd-meta b { color: var(--text); font-weight: 650; font-variant-numeric: tabular-nums; }
.wa2-hd-meta b.dim { color: var(--muted-2); font-weight: 500; }
.wa2-hd-act { display: flex; align-items: center; gap: 6px; margin-left: auto; }
.wa2-hd-l2 { display: flex; align-items: center; gap: 6px 10px; flex-wrap: wrap; font-size: 12px; color: var(--text-2);
  padding-top: 6px; border-top: 1px solid var(--line); }

/* ── Pestañas: una fila que se desliza en el teléfono ── */
.wa2-tabs { position: relative; display: flex; gap: 2px; padding: 3px; max-width: 100%; overflow-x: auto; scrollbar-width: none;
  background: var(--panel-2); border: 1px solid var(--line); border-radius: var(--radius-sm); }
.wa2-tabs::-webkit-scrollbar { display: none; }
.wa2-tabs button { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 6px; border: 0; background: none; min-height: 34px;
  padding: 0 12px; border-radius: var(--radius-xs); white-space: nowrap; font: inherit; font-size: 12.5px; font-weight: 650;
  color: var(--muted); cursor: pointer; }
.wa2-tabs button:hover { color: var(--text); }
.wa2-tabs button.on { background: var(--panel); color: var(--primary); font-weight: 750; box-shadow: var(--shadow-sm); }
.wa2-tabs button:focus-visible { outline: none; box-shadow: var(--focus); }
.wa2-tabs .n { min-width: 18px; padding: 0 5px; border-radius: 999px; font-size: 10.5px; font-weight: 800; line-height: 16px;
  text-align: center; background: var(--warning-bg); color: var(--warning); border: 1px solid var(--warning-border); }
.wa2-tabs .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--warning); }

/* ── Tarjetas y filas de ajuste ── */
.wa2-card { position: relative; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); min-width: 0; overflow: hidden; }
.wa2-card-hd { display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap; padding: 9px 14px; border-bottom: 1px solid var(--line); }
.wa2-card-hd h3 { margin: 0; font-size: 13px; font-weight: 750; }
.wa2-card-hd .sub { font-size: 11.5px; color: var(--muted); flex: 1 1 200px; min-width: 0; }
.wa2-card-hd .sp { flex: 1; }
.wa2-card-bd { padding: 10px 14px; display: flex; flex-direction: column; gap: 8px; }
.wa2-grupo-t { margin: 0; padding: 9px 14px 7px; font-size: 10.5px; font-weight: 800; letter-spacing: .5px; text-transform: uppercase;
  color: var(--muted); border-bottom: 1px solid var(--line); background: var(--panel-2); }
.wa2-aj { display: flex; align-items: center; gap: 6px 12px; padding: 8px 14px; border-top: 1px solid var(--line); min-height: 46px; }
.wa2-grupo-t + .wa2-aj { border-top: 0; }
.wa2-aj-t { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.wa2-aj-t b { font-size: 13px; font-weight: 650; }
.wa2-aj-t small { font-size: 11.5px; color: var(--muted); line-height: 1.4; }
.wa2-aj-c { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.wa2-aj-pie { padding: 7px 14px 9px; border-top: 1px solid var(--line); }
.wa2-ajustes { columns: 400px 3; column-gap: 10px; }
.wa2-ajustes > .wa2-card { break-inside: avoid; margin-bottom: 10px; }
.wa2-aj.ancho { flex-wrap: wrap; }
.wa2-aj.ancho > .wa2-aj-t { flex: 1 1 180px; }
.wa2-sub { border-top: 1px solid var(--line); }
.wa2-sub > summary { cursor: pointer; list-style: none; padding: 8px 14px; font-size: 12px; font-weight: 650; color: var(--primary); }
.wa2-sub > summary::-webkit-details-marker { display: none; }
.wa2-sub > summary::before { content: '▸ '; }
.wa2-sub[open] > summary::before { content: '▾ '; }
.wa2-sub-bd { padding: 0 14px 12px; display: flex; flex-direction: column; gap: 10px; }
.wa2-dias { display: grid; grid-template-columns: 52px 1fr 1fr; gap: 5px 8px; align-items: center; max-width: 360px; }
.wa2-dias label { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; }
.wa2-dias input[type=checkbox] { width: 16px; height: 16px; margin: 0; accent-color: var(--primary); }
.wa2-dias input[type=time] { width: 100%; }
.wa2-hora { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--muted); }
.wa2-foot { position: sticky; bottom: 8px; z-index: 5; display: flex; align-items: center; justify-content: flex-end; gap: 8px;
  flex-wrap: wrap; padding: 8px 12px; background: var(--panel); border: 1px solid var(--primary-border); border-radius: var(--radius-sm);
  box-shadow: var(--shadow); }
.wa2-foot > span { margin-right: auto; font-size: 12px; font-weight: 650; color: var(--text-2); }

/* ── Acordeón de sección ── */
.wa2-acc { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow-sm); min-width: 0; }
.wa2-acc > summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap;
  padding: 10px 14px; font-size: 13px; font-weight: 750; }
.wa2-acc > summary::-webkit-details-marker { display: none; }
.wa2-acc > summary small { font-weight: 400; font-size: 11.5px; color: var(--muted); flex: 1 1 220px; min-width: 0; }
.wa2-acc > summary::after { content: ''; width: 7px; height: 7px; margin-left: auto; flex-shrink: 0; transform: rotate(45deg);
  border-right: 2px solid var(--muted); border-bottom: 2px solid var(--muted); transition: transform .15s; }
.wa2-acc[open] > summary::after { transform: rotate(-135deg); }
.wa2-acc[open] > summary { border-bottom: 1px solid var(--line); }
.wa2-acc > summary:focus-visible { outline: none; box-shadow: var(--focus); border-radius: var(--radius); }

/* ── Avisos (catálogo) ── */
.wa2-av { display: flex; align-items: center; gap: 10px; padding: 7px 14px; border-top: 1px solid var(--line); }
.wa2-card-hd + .wa2-av, .wa2-adv + .wa2-av { border-top: 0; }
.wa2-av-t { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.wa2-av-t .l1 { display: flex; align-items: center; gap: 6px; min-width: 0; }
.wa2-av-t .l1 b { font-size: 13px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa2-av-t small { font-size: 11.5px; color: var(--muted); overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical;
  -webkit-line-clamp: 1; line-clamp: 1; }
.wa2-adv { padding: 7px 14px; font-size: 11.5px; line-height: 1.5; color: var(--text-2); background: var(--warning-bg);
  border-bottom: 1px solid var(--warning-border); }
.wa2-adv b { color: var(--warning); }
.wa2-enlace { border: 0; background: none; padding: 0; font: inherit; color: var(--primary); font-weight: 650; cursor: pointer; }
.wa2-enlace:hover { text-decoration: underline; }

/* ── Menú de nodos ── */
.wa2-menu { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 10px; align-items: start; }
@media (max-width: 980px) { .wa2-menu { grid-template-columns: minmax(0, 1fr); } }
.wa2-menu-bar { padding: 8px 12px; display: flex; flex-direction: column; gap: 8px; }
.wa2-saludo { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.wa2-saludo label { font-size: 11px; font-weight: 700; color: var(--muted); }
.wa2-saludo input { flex: 1 1 220px; min-width: 0; }
.wa2-sep { width: 1px; align-self: stretch; background: var(--line); margin: 2px 4px; }
.wa2-nodo { display: flex; align-items: center; gap: 6px; padding: 5px 10px 5px 14px; border-top: 1px solid var(--line); min-height: 44px; }
.wa2-card-hd + .wa2-nodo { border-top: 0; }
.wa2-nodo.hijo { padding-left: 38px; background: var(--panel-2); }
.wa2-nodo.off .txt, .wa2-nodo.off .num { opacity: .5; }
.wa2-nodo .num { width: 22px; height: 22px; border-radius: var(--radius-xs); display: grid; place-items: center; flex-shrink: 0;
  background: var(--primary-bg); color: var(--primary); font-weight: 800; font-size: 11.5px; }
.wa2-nodo .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; border: 0; background: none; padding: 2px 0;
  text-align: left; font: inherit; color: var(--text); cursor: pointer; border-radius: var(--radius-xs); }
.wa2-nodo .txt:focus-visible { outline: none; box-shadow: var(--focus); }
.wa2-nodo .txt b { font-size: 13px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa2-nodo .txt small { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa2-nodo .txt:hover b { color: var(--primary); }
.wa2-tel { background: var(--panel-2); border: 1px solid var(--line); border-radius: var(--radius); display: flex; flex-direction: column;
  height: 500px; overflow: hidden; position: sticky; top: 12px; }
.wa2-acc .wa2-tel { position: static; border: 0; border-radius: 0; height: 440px; }
.wa2-tel-hd { padding: 7px 10px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 6px; background: var(--panel); }
.wa2-tel-bd { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
.wa2-tel-ft { display: flex; gap: 6px; padding: 7px; border-top: 1px solid var(--line); background: var(--panel); }
.wa2-tel-ft .wa2-in { flex: 1; min-width: 0; }
.wa2-bub { max-width: 85%; white-space: pre-wrap; font-size: 12.5px; line-height: 1.45; padding: 7px 10px; border-radius: var(--radius-sm);
  background: var(--panel); border: 1px solid var(--line); align-self: flex-start; word-break: break-word; color: var(--text); }
.wa2-bub.yo { align-self: flex-end; background: var(--primary-bg); border-color: var(--primary-border); }
.wa2-bub .t { display: block; font-size: 10px; color: var(--muted); margin-top: 3px; }
.wa2-bub-btns { display: flex; flex-direction: column; gap: 2px; margin-top: 6px; border-top: 1px solid var(--line); padding-top: 4px; }
.wa2-bub-btns button { border: 0; background: none; color: var(--info); font: inherit; font-size: 12.5px; font-weight: 700;
  min-height: 30px; cursor: pointer; border-radius: var(--radius-xs); }
.wa2-bub-btns button:hover { background: var(--panel-2); }
.wa2-bub-list { display: flex; flex-direction: column; margin-top: 6px; border: 1px solid var(--line); border-radius: var(--radius-sm); overflow: hidden; }
.wa2-bub-list button { border: 0; border-bottom: 1px solid var(--line); background: var(--panel); text-align: left; font: inherit;
  font-size: 12.5px; padding: 7px 10px; cursor: pointer; color: var(--text); }
.wa2-bub-list button:last-child { border-bottom: 0; }
.wa2-bub-list button:hover { background: var(--primary-bg); }

/* ── Bandeja de conversaciones ── */
.wa2-inbox { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 10px; height: clamp(440px, calc(100dvh - 230px), 760px); }
.wa2-lista, .wa2-hilo { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow-sm);
  display: flex; flex-direction: column; overflow: hidden; min-height: 0; min-width: 0; }
.wa2-lista-hd { display: flex; align-items: center; gap: 6px; padding: 8px; border-bottom: 1px solid var(--line); }
.wa2-lista-hd .wa2-in { flex: 1 1 auto; min-width: 0; }
.wa2-lista-fl { padding: 6px 8px; border-bottom: 1px solid var(--line); }
.wa2-lista-bd { overflow-y: auto; flex: 1; }
.wa2-it { display: flex; flex-direction: column; gap: 2px; padding: 8px 12px; border: 0; border-bottom: 1px solid var(--line); background: none;
  width: 100%; text-align: left; font: inherit; color: var(--text); cursor: pointer; }
.wa2-it:hover { background: var(--panel-2); }
.wa2-it.on { background: var(--primary-bg); box-shadow: inset 3px 0 0 var(--primary); }
.wa2-it:focus-visible { outline: none; box-shadow: inset 0 0 0 2px var(--primary); }
.wa2-it .l1 { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 700; min-width: 0; }
.wa2-it .l1 .nom { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.wa2-it .l1 .h { margin-left: auto; flex-shrink: 0; font-size: 10.5px; font-weight: 500; color: var(--muted); }
.wa2-it .l2 { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa2-hilo-hd { display: flex; align-items: center; gap: 6px; padding: 7px 10px; border-bottom: 1px solid var(--line); background: var(--panel); }
.wa2-hilo-quien { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.wa2-hilo-quien b { font-size: 13.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa2-hilo-quien span { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa2-hilo-bd { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 6px; background: var(--panel-2); }
.wa2-solo-mv { display: none; }
@media (max-width: 760px) {
  .wa2-inbox { grid-template-columns: minmax(0, 1fr); height: auto; }
  .wa2-inbox .wa2-lista { max-height: calc(100dvh - 190px); min-height: 360px; }
  .wa2-inbox .wa2-hilo { height: calc(100dvh - 160px); min-height: 420px; }
  .wa2-inbox.con-hilo .wa2-lista { display: none; }
  .wa2-inbox:not(.con-hilo) .wa2-hilo { display: none; }
  .wa2-solo-mv { display: inline-grid; }
}

/* ── Tablas densas y cifras ── */
.wa2-tbl-scroll { position: relative; overflow-x: auto; }
.wa2-tbl { width: 100%; border-collapse: collapse; }
.wa2-tbl th { text-align: left; font-size: 10px; font-weight: 800; letter-spacing: .5px; color: var(--muted); padding: 7px 10px;
  border-bottom: 1px solid var(--line); background: var(--panel-2); white-space: nowrap; }
.wa2-tbl td { font-size: 12px; padding: 6px 10px; border-bottom: 1px solid var(--line); vertical-align: middle; }
.wa2-tbl tbody tr:last-child td { border-bottom: 0; }
.wa2-tbl tr.sel td { background: var(--primary-bg); }
.wa2-tbl tbody tr.clic { cursor: pointer; }
.wa2-tbl tbody tr.clic:hover td { background: var(--panel-2); }
.wa2-tbl tbody tr.clic:focus-visible { outline: none; box-shadow: inset 0 0 0 2px var(--primary); }
.wa2-tbl td.num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.wa2-tbl td.acc { width: 1%; text-align: right; }
.wa2-tbl .wa2-meta { font-size: 11px; }
.wa2-tbl .corta { display: block; max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa2-tbl input.wa2-in { width: 100%; min-height: 30px; }
.wa2-dir { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: var(--radius-xs); font-weight: 800;
  font-size: 11px; background: var(--panel-2); color: var(--text-2); }
.wa2-dir.in { background: var(--primary-bg); color: var(--primary); }
.wa2-stats { display: flex; flex-wrap: wrap; gap: 6px; }
.wa2-stat { display: inline-flex; align-items: baseline; gap: 6px; padding: 3px 10px; border: 1px solid var(--line); border-radius: 999px;
  background: var(--panel); font-size: 11.5px; color: var(--muted); }
.wa2-stat b { font-size: 14px; font-weight: 800; color: var(--text); font-variant-numeric: tabular-nums; }
.wa2-stat.bad { border-color: var(--danger-border); background: var(--danger-bg); }
.wa2-stat.bad b { color: var(--danger); }
.wa2-msg { white-space: pre-wrap; background: var(--panel-2); border: 1px solid var(--line); border-radius: var(--radius-sm);
  padding: 9px 11px; font-size: 12.5px; line-height: 1.5; word-break: break-word; }
.wa2-img { max-width: 100%; max-height: 420px; border-radius: var(--radius-sm); border: 1px solid var(--line); }
.wa2-adj { margin-top: 4px; min-height: 26px; padding: 0 8px; font: inherit; font-size: 11.5px; cursor: pointer; color: var(--text-2);
  border: 1px solid var(--line); border-radius: var(--radius-xs); background: var(--panel); }
.wa2-fac-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 14px; }
.wa2-fac-campos { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-content: start; }

/* ── Las piezas de la v1, dentro de la v2 ── */
.wa2 .wav-card { box-shadow: var(--shadow-sm); }
.wa2 .wav-card-hd { padding: 9px 14px; }
.wa2 .wav-card-hd b { font-size: 13px; }
.wa2 .wav-btn { min-height: 32px; padding: 0 11px; font-size: 12px; }
.wa2 .wav-f input { min-height: 34px; font-size: 12.5px; }
.wa2 .wav-sw input:checked + .wav-sw-t { background: var(--success); border-color: var(--success); }
.wa2 .wav-sw input:checked ~ .wav-sw-w { color: var(--success); }
.wa2 .wav-sw-t i { box-shadow: var(--shadow-sm); }
.wa2 .wav-row { padding: 9px 14px; gap: 10px; }
.wa2 .wav-vinc-body { padding: 12px 14px; gap: 10px; }
.wa2 .wav-num { font-size: 16px; }
.wa2 .wav-vinc-est { padding: 3px 10px; font-size: 11.5px; }
.wa2 .wav-vinc-est.ok, .wa2 .wav-tag.ok { color: var(--success); border-color: var(--success-border); background: var(--success-bg); }
.wa2 .wav-vinc-est.warn, .wa2 .wav-tag.warn { color: var(--warning); border-color: var(--warning-border); background: var(--warning-bg); }
.wa2 .wav-vinc-est.bad { color: var(--danger); border-color: var(--danger-border); background: var(--danger-bg); }
.wa2 .wav-vinc-err { color: var(--danger); }
.wa2 .wav-tip { border-color: var(--warning-border); background: var(--warning-bg); padding: 8px 10px; }
.wa2 .wav-tip svg { stroke: var(--warning); }
.wa2 .wav-vivo .wav-punto { background: var(--success); }
.wa2 .wav-vivo.roto { color: var(--warning); }
.wa2 .wav-vivo.roto .wav-punto { background: var(--warning); }
.wa2 .wav-via, .wa2 .wav-paso, .wa2 .wav-mot { padding: 11px 12px; gap: 9px; }
.wa2 .wav-mot-plegable > summary { list-style: none; cursor: pointer; }
.wa2 .wav-mot-plegable > summary::-webkit-details-marker { display: none; }
.wa2 .wav-mot-plegable > summary::after { content: 'Cambiar'; margin-left: auto; font-size: 11.5px; font-weight: 650; color: var(--primary); }
.wa2 .wav-mot-plegable[open] > summary::after { content: 'Cerrar'; }
.wa2 .wav-mot-plegable:not([open]) { gap: 0; }
.wa2 .wav-explica details { display: inline; }
.wa2 .wav-explica summary { display: inline; cursor: pointer; list-style: none; color: var(--primary); font-weight: 650; }
.wa2 .wav-explica summary::-webkit-details-marker { display: none; }
.wa2 .wav-explica details[open] > p { margin-top: 4px; }
/* Equipo */
.wa2 .wav-chip { border-color: var(--line); color: var(--text-2); opacity: 1; font-size: 11.5px; }
.wa2 .wav-chip.on { border-color: var(--primary-border); background: var(--primary-bg); color: var(--primary); font-weight: 700; }
.wa2 .wav-dest { border-top: 1px solid var(--line); padding: 8px 14px; }
.wa2 .wav-dest-hd b { font-size: 13px; }
.wa2 .wav-dest-hd .num { color: var(--muted); opacity: 1; font-size: 12px; font-variant-numeric: tabular-nums; }
.wa2 .wav-chips { margin-top: 6px; }
.wa2 .wav-prox { padding: 6px 14px; margin: 0; color: var(--muted); opacity: 1; font-size: 12px; }
.wa2 .wav-add { padding: 10px 14px 12px; margin: 0; border-top: 1px solid var(--line); background: var(--panel-2); }
/* Menú del dueño */
.wa2-acc .wav-card { border: 0; border-radius: 0; box-shadow: none; }
.wa2-acc .wav-card > .wav-card-hd { display: none; }
.wa2-acc .wav-mnu-grid { padding: 12px 14px; }
.wa2 .wav-opt { padding: 7px 10px; gap: 10px; border-color: var(--line); background: var(--panel); }
.wa2 .wav-opt.dyn { border-color: var(--success-border); background: var(--success-bg); }
.wa2 .wav-opt-body input.err { border-color: var(--danger); }
.wa2 .wav-tag-ok { color: var(--success); border-color: var(--success-border); background: var(--success-bg); }
.wa2 .wav-tag-no { color: var(--danger); border-color: var(--danger-border); background: var(--danger-bg); }
.wa2 .wav-chat { background: var(--panel-2); min-height: 360px; }
.wa2 .wav-bub { background: var(--panel); color: var(--text); box-shadow: var(--shadow-sm); border: 1px solid var(--line); }

@media (max-width: 640px) {
  .wa2-ico { width: 36px; height: 36px; }
  .wa2 .wa2-sw { min-height: 36px; }
  .wa2-aj.ancho { flex-wrap: wrap; }
  .wa2-aj.ancho .wa2-aj-c { width: 100%; justify-content: flex-start; }
  .wa2-av-t small { -webkit-line-clamp: 2; line-clamp: 2; }
  .wa2-av .wav-sw-w, .wa2-nodo .wav-sw-w { display: none; }
  .wa2-sin-mv, .wa2-tbl .wa2-opc { display: none; }
  .wa2-sep { display: none; }
  .wa2-fac-campos { grid-template-columns: 1fr; }
  .wa2-tbl .corta { max-width: 150px; }
  .wa2-tbl th, .wa2-tbl td { padding: 6px 8px; }
}
`;

// ─── utilidades ───────────────────────────────────────────────────────────────

const put = (url, body) => apiFetch(url, { method: 'PUT', body: JSON.stringify(body) });
const post = (url, body = {}) => apiFetch(url, { method: 'POST', body: JSON.stringify(body) });
const del = (url) => apiFetch(url, { method: 'DELETE' });

function fmtNumero(n) {
  const d = String(n || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('51')) return `+51 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
  return d || '—';
}

function money(v) {
  const n = Number(v || 0);
  return `S/ ${n.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const clonar = (o) => JSON.parse(JSON.stringify(o || {}));

function Chip({ clase = '', children }) {
  return <span className={clase ? `wa2-chip ${clase}` : 'wa2-chip'}>{children}</span>;
}

/* ── Iconos en línea (SVG, sin emoji). El color lo hereda del botón. ── */
const svg = {
  viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2,
  strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
};
const IcoMas = <svg {...svg}><circle cx="5" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="19" cy="12" r="1.2" fill="currentColor" /></svg>;
const IcoRecargar = <svg {...svg}><path d="M20 11a8 8 0 10-1.9 6.3" /><path d="M20 4v6h-6" /></svg>;
const IcoVolver = <svg {...svg}><path d="M15 18l-6-6 6-6" /></svg>;
const IcoArriba = <svg {...svg}><path d="M12 19V5" /><path d="M5 12l7-7 7 7" /></svg>;
const IcoAbajo = <svg {...svg}><path d="M12 5v14" /><path d="M19 12l-7 7-7-7" /></svg>;
const IcoEnviar = <svg {...svg}><path d="M21 3L10.5 13.5" /><path d="M21 3l-6.8 18-3.7-7.5L3 9.8 21 3z" /></svg>;
const IcoBorrar = <svg {...svg}><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /></svg>;
const IcoDescargar = <svg {...svg}><path d="M12 3v12" /><path d="M7 10l5 5 5-5" /><path d="M5 21h14" /></svg>;

/** Interruptor del sistema (checkbox real bajo una pista), con la palabra al lado. */
function Interruptor({ checked, onChange, disabled, etiqueta, palabra = true, palabras = ['Encendido', 'Apagado'] }) {
  const corta = palabras[0].length <= 3;
  return (
    <label className={`wav-sw wa2-sw${corta ? ' corta' : ''}`}>
      <input type="checkbox" checked={!!checked} disabled={disabled} aria-label={etiqueta}
        onChange={e => onChange(e.target.checked)} />
      <span className="wav-sw-t" aria-hidden="true"><i /></span>
      {palabra && <span className="wav-sw-w" aria-hidden="true">{checked ? palabras[0] : palabras[1]}</span>}
    </label>
  );
}

/** Control segmentado: una sola elección entre pocas opciones, a la vista. */
function Segmento({ valor, opciones, onCambio, etiqueta, disabled }) {
  return (
    <div className="wa2-seg" role="radiogroup" aria-label={etiqueta}>
      {opciones.map(([v, t, ayuda]) => (
        <button key={v} type="button" role="radio" aria-checked={valor === v} title={ayuda} disabled={disabled}
          onClick={() => onCambio(v)}>{t}</button>
      ))}
    </div>
  );
}

/**
 * Menú «⋯» con las acciones escritas. Se pinta con `position: fixed` desde el
 * botón para que ningún contenedor con `overflow: hidden` (la bandeja, el hilo)
 * lo recorte; y se cierra al desplazar, porque ya no estaría junto a su botón.
 * `acciones`: [{ etiqueta, onClick, peligro, disabled } | { nota } | false].
 */
function MenuMas({ acciones = [], etiqueta = 'Más acciones' }) {
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  const pop = useRef(null);
  const lista = acciones.filter(Boolean);
  const abierto = !!pos;

  useEffect(() => {
    if (!abierto) return undefined;
    const cerrar = () => setPos(null);
    const fuera = (e) => { if (!pop.current?.contains(e.target) && !btn.current?.contains(e.target)) cerrar(); };
    const tecla = (e) => { if (e.key === 'Escape') { cerrar(); btn.current?.focus(); } };
    document.addEventListener('mousedown', fuera);
    document.addEventListener('keydown', tecla);
    window.addEventListener('resize', cerrar);
    window.addEventListener('scroll', cerrar, true);
    const t = setTimeout(() => pop.current?.querySelector('button:not(:disabled)')?.focus(), 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', fuera);
      document.removeEventListener('keydown', tecla);
      window.removeEventListener('resize', cerrar);
      window.removeEventListener('scroll', cerrar, true);
    };
  }, [abierto]);

  if (!lista.some(a => !a.nota)) return null;

  const abrir = () => {
    if (abierto) { setPos(null); return; }
    const r = btn.current.getBoundingClientRect();
    const alto = lista.length * 38 + 16;
    const right = Math.max(8, window.innerWidth - r.right);
    setPos(r.bottom + alto > window.innerHeight - 8
      ? { bottom: window.innerHeight - r.top + 4, right }
      : { top: r.bottom + 4, right });
  };

  return (
    <>
      <button ref={btn} type="button" className="wa2-ico" aria-label={etiqueta} title={etiqueta}
        aria-haspopup="menu" aria-expanded={abierto} onClick={abrir}>{IcoMas}</button>
      {abierto && (
        <div ref={pop} className="wa2-mas-pop" role="menu" aria-label={etiqueta} style={pos}>
          {lista.map((a, i) => (a.nota
            ? <div key={i} className="wa2-mas-nota">{a.nota}</div>
            : (
              <button key={i} type="button" role="menuitem" className={a.peligro ? 'peligro' : undefined} disabled={a.disabled}
                onClick={() => { setPos(null); a.onClick?.(); }}>{a.etiqueta}</button>
            )))}
        </div>
      )}
    </>
  );
}

/** El archivo de un entrante: se pide con el token (no es una URL pública). */
function useAdjunto(inboxId) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!inboxId) return undefined;
    let vivo = true; let obj = '';
    setUrl(''); setError('');
    fetchApiBlob(`/avisos/v2/adjunto/${inboxId}`, 'adjunto')
      .then(({ blob }) => { if (!vivo) return; obj = URL.createObjectURL(blob); setUrl(obj); })
      .catch((e) => { if (vivo) setError(e.message || 'No se pudo bajar el archivo.'); });
    return () => { vivo = false; if (obj) URL.revokeObjectURL(obj); };
  }, [inboxId]);
  return { url, error };
}

/** Fila de ajuste: qué es · (ayuda de una línea) · control a la derecha. */
function FilaAjuste({ titulo, ayuda, ancho = false, children }) {
  return (
    <div className={ancho ? 'wa2-aj ancho' : 'wa2-aj'}>
      <div className="wa2-aj-t"><b>{titulo}</b>{ayuda && <small>{ayuda}</small>}</div>
      <div className="wa2-aj-c">{children}</div>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Ajustes › Reglas del canal
// ═════════════════════════════════════════════════════════════════════════════

function ReglasTab({ estado, onGuardado, toast, dialog, irA }) {
  const original = estado?.reglas;
  const [r, setR] = useState(() => clonar(original));
  const [guardando, setGuardando] = useState(false);
  useEffect(() => { setR(clonar(original)); }, [original]);

  const sucio = JSON.stringify(r) !== JSON.stringify(original);
  const set = (k, v) => setR(p => ({ ...p, [k]: v }));
  const setIn = (k, sub, v) => setR(p => ({ ...p, [k]: { ...p[k], [sub]: v } }));
  const setDia = (d, k, v) => setR(p => ({
    ...p, horario: { ...p.horario, dias: { ...p.horario.dias, [d]: { ...p.horario.dias[d], [k]: v } } },
  }));

  const guardar = async () => {
    if (r.modo_entrantes !== 'todos' && original?.modo_entrantes === 'todos') {
      const ok = await dialog.confirm({
        title: 'Filtrar quién le escribe al bot',
        text: r.modo_entrantes === 'lista'
          ? 'Solo tu equipo y los números de la lista blanca recibirán respuesta. El resto no se entera de que fue filtrado y su mensaje queda en la bitácora como descartado.'
          : 'Solo tu equipo, la lista blanca y los clientes de la cartera recibirán respuesta. Los números desconocidos quedan en la bitácora como descartados.',
        confirmText: 'Sí, filtrar',
      });
      if (!ok) return;
    }
    setGuardando(true);
    try {
      const res = await put('/avisos/v2/reglas', r);
      onGuardado(res.reglas);
      toast('Reglas guardadas.', 'success');
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se guardaron las reglas', text: e.message });
    } finally { setGuardando(false); }
  };

  if (!r || !r.adjuntos) return null;
  const res = estado?.resumen || {};
  const botLee = !!estado?.bot_lee || !!r.menu_activo;
  const modo = MODOS_ENTRADA.find(m => m[0] === r.modo_entrantes);
  const diasAbiertos = DIAS.filter(([d]) => r.horario?.dias?.[d]?.on).length;

  return (
    <>
      <div className="wa2-ajustes">
        <section className="wa2-card" aria-labelledby="wa2-g-quien">
          <h4 className="wa2-grupo-t" id="wa2-g-quien">Quién puede escribirle al bot</h4>
          <FilaAjuste titulo="Responde a" ancho
            ayuda={`${modo ? modo[2] : 'Elige una opción'}. Tu equipo pasa siempre.`}>
            <Segmento etiqueta="Quién puede escribirle al bot" valor={r.modo_entrantes}
              opciones={MODOS_ENTRADA} onCambio={v => set('modo_entrantes', v)} />
          </FilaAjuste>
          <FilaAjuste titulo="Lista blanca"
            ayuda={`${res.clientes_con_celular ?? 0} clientes con celular en la cartera · ${res.lista_blanca ?? 0} en la lista`}>
            <Shared.Button size="sm" onClick={() => irA('conversaciones', 'lista')}>Gestionar</Shared.Button>
          </FilaAjuste>
          <div className="wa2-aj-pie">
            <details className="wa2-que">
              <summary>Los grupos y los estados se ignoran siempre.</summary>
              <p>Un mensaje de un grupo donde metieron el número no es una consulta a la botica, y contestarlo le escribiría a todo el grupo. Los números fuera de la regla no reciben respuesta ni se enteran de que fueron filtrados.</p>
            </details>
          </div>
        </section>

        <section className="wa2-card" aria-labelledby="wa2-g-adj">
          <h4 className="wa2-grupo-t" id="wa2-g-adj">Adjuntos que envían los clientes</h4>
          {ADJUNTOS.map(([k, t, s]) => (
            <FilaAjuste key={k} titulo={t} ayuda={s}>
              <Interruptor checked={!!r.adjuntos[k]} onChange={v => setIn('adjuntos', k, v)}
                etiqueta={`Aceptar ${t.toLowerCase()}`} palabras={['Sí', 'No']} />
            </FilaAjuste>
          ))}
          <FilaAjuste titulo="Borrar adjuntos a los" ayuda="Lo no aceptado se descarta sin bajarlo. Las fotos de tu equipo pasan siempre.">
            <select className="wa2-in" value={r.retencion_dias} aria-label="Borrar adjuntos a los"
              onChange={e => set('retencion_dias', Number(e.target.value))}>
              <option value={30}>30 días</option><option value={90}>90 días</option><option value={365}>1 año</option>
            </select>
          </FilaAjuste>
        </section>

        <section className="wa2-card" aria-labelledby="wa2-g-priv">
          <h4 className="wa2-grupo-t" id="wa2-g-priv">Privacidad</h4>
          <FilaAjuste titulo="Tapar datos sensibles" ayuda="Tarjetas, DNI y claves se guardan como ••••. El bot lee el original.">
            <Interruptor checked={!!r.censurar} onChange={v => set('censurar', v)} etiqueta="Tapar datos sensibles" palabras={['Sí', 'No']} />
          </FilaAjuste>
          <FilaAjuste titulo="No guardar el texto" ayuda="La bitácora y la bandeja solo dirán «mensaje recibido».">
            <Interruptor checked={!!r.no_guardar_texto} disabled={botLee && !r.no_guardar_texto}
              onChange={v => set('no_guardar_texto', v)} etiqueta="No guardar el texto de las conversaciones" palabras={['Sí', 'No']} />
          </FilaAjuste>
          {botLee && (
            <div className="wa2-aj-pie">
              <div className="wa2-note">Con el texto sin guardar, el bot no puede seguir la conversación: solo se enciende con el bot y el menú apagados.</div>
            </div>
          )}
        </section>

        <section className="wa2-card" aria-labelledby="wa2-g-hor">
          <h4 className="wa2-grupo-t" id="wa2-g-hor">Horario del bot</h4>
          <FilaAjuste titulo="Horario de atención"
            ayuda={r.horario.activo ? `${diasAbiertos} de 7 días abiertos · hora de Lima` : 'Fuera de horario responde una vez al día y te avisa.'}>
            <Interruptor checked={!!r.horario.activo} onChange={v => setIn('horario', 'activo', v)} etiqueta="Horario del bot" />
          </FilaAjuste>
          <details className="wa2-sub">
            <summary>Días, horas y respuesta fuera de horario</summary>
            <div className="wa2-sub-bd">
              <p className="wa2-linea">Fuera de horario responde un solo mensaje al día por cliente, guarda la consulta y te avisa. Hora de Lima.</p>
              <div className="wa2-dias" style={{ opacity: r.horario.activo ? 1 : 0.5 }}>
                <span className="wa2-meta" />
                <span className="wa2-meta">Abre</span>
                <span className="wa2-meta">Cierra</span>
                {DIAS.map(([d, t]) => (
                  <React.Fragment key={d}>
                    <label><input type="checkbox" checked={!!r.horario.dias[d]?.on} onChange={e => setDia(d, 'on', e.target.checked)} />{t}</label>
                    <input className="wa2-in" type="time" aria-label={`${t}: abre`} value={r.horario.dias[d]?.abre || ''} disabled={!r.horario.dias[d]?.on}
                      onChange={e => setDia(d, 'abre', e.target.value)} />
                    <input className="wa2-in" type="time" aria-label={`${t}: cierra`} value={r.horario.dias[d]?.cierra || ''} disabled={!r.horario.dias[d]?.on}
                      onChange={e => setDia(d, 'cierra', e.target.value)} />
                  </React.Fragment>
                ))}
              </div>
              <Shared.Field label="Respuesta fuera de horario">
                <textarea className="wa2-in" maxLength={400} value={r.horario.mensaje} onChange={e => setIn('horario', 'mensaje', e.target.value)} />
              </Shared.Field>
            </div>
          </details>
        </section>
      </div>

      {sucio && (
        <div className="wa2-foot" role="region" aria-label="Cambios sin guardar">
          <span>Tienes cambios sin guardar</span>
          <Shared.Button onClick={() => setR(clonar(original))} disabled={guardando}>Descartar</Shared.Button>
          <Shared.Button variant="primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar reglas'}</Shared.Button>
        </div>
      )}
    </>
  );
}

function AjustesTab({ seccion, onSeccion, estado, onReglas, toast, dialog, irA, avisos, onCanalCambio }) {
  return (
    <>
      <div className="wa2-bar">
        <Segmento etiqueta="Apartado de ajustes" valor={seccion} opciones={SECCIONES} onCambio={onSeccion} />
      </div>
      {seccion === 'vinculacion' ? <VinculacionWhatsApp compacto dialog={dialog} toast={toast} onCambio={onCanalCambio} />
        : seccion === 'equipo' ? <DestinatariosYFlujos dialog={dialog} toast={toast} tipos={avisos} />
          : <ReglasTab estado={estado} onGuardado={onReglas} toast={toast} dialog={dialog} irA={irA} />}
    </>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Menú de nodos
// ═════════════════════════════════════════════════════════════════════════════

function NodoModal({ nodo, nodos, onClose, onSaved, toast }) {
  const editar = !!nodo?.id;
  const [f, setF] = useState(() => ({
    etiqueta: nodo?.etiqueta || '',
    tipo_accion: nodo?.tipo_accion || 'texto',
    quien_ve: nodo?.quien_ve || 'todos',
    padre_id: nodo?.padre_id ?? '',
    activo: nodo?.activo ?? true,
    texto: nodo?.parametros?.texto || '',
    mapa: nodo?.parametros?.mapa || '',
  }));
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setError(''); };

  const submenus = nodos.filter(n => n.tipo_accion === 'submenu' && !n.padre_id && n.id !== nodo?.id);

  const guardar = async () => {
    if (!f.etiqueta.trim()) { setError('Escribe cómo se llama la opción.'); return; }
    setGuardando(true);
    try {
      const cuerpo = {
        etiqueta: f.etiqueta, tipo_accion: f.tipo_accion, quien_ve: f.quien_ve, activo: f.activo,
        padre_id: f.padre_id === '' ? null : Number(f.padre_id),
        parametros: { texto: f.texto, mapa: f.mapa },
      };
      const res = editar ? await put(`/avisos/v2/nodos/${nodo.id}`, cuerpo) : await post('/avisos/v2/nodos', cuerpo);
      toast(editar ? 'Opción actualizada.' : 'Opción agregada.', 'success');
      onSaved(res.nodos);
    } catch (e) { setError(e.message); } finally { setGuardando(false); }
  };

  const pideTexto = ['texto', 'humano', 'pedido', 'stock', 'submenu', 'ubicacion'].includes(f.tipo_accion);

  return (
    <Shared.Modal open title={editar ? `Editar «${nodo.etiqueta}»` : 'Nueva opción del menú'} onClose={onClose}
      footer={<>
        <Shared.Button onClick={onClose}>Cancelar</Shared.Button>
        <Shared.Button variant="primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Shared.Button>
      </>}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Shared.Field label="Cómo la ve el cliente *" error={error}>
          <input autoFocus maxLength={80} value={f.etiqueta} placeholder="Ej. Consultar stock" onChange={e => set('etiqueta', e.target.value)} />
        </Shared.Field>
        <Shared.Field label="Qué hace" hint={TIPOS[f.tipo_accion]?.ayuda}>
          <select value={f.tipo_accion} onChange={e => set('tipo_accion', e.target.value)}>
            {Object.entries(TIPOS).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
          </select>
        </Shared.Field>
        {pideTexto && (
          <Shared.Field label={f.tipo_accion === 'texto' ? 'Respuesta *' : 'Mensaje (opcional)'}
            hint={f.tipo_accion === 'texto' ? 'Lo que el bot contesta, palabra por palabra.' : 'Si lo dejas vacío, el bot usa su frase por defecto.'}>
            <textarea rows={4} maxLength={1000} value={f.texto} onChange={e => set('texto', e.target.value)} />
          </Shared.Field>
        )}
        {f.tipo_accion === 'ubicacion' && (
          <Shared.Field label="Enlace del mapa" hint="Pega el enlace de Google Maps de la botica.">
            <input maxLength={300} value={f.mapa} placeholder="https://maps.app.goo.gl/…" onChange={e => set('mapa', e.target.value)} />
          </Shared.Field>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12 }}>
          <Shared.Field label="Quién la ve">
            <select value={f.quien_ve} onChange={e => set('quien_ve', e.target.value)}>
              {Object.entries(QUIEN).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
            </select>
          </Shared.Field>
          <Shared.Field label="Dentro de">
            <select value={f.padre_id} disabled={f.tipo_accion === 'submenu'} onChange={e => set('padre_id', e.target.value)}>
              <option value="">Menú principal</option>
              {submenus.map(s => <option key={s.id} value={s.id}>{s.etiqueta}</option>)}
            </select>
          </Shared.Field>
        </div>
        <div className="wa2-aj" style={{ padding: 0, border: 0 }}>
          <div className="wa2-aj-t"><b>Activa</b><small>Una opción apagada no aparece en el menú, pero se conserva.</small></div>
          <div className="wa2-aj-c"><Interruptor checked={f.activo} onChange={v => set('activo', v)} etiqueta="Opción activa" palabras={['Sí', 'No']} /></div>
        </div>
      </div>
    </Shared.Modal>
  );
}

/** Cómo se ve en el teléfono: hasta 3 botones debajo, o una lista que se abre. */
function BurbujaInteractiva({ m, onElegir }) {
  const [abierta, setAbierta] = useState(false);
  const it = m.inter || {};
  const ops = it.opciones || [];
  const lista = ops.length > 3;
  return (
    <div className="wa2-bub">
      {it.cuerpo || m.t}
      {it.pie && it.pie.trim() && <span className="t">{it.pie}</span>}
      {lista ? (
        <div className="wa2-bub-btns">
          <button type="button" onClick={() => setAbierta(a => !a)}>☰ {it.boton || 'Ver opciones'}</button>
          {abierta && (
            <div className="wa2-bub-list">
              {ops.map(o => <button key={o.id} type="button" onClick={() => { setAbierta(false); onElegir(o); }}>{o.titulo}</button>)}
            </div>
          )}
        </div>
      ) : (
        <div className="wa2-bub-btns">
          {ops.map(o => <button key={o.id} type="button" onClick={() => onElegir(o)}>{o.titulo}</button>)}
        </div>
      )}
      <span className="t">{m.h}</span>
    </div>
  );
}

function VistaPrevia({ toast }) {
  const [chat, setChat] = useState([]);
  const [texto, setTexto] = useState('');
  const [como, setComo] = useState('cliente');
  const [ocupado, setOcupado] = useState(false);

  // `visto` = lo que aparece en la burbuja del cliente; `t` = lo que viaja
  // (al tocar un botón viaja su id, como hace WhatsApp).
  const enviar = async (t, reiniciar = false, visto = t) => {
    setOcupado(true);
    const ahora = new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
    if (!reiniciar) setChat(c => [...c, { yo: true, t: visto, h: ahora }]);
    try {
      const r = await post('/avisos/v2/nodos/preview', { texto: t, reiniciar, como });
      setChat(c => [...(reiniciar ? [] : c), ...(r.respuestas || []).map(x => (
        typeof x === 'string' ? { yo: false, t: x, h: ahora } : { yo: false, t: x.texto, inter: x.interactivo, h: ahora }
      ))]);
    } catch (e) { toast(e.message, 'warning'); } finally { setOcupado(false); }
  };

  useEffect(() => { enviar('hola', true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [como]);

  return (
    <div className="wa2-tel" aria-label="Vista previa del menú">
      <div className="wa2-tel-hd">
        <b style={{ fontSize: 12.5 }} title="No envía nada por WhatsApp: simula la conversación.">Vista previa</b>
        <span style={{ flex: 1 }} />
        <select className="wa2-in" style={{ minHeight: 30 }} value={como} onChange={e => setComo(e.target.value)} aria-label="Probar como">
          <option value="cliente">Como cliente</option>
          <option value="desconocido">Como desconocido</option>
          <option value="equipo">Como equipo</option>
        </select>
        <button type="button" className="wa2-ico" title="Empezar de nuevo" aria-label="Empezar de nuevo" onClick={() => enviar('hola', true)}>{IcoRecargar}</button>
      </div>
      <div className="wa2-tel-bd">
        {chat.map((m, i) => (m.inter ? (
          <BurbujaInteractiva key={i} m={m} onElegir={(o) => enviar(o.id, false, o.titulo)} />
        ) : (
          <div key={i} className={m.yo ? 'wa2-bub yo' : 'wa2-bub'}>{m.t}<span className="t">{m.h}</span></div>
        )))}
      </div>
      <form className="wa2-tel-ft" onSubmit={e => { e.preventDefault(); if (texto.trim()) { enviar(texto.trim()); setTexto(''); } }}>
        <input className="wa2-in" value={texto} placeholder="Escribe como cliente: 1, menú…" aria-label="Mensaje de prueba" onChange={e => setTexto(e.target.value)} />
        <Shared.Button size="sm" variant="primary" type="submit" disabled={ocupado || !texto.trim()}>Enviar</Shared.Button>
      </form>
      <div className="wa2-meta" style={{ padding: '0 10px 7px', background: 'var(--panel)' }}>Simulación: no envía nada por WhatsApp.</div>
    </div>
  );
}

function MenuTab({ reglas, onReglas, toast, dialog }) {
  const movil = useEsMovil();
  const [nodos, setNodos] = useState(null);
  const [modal, setModal] = useState(null);
  const [saludo, setSaludo] = useState(reglas?.menu_saludo || '');
  const [verDueno, setVerDueno] = useState(false);

  const cargar = useCallback(async () => {
    try { const r = await apiFetch('/avisos/v2/nodos'); setNodos(r.nodos || []); }
    catch (e) { setNodos([]); toast(e.message, 'warning'); }
  }, [toast]);
  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { setSaludo(reglas?.menu_saludo || ''); }, [reglas?.menu_saludo]);

  const raiz = useMemo(() => (nodos || []).filter(n => !n.padre_id), [nodos]);
  const hijos = (id) => (nodos || []).filter(n => n.padre_id === id);

  const guardarRegla = async (cambio, msg) => {
    try { const r = await put('/avisos/v2/reglas', cambio); onReglas(r.reglas); if (msg) toast(msg, 'success'); }
    catch (e) { await dialog.alert({ icon: '⚠️', title: 'No se pudo guardar', text: e.message }); }
  };

  const [enviandoPrueba, setEnviandoPrueba] = useState(false);
  const formato = reglas?.menu_formato || 'texto';
  const cambiarFormato = (v) => { if (v !== formato) guardarRegla({ menu_formato: v }, v === 'botones' ? 'El menú saldrá con botones.' : 'El menú saldrá en texto numerado.'); };
  const enviarPrueba = async () => {
    setEnviandoPrueba(true);
    try {
      const r = await post('/avisos/v2/nodos/enviar-prueba');
      await dialog.alert({ icon: r.respaldo ? '⚠️' : '📱', title: r.respaldo ? 'Salió como texto' : 'Mira tu teléfono', text: r.message });
    } catch (e) { await dialog.alert({ icon: '⚠️', title: 'No se envió', text: e.message }); }
    finally { setEnviandoPrueba(false); }
  };

  const toggleMenu = async (on) => {
    if (on) {
      const ok = await dialog.confirm({
        title: 'Encender el menú del bot',
        text: 'Desde ahora, el primer mensaje de cada cliente recibe este menú. Lo que el menú no reconozca sigue hacia el bot de ventas (si está encendido) o te llega como aviso.',
        confirmText: 'Encender',
      });
      if (!ok) return;
    }
    guardarRegla({ menu_activo: on }, on ? 'Menú encendido.' : 'Menú apagado.');
  };

  const mover = async (lista, i, d) => {
    const ids = lista.map(n => n.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try { const r = await put('/avisos/v2/nodos-orden', { ids }); setNodos(r.nodos); } catch (e) { toast(e.message, 'warning'); }
  };

  const toggleNodo = async (n) => {
    try {
      const r = await put(`/avisos/v2/nodos/${n.id}`, { ...n, parametros: n.parametros || {}, activo: !n.activo });
      setNodos(r.nodos);
    } catch (e) { toast(e.message, 'warning'); }
  };

  const quitar = async (n) => {
    const h = hijos(n.id).length;
    const ok = await dialog.confirm({
      title: `¿Eliminar «${n.etiqueta}»?`,
      text: h ? `Es un submenú: se eliminan también sus ${h} opciones.` : 'Si solo quieres ocultarla, apágala.',
      danger: true,
    });
    if (!ok) return;
    try { const r = await del(`/avisos/v2/nodos/${n.id}`); setNodos(r.nodos); } catch (e) { toast(e.message, 'warning'); }
  };

  const fila = (n, i, lista, esHijo) => (
    <div key={n.id} className={`wa2-nodo${esHijo ? ' hijo' : ''}${n.activo ? '' : ' off'}`}>
      <span className="num" aria-hidden="true">{i + 1}</span>
      <button type="button" className="txt" onClick={() => setModal(n)} title="Editar esta opción">
        <b>{n.etiqueta}</b>
        <small>{TIPOS[n.tipo_accion]?.label || n.tipo_accion} · {QUIEN[n.quien_ve] || n.quien_ve}{n.activo ? '' : ' · apagada'}</small>
      </button>
      <button type="button" className="wa2-ico plano" disabled={i === 0} onClick={() => mover(lista, i, -1)}
        aria-label={`Subir «${n.etiqueta}»`} title="Subir">{IcoArriba}</button>
      <button type="button" className="wa2-ico plano" disabled={i === lista.length - 1} onClick={() => mover(lista, i, 1)}
        aria-label={`Bajar «${n.etiqueta}»`} title="Bajar">{IcoAbajo}</button>
      <Interruptor checked={n.activo} onChange={() => toggleNodo(n)} palabras={['Activa', 'Apagada']}
        etiqueta={`«${n.etiqueta}»: ${n.activo ? 'activa' : 'apagada'}`} />
      <MenuMas etiqueta={`Acciones de «${n.etiqueta}»`} acciones={[
        { etiqueta: 'Editar', onClick: () => setModal(n) },
        { etiqueta: 'Eliminar…', peligro: true, onClick: () => quitar(n) },
      ]} />
    </div>
  );

  const vista = <VistaPrevia toast={toast} key={JSON.stringify([reglas?.menu_formato, nodos?.map(n => [n.id, n.activo, n.orden, n.etiqueta])])} />;

  return (
    <>
      <section className="wa2-card wa2-menu-bar" aria-label="Estado y formato del menú">
        <div className="wa2-bar">
          <Shared.Badge type={reglas?.menu_activo ? 'success' : 'neutral'}>{reglas?.menu_activo ? 'Menú encendido' : 'Menú apagado'}</Shared.Badge>
          <Shared.Button size="sm" variant={reglas?.menu_activo ? 'ghost' : 'primary'} onClick={() => toggleMenu(!reglas?.menu_activo)}>
            {reglas?.menu_activo ? 'Apagar menú' : 'Encender menú'}
          </Shared.Button>
          <span className="wa2-sep" aria-hidden="true" />
          <span className="wa2-bar" style={{ flexWrap: 'nowrap', maxWidth: '100%' }}>
            <span className="wa2-lbl">Formato</span>
            <Segmento etiqueta="Formato del menú" valor={formato} onCambio={cambiarFormato} opciones={[
              ['texto', 'Texto numerado', 'El cliente responde «1», «2»… Se ve en cualquier teléfono'],
              ['botones', 'Botones y listas', 'Hasta 3 opciones: botones; de 4 a 10: una lista que se abre'],
            ]} />
          </span>
          {formato === 'botones' && (
            <Shared.Button size="sm" onClick={enviarPrueba} disabled={enviandoPrueba}>{enviandoPrueba ? 'Enviando…' : 'Enviar a mi teléfono'}</Shared.Button>
          )}
        </div>
        {formato === 'botones' && (
          <details className="wa2-que">
            <summary>Pruébalo en tu teléfono antes de encender el menú.</summary>
            <p>Cada menú lleva también su versión numerada: si el servidor rechaza los botones sale en texto y lo verás en la bitácora. Pero un teléfono puede recibirlos y no mostrarlos, y eso no lo avisa nadie.</p>
          </details>
        )}
        <div className="wa2-saludo">
          <label htmlFor="wa2-saludo">Saludo</label>
          <input id="wa2-saludo" className="wa2-in" maxLength={300} value={saludo}
            placeholder="«Hola 👋 ¿En qué te ayudo?»" onChange={e => setSaludo(e.target.value)} />
          <Shared.Button size="sm" disabled={saludo === (reglas?.menu_saludo || '')}
            onClick={() => guardarRegla({ menu_saludo: saludo }, 'Saludo guardado.')}>Guardar saludo</Shared.Button>
        </div>
      </section>

      {/* Menús por flujo: clásico ↔ flujo (flujos/MenuAFlujo.jsx). */}
      <section className="wa2-card" aria-labelledby="wa2-mf-cli">
        <div className="wa2-card-hd">
          <h3 id="wa2-mf-cli">Menú de clientes como flujo</h3>
          <span className="sub">Edítalo en el constructor de flujos. Un solo sistema contesta cada mensaje: el flujo o el menú clásico, nunca los dos.</span>
        </div>
        <MenuAFlujo audiencia="cliente" toast={toast} dialog={dialog} />
      </section>

      <div className="wa2-menu">
        <section className="wa2-card" aria-labelledby="wa2-ops">
          <div className="wa2-card-hd">
            <h3 id="wa2-ops">Opciones para clientes</h3>
            <span className="sub">Lo que recibe un cliente al escribir por primera vez o al responder «menú».</span>
            <Shared.Button size="sm" variant="primary" onClick={() => setModal({})}>＋ Nueva opción</Shared.Button>
          </div>
          {nodos === null ? <div className="wa2-vacio">Cargando el menú…</div>
            : raiz.length === 0 ? <div className="wa2-vacio">El menú está vacío. Agrega la primera opción.</div>
              : raiz.map((n, i) => (
                <React.Fragment key={n.id}>
                  {fila(n, i, raiz, false)}
                  {n.tipo_accion === 'submenu' && hijos(n.id).map((h, j, arr) => fila(h, j, arr, true))}
                </React.Fragment>
              ))}
        </section>

        {movil ? (
          <details className="wa2-acc">
            <summary>Vista previa <small>Prueba el menú como lo vería un cliente.</small></summary>
            {vista}
          </details>
        ) : vista}
      </div>

      <details className="wa2-acc" onToggle={e => setVerDueno(e.currentTarget.open)}>
        <summary>
          Menú del dueño (gerencia)
          <small>Tus consultas por WhatsApp (ventas, caja, stock). Sale en el formato elegido arriba; con más de 10 opciones, en texto.</small>
        </summary>
        {verDueno && (
          <>
            <MenuAFlujo audiencia="gerencia" toast={toast} dialog={dialog} />
            <ConstructorMenu toast={toast} />
          </>
        )}
      </details>

      {modal && <NodoModal nodo={modal} nodos={nodos || []} toast={toast} onClose={() => setModal(null)}
        onSaved={(ns) => { setModal(null); setNodos(ns); }} />}
    </>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Conversaciones + lista blanca
// ═════════════════════════════════════════════════════════════════════════════

function Adjunto({ inboxId, tipo }) {
  const [ver, setVer] = useState(false);
  const { url, error } = useAdjunto(ver ? inboxId : null);
  if (!ver) return <button type="button" className="wa2-adj" onClick={() => setVer(true)}>Ver {tipo}</button>;
  if (error) return <span className="wa2-meta">{error}</span>;
  if (!url) return <span className="wa2-meta">Bajando…</span>;
  if (tipo === 'imagen') return <img className="wa2-img" src={url} alt="Adjunto" />;
  if (tipo === 'audio') return <audio controls src={url} />;
  if (tipo === 'video') return <video controls src={url} className="wa2-img" />;
  return <a href={url} target="_blank" rel="noopener noreferrer">Abrir documento</a>;
}

function Hilo({ numero, item, toast, dialog, onCambio, onListaBlanca, onEliminada, onVolver }) {
  const [d, setD] = useState(null);
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);

  const cargar = useCallback(async () => {
    try { setD(await apiFetch(`/avisos/v2/conversaciones/${numero}`)); } catch (e) { toast(e.message, 'warning'); }
  }, [numero, toast]);
  useEffect(() => { setD(null); cargar(); }, [cargar]);

  const accion = async (a) => {
    try { await post(`/avisos/v2/conversaciones/${numero}/${a}`); await cargar(); onCambio(); }
    catch (e) { toast(e.message, 'warning'); }
  };

  const responder = async (e) => {
    e.preventDefault();
    if (!texto.trim()) return;
    setEnviando(true);
    try {
      const r = await post(`/avisos/v2/conversaciones/${numero}/responder`, { texto: texto.trim() });
      toast(r.message, r.ok ? 'success' : 'warning');
      setTexto(''); await cargar(); onCambio();
    } catch (err) { toast(err.message, 'warning'); } finally { setEnviando(false); }
  };

  const eliminar = async () => {
    const ok = await dialog.confirm({
      title: `¿Eliminar la conversación con ${item?.nombre || fmtNumero(numero)}?`,
      text: 'Se borran sus mensajes recibidos y las respuestas del bot y del equipo. Los avisos del catálogo que salieron a este número se conservan en la bitácora. No se puede deshacer.',
      confirmText: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    try { const r = await del(`/avisos/v2/conversaciones/${numero}`); toast(r.message || 'Conversación eliminada.', 'success'); onEliminada(); }
    catch (e) { toast(e.message, 'warning'); }
  };

  const humano = d?.estado === 'humano';
  const nombre = item?.nombre || fmtNumero(numero);
  return (
    <section className="wa2-hilo" aria-label={`Conversación con ${nombre}`}>
      <header className="wa2-hilo-hd">
        <button type="button" className="wa2-ico plano wa2-solo-mv" onClick={onVolver} aria-label="Volver a la lista">{IcoVolver}</button>
        <div className="wa2-hilo-quien">
          <b>{nombre}</b>
          <span>{fmtNumero(numero)}{item?.cliente ? ' · cliente de la cartera' : ''}</span>
        </div>
        <span className="wa2-sin-mv"><Chip clase={humano ? 'warn' : 'ok'}>{humano ? 'LA LLEVA UNA PERSONA' : 'LA LLEVA EL BOT'}</Chip></span>
        {humano
          ? <Shared.Button size="sm" onClick={() => accion('devolver')} title="El bot vuelve a contestar a este cliente">Devolver al bot</Shared.Button>
          : <Shared.Button size="sm" variant="primary" onClick={() => accion('tomar')} title="El bot se calla con este cliente">Tomar</Shared.Button>}
        <MenuMas etiqueta="Acciones de la conversación" acciones={[
          !item?.lista_blanca && { etiqueta: 'Añadir a la lista blanca', onClick: () => onListaBlanca(numero, item?.nombre) },
          { etiqueta: 'Eliminar conversación…', peligro: true, onClick: eliminar },
        ]} />
      </header>
      <div className="wa2-hilo-bd">
        {!d ? <div className="wa2-vacio">Cargando…</div>
          : d.mensajes.length === 0 ? <div className="wa2-vacio">Sin mensajes.</div>
            : d.mensajes.map(m => (
              <div key={m.id} className={m.sentido === 'saliente' ? 'wa2-bub yo' : 'wa2-bub'}>
                {m.texto || (m.tipo && m.tipo !== 'texto' ? `[${m.tipo}]` : '')}
                {m.adjunto && <div><Adjunto inboxId={m.inbox_id} tipo={m.tipo} /></div>}
                <span className="t">
                  {fmtCuando(m.at)}
                  {m.sentido === 'saliente' && ` · ${m.aviso === 'respuesta' ? 'Persona' : m.aviso === 'bot' ? 'Bot' : m.aviso}`}
                  {m.sentido === 'saliente' && m.estado !== 'enviado' && ` · ${ESTADOS_BITACORA[m.estado]?.palabra || m.estado}`}
                </span>
              </div>
            ))}
      </div>
      <form className="wa2-tel-ft" onSubmit={responder}>
        <input className="wa2-in" value={texto} maxLength={3000} onChange={e => setTexto(e.target.value)} aria-label="Tu respuesta"
          placeholder={humano ? 'Escribe tu respuesta…' : 'Responder silencia al bot con este cliente'} />
        <Shared.Button variant="primary" type="submit" disabled={enviando || !texto.trim()}>{enviando ? 'Enviando…' : 'Enviar'}</Shared.Button>
      </form>
    </section>
  );
}

function ListaBlanca({ toast, dialog, precarga, onCambio }) {
  const [items, setItems] = useState(null);
  const [numero, setNumero] = useState(precarga?.numero || '');
  const [nombre, setNombre] = useState(precarga?.nombre || '');
  const [error, setError] = useState('');

  const cargar = useCallback(async () => {
    try { setItems((await apiFetch('/avisos/v2/lista-blanca')).items || []); } catch (e) { setItems([]); toast(e.message, 'warning'); }
  }, [toast]);
  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { if (precarga) { setNumero(precarga.numero || ''); setNombre(precarga.nombre || ''); } }, [precarga]);

  const agregar = async (e) => {
    e.preventDefault();
    try {
      const r = await post('/avisos/v2/lista-blanca', { numero, nombre });
      setItems(r.items); setNumero(''); setNombre(''); setError(''); onCambio?.();
      toast('Número agregado a la lista blanca.', 'success');
    } catch (err) { setError(err.message); }
  };

  const quitar = async (it) => {
    const ok = await dialog.confirm({ title: `¿Quitar ${it.nombre || fmtNumero(it.numero)}?`, text: 'Si el canal filtra por lista, dejará de recibir respuesta.', danger: true });
    if (!ok) return;
    try { setItems((await del(`/avisos/v2/lista-blanca/${it.id}`)).items); onCambio?.(); } catch (err) { toast(err.message, 'warning'); }
  };

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <p className="wa2-linea">Números que siempre reciben respuesta, aunque no estén en la cartera. Cuentan si «Responde a» (Ajustes › Reglas) está en «Mis clientes» o «Lista blanca».</p>
      <form className="wa2-bar" onSubmit={agregar}>
        <input className="wa2-in" inputMode="tel" placeholder="Celular (9 dígitos)" aria-label="Celular" value={numero}
          onChange={e => { setNumero(e.target.value); setError(''); }} style={{ flex: '1 1 140px' }} />
        <input className="wa2-in" placeholder="Nombre (opcional)" aria-label="Nombre" value={nombre} maxLength={120}
          onChange={e => setNombre(e.target.value)} style={{ flex: '2 1 160px' }} />
        <Shared.Button variant="primary" type="submit" disabled={!numero.trim()}>Agregar</Shared.Button>
      </form>
      {error && <div className="wa2-note bad" role="alert">{error}</div>}
      {items === null ? <div className="wa2-vacio">Cargando…</div>
        : items.length === 0 ? <div className="wa2-vacio">Nadie en la lista todavía.</div>
          : (
            <div className="wa2-card">
              <table className="wa2-tbl">
                <thead><tr><th>NÚMERO</th><th>NOMBRE</th><th><span className="wa2-sr">Acciones</span></th></tr></thead>
                <tbody>
                  {items.map(it => (
                    <tr key={it.id}>
                      <td className="num">{fmtNumero(it.numero)}</td>
                      <td>{it.nombre || <span className="wa2-meta">—</span>}</td>
                      <td className="acc">
                        <button type="button" className="wa2-ico peligro" onClick={() => quitar(it)}
                          aria-label={`Quitar ${it.nombre || fmtNumero(it.numero)} de la lista`} title="Quitar de la lista">{IcoBorrar}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
    </div>
  );
}

function ConversacionesTab({ toast, dialog, sub, onResumen }) {
  const [items, setItems] = useState(null);
  const [sel, setSel] = useState(null);
  const [q, setQ] = useState('');
  const [filtro, setFiltro] = useState('');
  const [verLista, setVerLista] = useState(sub === 'lista');
  const [precarga, setPrecarga] = useState(null);

  const cargar = useCallback(async () => {
    try { setItems((await apiFetch('/avisos/v2/conversaciones')).items || []); } catch (e) { setItems([]); toast(e.message, 'warning'); }
  }, [toast]);
  useEffect(() => { cargar(); }, [cargar]);

  const visibles = useMemo(() => (items || []).filter(it => {
    if (filtro === 'humano' && it.estado !== 'humano') return false;
    if (filtro === 'descartado' && !it.descartado) return false;
    if (!q.trim()) return true;
    const t = q.trim().toLowerCase();
    return String(it.numero).includes(t.replace(/\D/g, '') || '§') || String(it.nombre || '').toLowerCase().includes(t) || String(it.ultimo || '').toLowerCase().includes(t);
  }), [items, q, filtro]);

  const item = (items || []).find(i => i.numero === sel);

  const eliminarTodas = async () => {
    const n = (items || []).length;
    const ok = await dialog.confirm({
      title: `¿Eliminar las ${n} conversaciones?`,
      text: 'Se borran TODOS los mensajes recibidos de la botica y las respuestas del bot y del equipo, de todos los números. Los avisos del catálogo se conservan en la bitácora. No se puede deshacer.',
      confirmText: 'Sí, eliminar todas',
      danger: true,
    });
    if (!ok) return;
    const palabra = await dialog.prompt({ title: 'Confirmación final', label: 'Escribe ELIMINAR para continuar' });
    if ((palabra || '').trim().toUpperCase() !== 'ELIMINAR') { toast('Cancelado: no se borró nada.', 'warning'); return; }
    try {
      const r = await apiFetch('/avisos/v2/conversaciones', { method: 'DELETE', body: JSON.stringify({ confirmar: 'SI' }) });
      toast(r.message || 'Conversaciones eliminadas.', 'success');
      setSel(null); cargar(); onResumen();
    } catch (e) { toast(e.message, 'warning'); }
  };

  return (
    <>
      <div className={`wa2-inbox${sel ? ' con-hilo' : ''}`}>
        <section className="wa2-lista" aria-label="Conversaciones de los últimos 30 días">
          <div className="wa2-lista-hd">
            <input className="wa2-in" type="search" placeholder="Buscar nombre, número o texto" aria-label="Buscar conversación"
              value={q} onChange={e => setQ(e.target.value)} />
            <button type="button" className="wa2-ico" onClick={cargar} aria-label="Actualizar la bandeja" title="Actualizar">{IcoRecargar}</button>
            <MenuMas etiqueta="Más acciones de la bandeja" acciones={[
              { etiqueta: 'Lista blanca…', onClick: () => { setPrecarga(null); setVerLista(true); } },
              { etiqueta: 'Eliminar todas las conversaciones…', peligro: true, disabled: !items || items.length === 0, onClick: eliminarTodas },
            ]} />
          </div>
          <div className="wa2-lista-fl">
            <Segmento etiqueta="Filtrar conversaciones" valor={filtro} onCambio={setFiltro} opciones={[
              ['', 'Todas'],
              ['humano', 'Con una persona', 'Las lleva una persona'],
              ['descartado', 'Filtradas', 'Filtradas por las reglas'],
            ]} />
          </div>
          <div className="wa2-lista-bd">
            {items === null ? <div className="wa2-vacio">Cargando…</div>
              : items.length === 0 ? <div className="wa2-vacio">No hay conversaciones en los últimos 30 días.</div>
                : visibles.length === 0 ? <div className="wa2-vacio">Ninguna conversación coincide.</div>
                  : visibles.map(it => (
                    <button key={it.numero} type="button" className={sel === it.numero ? 'wa2-it on' : 'wa2-it'}
                      aria-current={sel === it.numero ? 'true' : undefined} onClick={() => setSel(it.numero)}>
                      <span className="l1">
                        <span className="nom">{it.nombre || fmtNumero(it.numero)}</span>
                        {it.estado === 'humano' && <Chip clase="warn">PERSONA</Chip>}
                        {it.descartado && <Chip>FILTRADA</Chip>}
                        <span className="h">{fmtCuando(it.recibido_at)}</span>
                      </span>
                      <span className="l2">{it.descartado ? (MOTIVOS[it.descartado] || it.descartado) : (it.ultimo || `[${it.tipo}]`)}</span>
                    </button>
                  ))}
          </div>
        </section>
        {sel ? (
          <Hilo numero={sel} item={item} toast={toast} dialog={dialog} onCambio={cargar}
            onVolver={() => setSel(null)}
            onEliminada={() => { setSel(null); cargar(); onResumen(); }}
            onListaBlanca={(n, nombre) => { setPrecarga({ numero: n, nombre: nombre || '' }); setVerLista(true); }} />
        ) : (
          <section className="wa2-hilo"><div className="wa2-vacio">Elige una conversación para leerla, tomarla o responder.</div></section>
        )}
      </div>

      <Shared.Modal open={verLista} title="Lista blanca" onClose={() => setVerLista(false)}
        footer={<Shared.Button onClick={() => setVerLista(false)}>Cerrar</Shared.Button>}>
        {verLista && <ListaBlanca toast={toast} dialog={dialog} precarga={precarga} onCambio={() => { cargar(); onResumen(); }} />}
      </Shared.Modal>
    </>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Facturas por foto
// ═════════════════════════════════════════════════════════════════════════════

function FacturaModal({ f, onClose, onHecho, toast, dialog }) {
  const [l, setL] = useState(() => clonar(f.lectura));
  const [ocupado, setOcupado] = useState('');
  const { url, error } = useAdjunto(f.inbox_id);
  const editable = f.estado === 'pendiente';
  const items = Array.isArray(l.items) ? l.items : [];
  const setItem = (i, k, v) => setL(p => ({ ...p, items: p.items.map((x, j) => (j === i ? { ...x, [k]: v } : x)) }));
  const total = items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.cost || 0), 0);
  const sucio = JSON.stringify(l) !== JSON.stringify(f.lectura);

  const guardar = async () => {
    await put(`/avisos/v2/facturas/${f.id}`, { lectura: l });
  };

  const confirmar = async () => {
    const ok = await dialog.confirm({
      title: 'Registrar esta compra',
      text: `Entra a Compras con ${items.length} producto(s) por ${money(l.total ?? total)}: suma stock, crea los lotes y, si es al crédito, la cuenta por pagar. Los productos que no estén en el catálogo se crean sin precio de venta.`,
      confirmText: 'Registrar compra',
    });
    if (!ok) return;
    setOcupado('confirmar');
    try {
      if (sucio) await guardar();
      const r = await post(`/avisos/v2/facturas/${f.id}/confirmar`);
      toast(`Compra registrada${r.codigo ? ` (${r.codigo})` : ''}.`, 'success');
      onHecho();
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se registró', text: e.message });
    } finally { setOcupado(''); }
  };

  const descartar = async () => {
    const ok = await dialog.confirm({ title: '¿Descartar esta factura?', text: 'No entra a Compras. La foto se conserva en la conversación.', danger: true });
    if (!ok) return;
    setOcupado('descartar');
    try { await post(`/avisos/v2/facturas/${f.id}/descartar`); toast('Factura descartada.', 'success'); onHecho(); }
    catch (e) { toast(e.message, 'warning'); } finally { setOcupado(''); }
  };

  const guardarSolo = async () => {
    setOcupado('guardar');
    try { await guardar(); toast('Cambios guardados.', 'success'); onHecho(false); } catch (e) { toast(e.message, 'warning'); } finally { setOcupado(''); }
  };

  const campo = (k, label, type = 'text') => (
    <Shared.Field label={label}>
      <input type={type} value={l[k] ?? ''} disabled={!editable} onChange={e => setL(p => ({ ...p, [k]: e.target.value }))} />
    </Shared.Field>
  );

  return (
    <Shared.Modal open width="lg" title={`Factura ${f.documento || ''} · ${f.proveedor || 'proveedor sin leer'}`} onClose={onClose}
      footer={editable ? <>
        <Shared.Button variant="danger" onClick={descartar} disabled={!!ocupado}>Descartar</Shared.Button>
        <span style={{ flex: 1 }} />
        {sucio && <Shared.Button onClick={guardarSolo} disabled={!!ocupado}>Guardar cambios</Shared.Button>}
        <Shared.Button variant="primary" onClick={confirmar} disabled={!!ocupado}>{ocupado === 'confirmar' ? 'Registrando…' : 'Confirmar y registrar'}</Shared.Button>
      </> : <Shared.Button onClick={onClose}>Cerrar</Shared.Button>}>
      <div className="wa2-fac-grid">
        <div>
          {error ? <div className="wa2-note">{error}</div> : url ? <img className="wa2-img" src={url} alt="Foto de la factura" /> : <div className="wa2-vacio">Bajando la foto…</div>}
        </div>
        <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
          {f.motivo && <div className="wa2-note">Último intento: {f.motivo}</div>}
          <div className="wa2-fac-campos">
            {campo('provider', 'Proveedor')}
            {campo('ruc', 'RUC')}
            {campo('document', 'Comprobante')}
            {campo('issue_date', 'Fecha', 'date')}
            {campo('total', 'Total S/', 'number')}
            {campo('due_date', 'Vence (crédito)', 'date')}
          </div>
        </div>
      </div>
      <div className="wa2-tbl-scroll" style={{ marginTop: 12 }}>
        <table className="wa2-tbl" style={{ minWidth: editable ? 620 : 0 }}>
          <thead><tr><th>PRODUCTO</th><th style={{ width: 80 }}>CANT.</th><th style={{ width: 100 }}>COSTO</th><th style={{ width: 110 }}>LOTE</th><th style={{ width: 140 }}>VENCE</th></tr></thead>
          <tbody>
            {items.map((it, i) => (
              <tr key={i}>
                <td>{editable ? <input className="wa2-in" aria-label="Producto" value={it.name || ''} onChange={e => setItem(i, 'name', e.target.value)} /> : it.name}
                  {!it.product_id && <div className="wa2-meta">Nuevo en el catálogo</div>}</td>
                <td>{editable ? <input className="wa2-in" aria-label="Cantidad" type="number" value={it.qty ?? ''} onChange={e => setItem(i, 'qty', e.target.value)} /> : it.qty}</td>
                <td>{editable ? <input className="wa2-in" aria-label="Costo" type="number" step="0.01" value={it.cost ?? ''} onChange={e => setItem(i, 'cost', e.target.value)} /> : money(it.cost)}</td>
                <td>{editable ? <input className="wa2-in" aria-label="Lote" value={it.lot || ''} onChange={e => setItem(i, 'lot', e.target.value)} /> : (it.lot || '—')}</td>
                <td>{editable ? <input className="wa2-in" aria-label="Vence" type="date" value={it.expiry || ''} onChange={e => setItem(i, 'expiry', e.target.value)} /> : (it.expiry || '—')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="wa2-meta" style={{ marginTop: 8, textAlign: 'right' }}>Suma de líneas: {money(total)}{l.total != null && Math.abs(Number(l.total) - total) > 0.05 ? ` · el total leído es ${money(l.total)}: revisa` : ''}</div>
    </Shared.Modal>
  );
}

function FacturasTab({ reglas, onReglas, toast, dialog, onResumen }) {
  const [datos, setDatos] = useState(null);
  const [estado, setEstado] = useState('pendiente');
  const [abierta, setAbierta] = useState(null);

  const cargar = useCallback(async () => {
    try { setDatos(await apiFetch(`/avisos/v2/facturas${estado ? `?estado=${estado}` : ''}`)); } catch (e) { setDatos({ items: [] }); toast(e.message, 'warning'); }
  }, [estado, toast]);
  useEffect(() => { cargar(); }, [cargar]);

  const cambiarModo = async (modo) => {
    if (modo === 'directo') {
      const ok = await dialog.confirm({
        title: 'Registrar sin revisar',
        text: 'Cada foto que mande tu equipo entrará a Compras al instante, con lo que la lectura entienda. Si la foto sale borrosa, el error llega al stock sin que nadie lo mire.',
        confirmText: 'Registrar directo',
        danger: true,
      });
      if (!ok) return;
    }
    try { const r = await put('/avisos/v2/reglas', { facturas_modo: modo }); onReglas(r.reglas); toast('Modo guardado.', 'success'); }
    catch (e) { toast(e.message, 'warning'); }
  };

  const items = datos?.items || [];
  return (
    <>
      <div className="wa2-bar">
        <Segmento etiqueta="Qué facturas ver" valor={estado} onCambio={setEstado} opciones={[
          ['pendiente', 'Por revisar'], ['registrada', 'Registradas'], ['descartada', 'Descartadas'], ['', 'Todas'],
        ]} />
        <button type="button" className="wa2-ico" onClick={cargar} aria-label="Actualizar las facturas" title="Actualizar">{IcoRecargar}</button>
        <span className="sp" />
        <span className="wa2-bar" style={{ flexWrap: 'nowrap', maxWidth: '100%' }}>
        <span className="wa2-lbl">Al llegar una foto</span>
        <Segmento etiqueta="Qué hacer al llegar una foto" valor={reglas?.facturas_modo} onCambio={cambiarModo} opciones={[
          ['revisar', 'Revisar antes', 'Queda como borrador hasta que la confirmes'],
          ['directo', 'Registrar directo', 'Entra a Compras al instante, como en la versión clásica'],
        ]} />
        </span>
      </div>
      <p className="wa2-linea">El dueño y los números con permiso de facturas mandan la foto por WhatsApp; se lee sola y aquí decides si entra a Compras.</p>

      <section className="wa2-card" aria-label="Facturas por foto">
        {datos === null ? <div className="wa2-vacio">Cargando…</div>
          : items.length === 0 ? (
            <div className="wa2-vacio">
              {estado === 'pendiente' ? 'No hay facturas por revisar. Cuando alguien del equipo mande una foto, aparecerá aquí.' : 'Nada en esta lista.'}
            </div>
          ) : (
            <div className="wa2-tbl-scroll">
              <table className="wa2-tbl">
                <thead><tr><th>RECIBIDA</th><th>PROVEEDOR</th><th className="wa2-opc">COMPROBANTE</th><th className="wa2-opc">PROD.</th><th>TOTAL</th><th>ESTADO</th></tr></thead>
                <tbody>
                  {items.map(f => {
                    const est = EST_FACTURA[f.estado] || { palabra: f.estado, clase: '' };
                    return (
                      <tr key={f.id} className="clic" tabIndex={0} onClick={() => setAbierta(f)}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setAbierta(f); } }}>
                        <td className="num">{fmtCuando(f.created_at)}<div className="wa2-meta">{fmtNumero(f.numero)}</div></td>
                        <td><b>{f.proveedor || '—'}</b>{f.ruc && <div className="wa2-meta">RUC {f.ruc}</div>}</td>
                        <td className="num wa2-opc">{f.documento || '—'}{f.codigo_compra && <div className="wa2-meta">Compra {f.codigo_compra}</div>}</td>
                        <td className="num wa2-opc">{Array.isArray(f.lectura?.items) ? f.lectura.items.length : 0}</td>
                        <td className="num">{f.total != null ? money(f.total) : '—'}</td>
                        <td><Chip clase={est.clase}>{est.palabra}</Chip>{f.motivo && f.estado === 'pendiente' && <div className="wa2-meta">Falló: {f.motivo}</div>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>

      {abierta && <FacturaModal f={abierta} toast={toast} dialog={dialog} onClose={() => setAbierta(null)}
        onHecho={(cerrar = true) => { if (cerrar) setAbierta(null); cargar(); onResumen(); }} />}
    </>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Avisos: el catálogo de la v1 + «No molestar» y «Silenciar»
// ═════════════════════════════════════════════════════════════════════════════

/** Un público del catálogo: filas «aviso · frecuencia · Probar · interruptor». */
function GrupoAvisos({ titulo, sub, advertencia, lista, vacio, conectado, probando, onToggle, onProbar }) {
  return (
    <section className="wa2-card" aria-label={titulo}>
      <div className="wa2-card-hd"><h3>{titulo}</h3><span className="sub">{sub}</span></div>
      {advertencia && <div className="wa2-adv" role="note"><b>Van a terceros.</b> {advertencia}</div>}
      {lista.length === 0 ? <div className="wa2-vacio">{vacio}</div> : lista.map(a => {
        const frec = FRECUENCIAS[a.frecuencia] || { corta: a.frecuencia || 'Sin definir', larga: '' };
        return (
          <div className="wa2-av" key={a.clave}>
            <div className="wa2-av-t" title={a.descripcion}>
              <span className="l1"><b>{a.titulo}</b><span className="wa2-chip" title={frec.larga}>{frec.corta}</span></span>
              <small>{a.descripcion}</small>
            </div>
            <button type="button" className="wa2-ico" disabled={!conectado || probando === a.clave} onClick={() => onProbar(a)}
              aria-label={probando === a.clave ? `Enviando la prueba de «${a.titulo}»` : `Probar «${a.titulo}»`}
              title={conectado ? 'Probar: envía un ejemplo con datos reales a tu teléfono' : 'Necesitas la sesión de WhatsApp conectada para probar'}>
              {probando === a.clave ? <span aria-hidden="true">…</span> : IcoEnviar}
            </button>
            <Interruptor checked={!!a.activo} onChange={v => onToggle(a, v)} etiqueta={`${a.titulo}: ${a.activo ? 'encendido' : 'apagado'}`} />
          </div>
        );
      })}
    </section>
  );
}

function CatalogoTab({ avisos, setAvisos, nota, conectado, cargado, reglas, onReglas, toast, dialog, onProbar, probando, irA }) {
  const [nm, setNm] = useState(reglas?.no_molestar || { activo: false, desde: '22:00', hasta: '07:00' });
  const [q, setQ] = useState('');
  useEffect(() => { if (reglas?.no_molestar) setNm(reglas.no_molestar); }, [reglas?.no_molestar]);

  const silenciado = reglas?.silenciar_hasta && new Date(reglas.silenciar_hasta) > new Date();
  const guardar = async (cambio, msg) => {
    try { const r = await put('/avisos/v2/reglas', cambio); onReglas(r.reglas); toast(msg, 'success'); } catch (e) { toast(e.message, 'warning'); }
  };

  const cambiarAviso = async (aviso, on) => {
    if (on && aviso.publico === 'cliente') {
      const ok = await dialog.confirm({
        title: `Encender «${aviso.titulo}»`,
        text: `${nota || 'Este aviso va a clientes: exige que hayan aceptado recibirlo y respeta la baja.'}\n\nEnciéndelo solo si tus clientes aceptaron que les escribas.`,
        confirmText: 'Tengo su consentimiento',
      });
      if (!ok) return;
    }
    const antes = avisos;
    setAvisos(p => p.map(a => (a.clave === aviso.clave ? { ...a, activo: on } : a)));
    try {
      const r = await put('/avisos/toggle', { clave: aviso.clave, activo: on });
      if (!!r?.activo !== on) setAvisos(p => p.map(a => (a.clave === aviso.clave ? { ...a, activo: !!r?.activo } : a)));
    } catch (e) { setAvisos(antes); toast(e.message, 'warning'); }
  };

  const filtra = (a) => !q.trim() || `${a.titulo} ${a.descripcion}`.toLowerCase().includes(q.trim().toLowerCase());
  const delDueno = avisos.filter(a => a.publico !== 'cliente' && filtra(a));
  const delCliente = avisos.filter(a => a.publico === 'cliente' && filtra(a));
  const encendidos = avisos.filter(a => a.activo).length;
  const nmCambiado = JSON.stringify(nm) !== JSON.stringify(reglas?.no_molestar);
  const vacio = q.trim() ? 'No hay avisos con ese nombre.' : 'No hay avisos de este tipo instalados.';

  return (
    <>
      <section className="wa2-card" aria-label="Pausas de los avisos">
        <FilaAjuste titulo="No molestar" ancho ayuda="Retiene lo no urgente en ese rango y lo envía al terminar.">
          <label className="wa2-hora">De <input className="wa2-in" type="time" value={nm.desde} aria-label="No molestar desde"
            onChange={e => setNm(p => ({ ...p, desde: e.target.value }))} /></label>
          <label className="wa2-hora">a <input className="wa2-in" type="time" value={nm.hasta} aria-label="No molestar hasta"
            onChange={e => setNm(p => ({ ...p, hasta: e.target.value }))} /></label>
          <Interruptor checked={!!nm.activo} onChange={v => setNm(p => ({ ...p, activo: v }))} etiqueta="No molestar" />
          <Shared.Button size="sm" variant="primary" disabled={!nmCambiado}
            onClick={() => guardar({ no_molestar: nm }, 'Horario de «No molestar» guardado.')}>Guardar</Shared.Button>
        </FilaAjuste>
        <FilaAjuste titulo="Silenciar"
          ayuda={silenciado
            ? `Silenciado hasta las ${new Date(reglas.silenciar_hasta).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}.`
            : 'Para una reunión o un inventario: retiene lo no urgente una hora.'}>
          {silenciado
            ? <Shared.Button size="sm" onClick={() => guardar({ silenciar_minutos: 0 }, 'Avisos reactivados.')}>Reactivar ahora</Shared.Button>
            : <Shared.Button size="sm" onClick={() => guardar({ silenciar_minutos: 60 }, 'Avisos silenciados por 1 hora.')}>Silenciar 1 hora</Shared.Button>}
        </FilaAjuste>
        <div className="wa2-aj-pie">
          <details className="wa2-que">
            <summary>¿Qué sale igual?</summary>
            <p>Los urgentes (pánico, fraude, SUNAT rechazado, WhatsApp desconectado) y las conversaciones con clientes salen siempre, aunque esté puesto «No molestar» o «Silenciar».</p>
          </details>
        </div>
      </section>

      <div className="wa2-bar">
        <input className="wa2-in grow" type="search" placeholder="Buscar aviso: caja, SUNAT, lotes…" aria-label="Buscar aviso"
          value={q} onChange={e => setQ(e.target.value)} />
        {cargado && <span className="wa2-meta">{encendidos} de {avisos.length} encendidos</span>}
      </div>

      {!cargado ? <div className="wa2-card wa2-vacio">Cargando los avisos…</div> : (
        <>
          <GrupoAvisos titulo="Para ti (el dueño)"
            sub={<>Llegan a tu teléfono. La copia a tu equipo se elige en <button type="button" className="wa2-enlace" onClick={() => irA('equipo')}>Ajustes › Equipo</button>.</>}
            lista={delDueno} vacio={vacio} conectado={conectado} probando={probando}
            onToggle={cambiarAviso} onProbar={onProbar} />
          <GrupoAvisos titulo="Para tus clientes"
            sub="Salen al teléfono del cliente, no al tuyo. Vienen apagados de fábrica."
            advertencia={nota || 'Exigen que el cliente haya aceptado recibirlos y respetan la baja: quien responde BAJA deja de recibir.'}
            lista={delCliente} vacio={vacio} conectado={conectado} probando={probando}
            onToggle={cambiarAviso} onProbar={onProbar} />
        </>
      )}
    </>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Bitácora con filtros y reintento
// ═════════════════════════════════════════════════════════════════════════════

const EST_BIT = {
  enviado:    { palabra: 'Entregado',  clase: 'ok' },
  error:      { palabra: 'Fallido',    clase: 'bad' },
  pendiente:  { palabra: 'En cola',    clase: 'info' },
  enviando:   { palabra: 'Saliendo',   clase: 'info' },
  descartado: { palabra: 'Descartado', clase: '' },
  recibido:   { palabra: 'Recibido',   clase: 'ok' },
};

function exportarCsv(items) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const filas = [['Sentido', 'Aviso', 'Número', 'Estado', 'Intentos', 'Fecha', 'Texto', 'Error'],
    ...items.map(r => [r.sentido, r.aviso, r.numero, EST_BIT[r.estado]?.palabra || r.estado, r.intentos ?? '', r.at, r.texto, r.error || MOTIVOS[r.motivo] || ''])];
  const csv = '﻿' + filas.map(f => f.map(esc).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = `Bitacora_WhatsApp_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

function BitacoraTab({ toast, dialog, irA }) {
  const [d, setD] = useState(null);
  const [f, setF] = useState({ sentido: 'todos', estado: '', q: '', fecha: '' });
  const [sel, setSel] = useState(null);
  const [cargando, setCargando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v !== 'todos'));
      setD(await apiFetch(`/avisos/v2/bitacora?${p}`));
    } catch (e) { toast(e.message, 'warning'); } finally { setCargando(false); }
  }, [f, toast]);
  useEffect(() => { const t = setTimeout(cargar, f.q ? 350 : 0); return () => clearTimeout(t); }, [cargar, f.q]);

  const reintentar = async (ids) => {
    if (!ids) {
      const ok = await dialog.confirm({ title: 'Reintentar los fallidos', text: `Vuelven a la cola los ${d?.kpis?.fallidos || 0} mensajes fallidos de los últimos 7 días. Salen con pausa entre uno y otro.`, confirmText: 'Reintentar' });
      if (!ok) return;
    }
    try { const r = await post('/avisos/v2/bitacora/reintentar', ids ? { ids } : {}); toast(r.message, 'success'); setSel(null); cargar(); }
    catch (e) { toast(e.message, 'warning'); }
  };

  const k = d?.kpis || {};
  const items = d?.items || [];
  const set = (c, v) => setF(p => ({ ...p, [c]: v }));

  const eliminar = async (r) => {
    const pendiente = r.sentido === 'saliente' && ['pendiente', 'enviando'].includes(r.estado);
    const ok = await dialog.confirm({
      title: pendiente ? '¿Cancelar este envío?' : '¿Eliminar este mensaje de la bitácora?',
      text: pendiente
        ? 'Todavía no salió: se elimina de la cola y no se enviará.'
        : `${r.sentido === 'entrante' ? 'Mensaje recibido de' : 'Mensaje enviado a'} ${fmtNumero(r.numero)}. No se puede deshacer.`,
      confirmText: pendiente ? 'Cancelar envío' : 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    const id = r.sentido === 'saliente' ? r.queue_id : String(r.id).replace('in-', '');
    try { const res = await del(`/avisos/v2/bitacora/${r.sentido}/${id}`); toast(res.message || 'Eliminado.', 'success'); setSel(null); cargar(); }
    catch (e) { toast(e.message, 'warning'); }
  };

  return (
    <>
      <div className="wa2-stats" aria-label="Resumen de la bitácora">
        <span className="wa2-stat">Enviados hoy <b>{k.enviados_hoy ?? '—'}</b></span>
        <span className="wa2-stat">Entrantes hoy <b>{k.entrantes_hoy ?? '—'}</b></span>
        <span className={k.fallidos ? 'wa2-stat bad' : 'wa2-stat'}>Fallidos (7 días) <b>{k.fallidos ?? '—'}</b></span>
        <span className="wa2-stat">En cola <b>{k.en_cola ?? '—'}</b></span>
      </div>

      <div className="wa2-bar">
        <input className="wa2-in grow" type="search" placeholder="Buscar número, aviso o texto" aria-label="Buscar en la bitácora"
          value={f.q} onChange={e => set('q', e.target.value)} />
        <select className="wa2-in" value={f.sentido} onChange={e => set('sentido', e.target.value)} aria-label="Sentido">
          <option value="todos">Entrantes y salientes</option><option value="salientes">Salientes</option><option value="entrantes">Entrantes</option>
        </select>
        <select className="wa2-in" value={f.estado} onChange={e => set('estado', e.target.value)} aria-label="Estado">
          <option value="">Cualquier estado</option><option value="enviado">Entregado</option><option value="error">Fallido</option>
          <option value="pendiente">En cola</option><option value="descartado">Descartado</option><option value="recibido">Recibido</option>
        </select>
        <input className="wa2-in" type="date" value={f.fecha} onChange={e => set('fecha', e.target.value)} aria-label="Fecha" />
        <button type="button" className="wa2-ico" onClick={cargar} disabled={cargando} aria-label="Actualizar la bitácora" title="Actualizar">{IcoRecargar}</button>
        <button type="button" className="wa2-ico" onClick={() => exportarCsv(items)} disabled={!items.length}
          aria-label="Exportar a CSV lo que se ve" title="Exportar a CSV">{IcoDescargar}</button>
        <Shared.Button size="sm" variant="primary" onClick={() => reintentar(null)} disabled={!k.fallidos}>Reintentar fallidos ({k.fallidos || 0})</Shared.Button>
      </div>

      <section className="wa2-card" aria-label="Mensajes">
        {!d ? <div className="wa2-vacio">Cargando la bitácora…</div>
          : items.length === 0 ? <div className="wa2-vacio">Nada con esos filtros.</div> : (
            <div className="wa2-tbl-scroll">
              <table className="wa2-tbl">
                <thead><tr><th><span className="wa2-sr">Sentido</span></th><th>AVISO</th><th className="wa2-opc">NÚMERO</th><th>ESTADO</th><th className="wa2-opc">INT.</th><th>HORA</th><th><span className="wa2-sr">Acciones</span></th></tr></thead>
                <tbody>
                  {items.map(r => {
                    const est = EST_BIT[r.estado] || { palabra: r.estado, clase: '' };
                    return (
                      <tr key={r.id} className={sel?.id === r.id ? 'clic sel' : 'clic'} tabIndex={0} onClick={() => setSel(r)}
                        onKeyDown={e => { if (e.key === 'Enter') setSel(r); }}>
                        <td><span className={r.sentido === 'entrante' ? 'wa2-dir in' : 'wa2-dir'} title={r.sentido}>{r.sentido === 'entrante' ? '↓' : '↑'}</span></td>
                        <td><b>{r.sentido === 'entrante' ? (r.nombre || 'Mensaje entrante') : r.aviso}</b>
                          <span className="wa2-meta corta">{r.motivo ? (MOTIVOS[r.motivo] || r.motivo) : (r.error || r.texto)}</span></td>
                        <td className="num wa2-opc">{fmtNumero(r.numero)}</td>
                        <td><Chip clase={est.clase}>{est.palabra}</Chip></td>
                        <td className="num wa2-opc">{r.intentos ?? '—'}</td>
                        <td className="num">{fmtCuando(r.at)}</td>
                        <td className="acc">
                          <button type="button" className="wa2-ico plano peligro" title="Eliminar" aria-label="Eliminar mensaje"
                            onClick={(e) => { e.stopPropagation(); eliminar(r); }}>{IcoBorrar}</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>

      <Shared.Modal open={!!sel} title={sel ? (sel.sentido === 'entrante' ? 'Mensaje entrante' : sel.aviso) : ''} onClose={() => setSel(null)}
        footer={sel && <>
          {sel.error && /sesi|desconect|close|open/i.test(sel.error) && <Shared.Button onClick={() => { setSel(null); irA('vinculacion'); }}>Ir a vincular</Shared.Button>}
          <Shared.Button variant="danger" onClick={() => eliminar(sel)}>{['pendiente', 'enviando'].includes(sel.estado) && sel.sentido === 'saliente' ? 'Cancelar envío' : 'Eliminar'}</Shared.Button>
          <span style={{ flex: 1 }} />
          {sel.estado === 'error' && sel.queue_id && <Shared.Button variant="primary" onClick={() => reintentar([sel.queue_id])}>Reintentar</Shared.Button>}
          <Shared.Button onClick={() => setSel(null)}>Cerrar</Shared.Button>
        </>}>
        {sel && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div className="wa2-bar">
              <Chip clase={(EST_BIT[sel.estado] || {}).clase}>{(EST_BIT[sel.estado] || {}).palabra || sel.estado}</Chip>
              <span className="wa2-meta">{sel.sentido === 'entrante' ? 'De' : 'A'} {fmtNumero(sel.numero)} · {fmtCuando(sel.at)}</span>
              {sel.intentos != null && <span className="wa2-meta">· {sel.intentos} de 3 intentos</span>}
              {d?.motor && <span className="wa2-meta">· servidor {d.motor === 'go' ? 'Evolution Go' : 'Evolution API'}</span>}
            </div>
            {(sel.error || sel.motivo) && (
              <div className="wa2-note"><b>Qué pasó:</b> {sel.error || MOTIVOS[sel.motivo] || sel.motivo}</div>
            )}
            <div className="wa2-msg">{sel.texto || '(sin texto)'}</div>
          </div>
        )}
      </Shared.Modal>
    </>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// La vista v2
// ═════════════════════════════════════════════════════════════════════════════

const TONO_CANAL = { ok: 'success', warn: 'warning', bad: 'danger', off: 'neutral' };

export function AvisosWhatsAppV2View({ toast = () => {}, currentUser, navigate, routeParams, onVolverAClasica }) {
  const { dialog, dialogEl } = useDialog();
  const avCan = usePermission(currentUser).can;
  const [tabRuta, setTabRuta] = useRouteTab({ routeParams, navigate, view: 'avisos_whatsapp', defaultTab: 'conversaciones' });
  // Un id viejo (`reglas`, `vinculacion`, `equipo`) abre Ajustes en su apartado.
  const seccionVieja = seccionDe(tabRuta);
  const tab = seccionVieja ? 'ajustes' : (TAB_IDS.includes(tabRuta) ? tabRuta : 'conversaciones');
  const [seccion, setSeccion] = useState(() => seccionVieja || 'reglas');
  useEffect(() => { if (seccionVieja) setSeccion(seccionVieja); }, [seccionVieja]);
  const [sub, setSub] = useState('');
  const [estado, setEstado] = useState(null);
  const [canal, setCanal] = useState(null);
  const [avisos, setAvisos] = useState([]);
  const [nota, setNota] = useState('');
  const [probando, setProbando] = useState('');
  const [prueba, setPrueba] = useState(null);
  const [error, setError] = useState('');
  // Interruptor general y datos del canal: los MISMOS de la v1 (PUT /avisos/canal).
  const [guardando, setGuardando] = useState(false);
  const [instancia, setInstancia] = useState('');
  const [destino, setDestino] = useState('');
  const [editando, setEditando] = useState(false);
  const tabsRef = useRef(null);

  const cargarEstado = useCallback(async () => {
    try { setEstado(await apiFetch('/avisos/v2/estado')); setError(''); }
    catch (e) {
      // 409 = la app se pausó mientras la pantalla estaba abierta: se vuelve
      // a la clásica en vez de quedarse mostrando reglas que ya no se aplican.
      if (/no está activa/i.test(e.message || '')) { onVolverAClasica?.(); return; }
      setError(e.message || 'No se pudo cargar.');
    }
  }, [onVolverAClasica]);

  const cargarCanal = useCallback(async () => {
    try {
      const r = await apiFetch('/avisos');
      const c = r?.canal || {};
      setCanal(c); setInstancia(c.instancia || ''); setDestino(c.destino || '');
      setAvisos(Array.isArray(r?.avisos) ? r.avisos : []); setNota(r?.nota_cliente || '');
    } catch (e) { toast(e.message || 'No se pudo leer el canal.', 'warning'); }
  }, [toast]);

  const guardarCanal = async (payload, exito) => {
    if (!avCan('wa:config')) { toast('La configuración del canal es del titular (acción wa:config, no delegable).', 'warning'); return false; }
    setGuardando(true);
    try {
      const res = await put('/avisos/canal', payload);
      const c = res?.canal || {};
      setCanal(c); setInstancia(c.instancia || ''); setDestino(c.destino || '');
      if (exito) toast(exito, 'success');
      return true;
    } catch (e) {
      toast(e.message || 'No se pudo guardar el canal.', 'warning');
      try { await cargarCanal(); } catch { /* el toast ya explicó el fallo */ }
      return false;
    } finally { setGuardando(false); }
  };

  // Apagar silencia TODO (pánico incluido): merece confirmación. Encender no.
  const cambiarCanal = async (on) => {
    if (!on) {
      const ok = await dialog.confirm({
        title: 'Apagar todos los avisos por WhatsApp',
        text: 'Dejarás de recibir absolutamente todo por WhatsApp, incluidas las alertas del botón de pánico '
          + 'y los avisos de caja. El bot y el menú tampoco contestan. Los interruptores de cada aviso se conservan.',
        confirmText: 'Sí, apagar el canal',
        danger: true,
      });
      if (!ok) return;
    }
    await guardarCanal({ habilitado: on }, on ? 'Canal encendido.' : 'Canal apagado.');
  };

  const datosSucios = instancia.trim() !== (canal?.instancia || '') || destino.trim() !== (canal?.destino || '');
  const abrirEditar = () => { setInstancia(canal?.instancia || ''); setDestino(canal?.destino || ''); setEditando(true); };
  const cerrarEditar = () => { setEditando(false); setInstancia(canal?.instancia || ''); setDestino(canal?.destino || ''); };
  const guardarDatos = async () => {
    if (await guardarCanal({ instancia: instancia.trim(), destino: destino.trim() }, 'Datos del canal guardados.')) setEditando(false);
  };

  useEffect(() => { cargarEstado(); cargarCanal(); }, [cargarEstado, cargarCanal]);

  const est = useMemo(() => leerCanal(canal), [canal]);
  const conectado = est.nivel === 'ok';
  const setReglas = (r) => setEstado(p => ({ ...p, reglas: r }));
  const irA = (t, s = '') => {
    setSub(s);
    if (seccionDe(t)) { setSeccion(seccionDe(t)); setTabRuta('ajustes'); return; }
    setTabRuta(t);
  };

  // En el teléfono la fila de pestañas se desliza: la activa se trae a la vista
  // moviendo solo la fila, nunca la página.
  useEffect(() => {
    const nav = tabsRef.current;
    const b = nav?.querySelector('button.on');
    if (!nav || !b || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2;
  }, [tab]);

  const probar = async (aviso) => {
    setProbando(aviso.clave);
    try { setPrueba({ aviso, ...(await post('/avisos/probar', { clave: aviso.clave })) }); }
    catch (e) { toast(e.message || 'No se pudo enviar el ejemplo.', 'warning'); }
    finally { setProbando(''); }
  };

  const r = estado?.resumen || {};
  const cuenta = { facturas: r.facturas_pendientes, conversaciones: r.conversaciones_humano };
  const faltaVincular = !!canal && est.nivel === 'warn';

  return (
    <div className="wav wa2">
      <style>{AVISOS_CSS}</style>
      <style>{CSS2}</style>
      {dialogEl}

      {/* ══ Estado del canal: una franja ══ */}
      <section className={`wa2-hd ${canal ? est.nivel : ''}`} aria-label="Estado del canal de WhatsApp">
        <div className="wa2-hd-l1">
          {canal ? <Shared.Badge type={TONO_CANAL[est.nivel] || 'neutral'}>{est.etiqueta}</Shared.Badge>
            : <Shared.Badge type="neutral">CONSULTANDO…</Shared.Badge>}
          <div className="wa2-hd-meta">
            <span>Dueño <b className={canal?.destino ? '' : 'dim'}>{canal?.destino ? fmtNumero(canal.destino) : 'sin teléfono'}</b></span>
            <span>Instancia <b className={canal?.instancia ? '' : 'dim'}>{canal?.instancia || 'sin definir'}</b></span>
            {estado?.resumen && <span>Hoy <b>{r.recibidos_hoy ?? 0}</b> recibidos · <b>{r.enviados_hoy ?? 0}</b> enviados</span>}
          </div>
          <div className="wa2-hd-act">
            {canal?.configurado && (
              <Interruptor checked={!!canal?.habilitado} disabled={guardando} onChange={cambiarCanal}
                etiqueta={`Canal de WhatsApp: ${canal?.habilitado ? 'encendido' : 'apagado'}`} />
            )}
            <Shared.Button size="sm" onClick={abrirEditar} title="Instancia y teléfono del dueño">Editar</Shared.Button>
            <MenuMas etiqueta="Más opciones del canal" acciones={[
              { nota: 'Versión 2 (app del Hub). Si la pausas, vuelves a la clásica sin perder nada de lo que configures aquí.' },
              typeof navigate === 'function' && { etiqueta: 'Administrar en el Hub', onClick: () => navigate('microhub') },
            ]} />
          </div>
        </div>
        {canal && est.nivel !== 'ok' && (
          <div className="wa2-hd-l2">
            <span>{est.titulo}.</span>
            {faltaVincular && <Shared.Button size="sm" variant="primary" onClick={() => irA('vinculacion')}>Vincular teléfono</Shared.Button>}
            <details className="wa2-que"><summary>Más</summary><p>{est.texto}</p></details>
          </div>
        )}
      </section>

      {error && <div className="wa2-note bad" role="alert">{error} <Shared.Button size="sm" onClick={cargarEstado}>Reintentar</Shared.Button></div>}

      <nav className="wa2-tabs" role="tablist" aria-label="Secciones de avisos por WhatsApp" ref={tabsRef}>
        {TABS.map(t => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => irA(t.id)}>
            {t.label}
            {cuenta[t.id] ? <span className="n" title="Pendientes">{cuenta[t.id]}</span> : null}
            {t.id === 'ajustes' && faltaVincular ? <span className="dot" title="Falta vincular el teléfono" /> : null}
          </button>
        ))}
      </nav>

      {!estado ? (!error && <div className="wa2-card wa2-vacio">Cargando…</div>)
        : tab === 'conversaciones' ? <ConversacionesTab toast={toast} dialog={dialog} sub={sub} onResumen={cargarEstado} />
          : tab === 'facturas' ? <FacturasTab reglas={estado.reglas} onReglas={setReglas} toast={toast} dialog={dialog} onResumen={cargarEstado} />
            : tab === 'avisos' ? (
              <CatalogoTab avisos={avisos} setAvisos={setAvisos} nota={nota} conectado={conectado} cargado={!!canal} reglas={estado.reglas}
                onReglas={setReglas} toast={toast} dialog={dialog} onProbar={probar} probando={probando} irA={irA} />
            ) : tab === 'menu' ? <MenuTab reglas={estado.reglas} onReglas={setReglas} toast={toast} dialog={dialog} />
              : tab === 'flujos' ? <FlujosTab toast={toast} />
                : tab === 'bitacora' ? <BitacoraTab toast={toast} dialog={dialog} irA={irA} />
                : (
                  <AjustesTab seccion={seccion} onSeccion={setSeccion} estado={estado} onReglas={setReglas} toast={toast}
                    dialog={dialog} irA={irA} avisos={avisos} onCanalCambio={() => { cargarCanal(); cargarEstado(); }} />
                )}

      <Shared.Modal open={editando} title="Datos del canal" onClose={cerrarEditar}
        footer={<>
          <Shared.Button onClick={cerrarEditar} disabled={guardando}>Cancelar</Shared.Button>
          <Shared.Button variant="primary" onClick={guardarDatos} disabled={guardando || !datosSucios}>{guardando ? 'Guardando…' : 'Guardar datos'}</Shared.Button>
        </>}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Shared.Field label="Teléfono del dueño" hint="Con código de país y sin espacios. Aquí llegan tus avisos y las pruebas.">
            <input type="tel" inputMode="tel" value={destino} placeholder="51999888777" onChange={e => setDestino(e.target.value)} />
          </Shared.Field>
          <Shared.Field label="Instancia de WhatsApp" hint="El nombre con el que este negocio está dado de alta en el servidor de mensajería.">
            <input type="text" value={instancia} placeholder="nombre-de-la-instancia" onChange={e => setInstancia(e.target.value)} />
          </Shared.Field>
        </div>
      </Shared.Modal>

      <Shared.Modal open={!!prueba} title={prueba ? `Prueba: ${prueba.aviso?.titulo || ''}` : ''} onClose={() => setPrueba(null)}
        footer={<Shared.Button variant="primary" onClick={() => setPrueba(null)}>Entendido</Shared.Button>}>
        {prueba && (prueba.texto
          ? <div style={{ display: 'grid', gap: 8 }}><p className="wa2-linea">Se envió a {prueba.destino}. Esto es lo que llegó:</p><div className="wa2-msg">{prueba.texto}</div></div>
          : <p className="wa2-linea">{prueba.message || 'Ahora mismo no hay datos reales para este aviso: no se manda un ejemplo inventado.'}</p>)}
      </Shared.Modal>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// La puerta: v2 si la app está activa en el Hub, v1 si no
// ═════════════════════════════════════════════════════════════════════════════

const AVISO_V2_KEY = 'pjg_avisos_v2_aviso_cerrado';

export function AvisosWhatsAppPuerta(props) {
  const slugs = useActiveMicroApps(!!props.currentUser);
  const activa = Array.isArray(slugs) && slugs.includes(SLUG_V2);
  // Si el backend dice que la v2 ya no está activa (pausada hace segundos, el
  // caché de slugs aún no lo sabe), se fuerza la v1 hasta el próximo refresco.
  const [forzarV1, setForzarV1] = useState(false);
  useEffect(() => { if (!activa) setForzarV1(false); }, [activa]);

  const [cerrado, setCerrado] = useState(() => { try { return localStorage.getItem(AVISO_V2_KEY) === '1'; } catch { return false; } });
  const cerrar = () => { setCerrado(true); try { localStorage.setItem(AVISO_V2_KEY, '1'); } catch { /* sin almacenamiento: solo esta vez */ } };

  if (activa && !forzarV1) {
    return <AvisosWhatsAppV2View {...props} onVolverAClasica={() => {
      setForzarV1(true);
      try { window.dispatchEvent(new Event('microhub:changed')); } catch { /* nada */ }
    }} />;
  }

  return (
    <>
      {!cerrado && typeof props.navigate === 'function' && (
        <div className="wa2-ver" style={{ marginBottom: 14 }}>
          <style>{CSS2}</style>
          <b>NUEVO</b>
          <span>Avisos por WhatsApp v2: filtra quién le escribe al bot, arma el menú por opciones, revisa las facturas por foto y responde desde la bandeja. Se instala desde el Hub y se puede volver a esta versión cuando quieras.</span>
          <Shared.Button size="sm" onClick={() => props.navigate('microhub')}>Ver en el Hub</Shared.Button>
          <Shared.Button size="sm" onClick={cerrar} aria-label="Cerrar aviso">✕</Shared.Button>
        </div>
      )}
      <AvisosWhatsAppView {...props} />
    </>
  );
}

export default AvisosWhatsAppPuerta;
