import { getActiveVertical } from '../verticals/index.js';
import React from 'react';

/* Íconos del menú: trazo de 1,75 px sobre una rejilla de 24, todos con
   `currentColor`. Sustituyen a los emojis, que cambian de dibujo en cada
   sistema operativo, no heredan el color del texto y en el riel oscuro del
   menú salían como pegatinas de colores.

   Un ítem sin ícono propio toma el de su grupo, y un grupo sin ícono toma el
   punto neutro: nunca se queda un hueco donde iba el emoji. */

const P = {
  home: ['M3 10.5 12 3l9 7.5', 'M5 9.5V21h14V9.5', 'M10 21v-6h4v6'],
  gauge: ['M3.3 19a10 10 0 1 1 17.4 0', 'm12 14 4-4', 'M12 14h.01'],
  sun: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M12 2v2', 'M12 20v2', 'm4.9 4.9 1.4 1.4', 'm17.7 17.7 1.4 1.4', 'M2 12h2', 'M20 12h2', 'm4.9 19.1 1.4-1.4', 'm17.7 6.3 1.4-1.4'],
  pill: ['m10.5 20.5 10-10a5 5 0 0 0-7.07-7.07l-10 10a5 5 0 0 0 7.07 7.07Z', 'm8.5 8.5 7 7'],
  stethoscope: ['M6 3H5a1 1 0 0 0-1 1v4a5 5 0 0 0 10 0V4a1 1 0 0 0-1-1h-1', 'M9 13v1.5a5.5 5.5 0 0 0 11 0V12', 'M20 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z'],
  flask: ['M9 3h6', 'M10 3v6l-5.6 9.4A2 2 0 0 0 6.1 21.5h11.8a2 2 0 0 0 1.7-3.1L14 9V3', 'M7.2 15h9.6'],
  heartPulse: ['M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z', 'M3.5 12H8l1.5-3 3 6 1.5-3h6'],
  users: ['M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1', 'M16 3.1a4 4 0 0 1 0 7.8', 'M22 21v-1a6 6 0 0 0-4-5.6'],
  truck: ['M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2', 'M15 18H9', 'M19 18h2a1 1 0 0 0 1-1v-3.7a1 1 0 0 0-.2-.6l-3.5-4.3a1 1 0 0 0-.8-.4H14', 'M17 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z', 'M7 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z'],
  swap: ['M7 4 3 8l4 4', 'M3 8h14', 'm17 12 4 4-4 4', 'M21 16H7'],
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z', 'm20 20-3.5-3.5'],
  box: ['M21 8 12 3 3 8v8l9 5 9-5Z', 'm3 8 9 5 9-5', 'M12 13v8'],
  store: ['M3 9 4.5 4h15L21 9', 'M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0', 'M5 12v9h14v-9', 'M10 21v-5h4v5'],
  gift: ['M3 8h18v4H3Z', 'M5 12v9h14v-9', 'M12 8v13', 'M12 8S10.5 3 8 3a2.5 2.5 0 0 0 0 5', 'M12 8s1.5-5 4-5a2.5 2.5 0 0 1 0 5'],
  tag: ['M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4Z', 'M7.5 6a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z'],
  bike: ['M5.5 14a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z', 'M18.5 14a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z', 'M15 4.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z', 'M12 17.5V14l-3-3 4-3 2 3h2'],
  cart: ['M3 3h2l2.4 11.2a2 2 0 0 0 2 1.6h8.2a2 2 0 0 0 2-1.5L21 7H6', 'M9.5 19a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z', 'M17.5 19a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z'],
  wallet: ['M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1', 'M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4'],
  phone: ['M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z', 'M11 18h2'],
  qr: ['M3 3h7v7H3Z', 'M14 3h7v7h-7Z', 'M3 14h7v7H3Z', 'M14 14h3v3h-3Z', 'M21 14v.01', 'M14 21h.01', 'M17 21h4v-4'],
  target: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z', 'M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z'],
  barChart: ['M3 3v18h18', 'M7.5 16v-4', 'M12 16V8', 'M16.5 16v-6'],
  list: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3.5 6h.01', 'M3.5 12h.01', 'M3.5 18h.01'],
  creditCard: ['M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z', 'M2 10h20', 'M6 15h4'],
  bookOpen: ['M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2Z', 'M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7Z'],
  alert: ['M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z', 'M12 9v4', 'M12 17h.01'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  shield: ['M12 22s8-3.5 8-10V5l-8-3-8 3v7c0 6.5 8 10 8 10Z', 'm9 12 2 2 4-4'],
  puzzle: ['M8 3h3v1.5a2 2 0 1 0 4 0V3h4a2 2 0 0 1 2 2v4h-1.5a2 2 0 1 0 0 4H21v6a2 2 0 0 1-2 2h-5v-1.5a2 2 0 1 0-4 0V21H5a2 2 0 0 1-2-2v-6h1.5a2 2 0 1 0 0-4H3V5a2 2 0 0 1 2-2Z'],
  grid: ['M3 3h7v7H3Z', 'M14 3h7v7h-7Z', 'M3 14h7v7H3Z', 'M14 14h7v7h-7Z'],
  receipt: ['M5 2h14v20l-3-2-2 2-2-2-2 2-2-2-3 2Z', 'M9 7h6', 'M9 11h6', 'M9 15h4'],
  fileText: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z', 'M14 2v6h6', 'M8 13h8', 'M8 17h5'],
  fileMinus: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z', 'M14 2v6h6', 'M9 15h6'],
  filePlus: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z', 'M14 2v6h6', 'M12 12v6', 'M9 15h6'],
  route: ['M6 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z', 'M18 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z', 'M8 19h8.5a3.5 3.5 0 0 0 0-7h-9a3.5 3.5 0 0 1 0-7H16'],
  hourglass: ['M6 2h12', 'M6 22h12', 'M7 2v4a5 5 0 0 0 10 0V2', 'M7 22v-4a5 5 0 0 1 10 0v4'],
  clipboard: ['M9 2.5h6v3H9Z', 'M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3', 'M9 12h6', 'M9 16h4'],
  hospital: ['M3 21h18', 'M5 21V7l7-4 7 4v14', 'M12 8v6', 'M9 11h6'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  trendingUp: ['m22 7-8.5 8.5-5-5L2 17', 'M16 7h6v6'],
  userCog: ['M10 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M3 21v-1a6 6 0 0 1 9.5-4.9', 'M18 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z', 'M18 13v1', 'M18 21.9v.1', 'M14.6 18h1', 'M20.4 18h1'],
  idCard: ['M3 5h18v14H3Z', 'M9 9a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z', 'M6 16.5a3 3 0 0 1 6 0', 'M15 10h3', 'M15 14h3'],
  banknote: ['M2 6h20v12H2Z', 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z', 'M6 12h.01', 'M18 12h.01'],
  lock: ['M5 11h14v10H5Z', 'M8 11V7a4 4 0 0 1 8 0v4'],
  sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
  database: ['M12 8c5 0 9-1.3 9-3s-4-3-9-3-9 1.3-9 3 4 3 9 3Z', 'M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5', 'M3 12c0 1.7 4 3 9 3s9-1.3 9-3'],
  checkSquare: ['m9 11 3 3 8-8', 'M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'],
  graduation: ['M22 10 12 5 2 10l10 5 10-5Z', 'M6 12v5c3 2 9 2 12 0v-5'],
  mail: ['M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z', 'm3 7 9 6 9-6'],
  message: ['M21 12a8.5 8.5 0 0 1-12.4 7.6L3 21l1.4-5.6A8.5 8.5 0 1 1 21 12Z'],
  archive: ['M3 4h18v4H3Z', 'M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8', 'M10 12h4'],
  restore: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5'],
  ban: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'm5.6 5.6 12.8 12.8'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'],
  calendar: ['M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z', 'M3 10h18', 'M8 2v4', 'M16 2v4'],
  check: ['M20 6 9 17l-5-5'],
  pencil: ['M16.9 3.6a2.1 2.1 0 0 1 3 3L8 18.5 4 20l1.5-4Z', 'm14.5 6 3.5 3.5'],
  chevron: ['m9 6 6 6-6 6'],
  chevronDown: ['m6 9 6 6 6-6'],
  arrowUp: ['M12 19V5', 'm5 12 7-7 7 7'],
  help: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3', 'M12 17h.01'],
  bulb: ['M9 18h6', 'M10 22h4', 'M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V17h6v-.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2Z'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  download: ['M12 3v12', 'm7 10 5 5 5-5', 'M4 21h16'],
  printer: ['M6 9V3h12v6', 'M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2', 'M6 14h12v7H6Z'],
  refresh: ['M21 12a9 9 0 0 1-15.5 6.2L3 16', 'M3 12a9 9 0 0 1 15.5-6.2L21 8', 'M21 3v5h-5', 'M3 21v-5h5'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
  dot: ['M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z'],
};

const POR_ID = {
  dashboard: 'gauge', morning_report: 'sun',
  catalog: 'pill', servicios: 'stethoscope', principios_activos: 'flask', patologias: 'heartPulse',
  customers: 'users', purchase_providers: 'truck', proveedores_micro: 'truck', equivalencias: 'swap',
  pharma_search: 'search',
  inventory: 'box', sucursales: 'store', sales_loyalty: 'gift', expiring_promos: 'tag', delivery: 'bike',
  pos: 'cart', cash: 'wallet', agent_services_farmacia: 'qr', agent_services_celular: 'phone', recargas: 'phone',
  sales_goals: 'target', sales: 'barChart', sales_items: 'list', sales_by_brand: 'tag', sales_forecast: 'barChart', creditos_hub: 'creditCard', fiado: 'creditCard',
  cotizaciones: 'fileText', ventas_pendientes: 'hourglass', sales_delivery: 'bike', sales_orders: 'clipboard',
  wa_pedidos: 'message', wa_ventas: 'message', avisos_whatsapp: 'message', agenda_servicios: 'calendar', vitrina_web: 'store',
  encarte_digital: 'tag', ofertas: 'tag', combos: 'gift', campanas: 'tag', pedidos_cliente: 'clipboard',
  reclamaciones: 'bookOpen', digemid: 'alert', digemid_retiros: 'undo', compliance: 'shield', accesos_roles: 'lock',
  purchases: 'truck', purchase_orders: 'clipboard', purchase_receipts: 'checkSquare', purchase_reorder: 'refresh',
  orden_compra: 'clipboard', payables: 'banknote', expenses: 'receipt', finanzas: 'banknote',
  billing: 'fileText', sales_invoicing: 'fileText', sales_credit_notes: 'fileMinus', sales_debit_notes: 'filePlus',
  guias_remision: 'route',
  reports: 'barChart', purchases_report: 'truck', expiring_products: 'hourglass', receipts_report: 'clipboard',
  renipress_locales: 'hospital',
  diagnostics: 'activity',
  personal: 'idCard', personal_adelantos: 'banknote', personal_pagos: 'wallet', users_roles: 'lock',
  role_simulator: 'users', temas: 'sliders', pos_designer: 'sliders', microhub: 'grid', extensions: 'puzzle',
  production: 'flask', test_results: 'checkSquare', settings: 'sliders', alertas: 'alert', panico: 'alert',
  tutorials: 'graduation', manuales: 'bookOpen',
  hc_dia: 'sun', hc_recetas: 'clipboard', hc_reporte: 'fileText', hc_perfil: 'idCard', historia_clinica: 'stethoscope',
};

const POR_GRUPO = {
  'Principal': 'home', 'Mantenimiento': 'database', 'Movimientos': 'swap', 'Ventas': 'cart',
  'Compras': 'truck', 'Facturación Electrónica': 'receipt', 'Cumplimiento': 'shield',
  'Reportes': 'barChart', 'Analítica': 'trendingUp', 'Administrador': 'userCog', 'Tutoriales': 'graduation',
  'Consultorio': 'stethoscope', 'Operación': 'box', 'Ventas avanzadas': 'cart', 'Compras avanzadas': 'truck',
  'Catálogo': 'tag', 'Gestión': 'users', 'Sistema': 'sliders', 'Análisis': 'barChart', 'Ayuda': 'bookOpen',
  'Soporte': 'checkSquare', 'Aplicaciones': 'grid', 'Más': 'more',
  'Tienda': 'store', 'Abastecimiento': 'truck', 'Clientes': 'users', 'SUNAT': 'receipt',
};

/** Nombre del ícono de un ítem del menú, con el grupo como respaldo. */
export function iconoDeNav(id, grupo) {
  if (id && P[id]) return id;
  if (id && POR_ID[id]) return POR_ID[id];
  // Rubros con URIs propias (pf_pos, mk_cash, fg_…): el ícono es el de su
  // vista lógica (pos, cash…). Sin esto, todo el menú del rubro salía en punto.
  try {
    const vista = getActiveVertical()?.viewFor?.(id);
    if (vista && vista !== id && POR_ID[vista]) return POR_ID[vista];
    if (vista === 'dashboard') return 'home';
  } catch { /* sin rubro: sigue al grupo */ }
  if (grupo && POR_GRUPO[grupo]) return POR_GRUPO[grupo];
  return 'dot';
}

/**
 * <NavIcon name="cart" /> o <NavIcon id="pos" group="Ventas" />.
 * Decorativo siempre: la etiqueta de texto va al lado y es la que se lee.
 */
export default function NavIcon({ name, id, group, size = 18, className = '' }) {
  const key = name && P[name] ? name : iconoDeNav(id, group);
  const paths = P[key] || P.dot;
  return (
    <svg
      className={`nav-svg ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
