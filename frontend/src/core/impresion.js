// Impresión de comprobantes: ticket térmico (HTML y ESC/POS), A4, QR SUNAT,
// abonos, cotizaciones y cierre de caja. Salió de core/shared.jsx para no ir en
// la entrada de la app: la importan estáticamente las vistas que imprimen
// (POS, caja, ventas, reportes…), así que llega SIEMPRE con su vista y se puede
// imprimir sin red en cuanto la vista se cargó una vez. Además shared.jsx la
// precalienta tras el primer pintado (precalentar() de core/lazyOverlay.jsx).
import { publicBase } from './runtimeEnv.js';
import { IGV, money, today } from '../lib/format.js';
import { WebSerialDriver, LocalServerDriver, buildEscPosTicket, buildEscPosAbono } from '../escpos.js';
import { isNotaVenta } from './docTypes.js';
// Logo: base64 (backend viejo) o dataURL guardado de `logoUrl` (plan 2.4),
// para que el ticket salga con logo también sin red.
import { logoParaTicket } from './logoEmpresa.js';
import { API_BASE, sysAlert, _showPharma, apiFetch, htmlEscape, getTicketCfg, ticketCSS, ticketPageSizeScript, esMediaA4, formatComprobante, tipoComprobante, codigoTipoDoc, customerDocumentType, labelPago } from './shared.jsx';

/* ══════════════════════════════════════════════════
   TICKET PRINCIPAL DE VENTA — cumple SUNAT Perú
   Campos obligatorios según Art. 8 R.S. 007-99/SUNAT:
   • Datos del emisor (RUC, razón social, dirección)
   • Tipo y número de comprobante
   • Fecha de emisión
   • Datos del adquiriente (DNI/RUC para factura)
   • Descripción de bienes/servicios (con lote, RS para farmacia)
   • Valor de venta, IGV y precio de venta
   • Monto total
══════════════════════════════════════════════════ */
/* ══════════════════════════════════════════════════════════════════
   QR DEL COMPROBANTE (punto 4 de observaciones, 17/08/2026)
   Encoder propio — la CSP del ticket impreso no permite CDNs y el
   proyecto no trae librería QR. Validado celda a celda contra la
   librería `qrcode` de Python (80/80 combinaciones v1-10 × máscaras).
   Contenido: formato SUNAT RUC|TIPO|SERIE|NUM|IGV|TOTAL|FECHA|TIPODOC|NRODOC[|HASH]
══════════════════════════════════════════════════════════════════ */
// Encoder QR compacto — byte mode, ECC M, versiones 1-10, sin dependencias.
// Validado celda a celda contra la librería `qrcode` de Python (ISO 18004).

/* GF(256), polinomio 0x11d */
const GF_EXP = new Uint8Array(512), GF_LOG = new Uint8Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { GF_EXP[i] = x; GF_LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]; })();
const gmul = (a, b) => (a && b) ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0;

function rsGenPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const c = GF_EXP[i], next = [];
    for (let j = 0; j <= poly.length; j++) next.push((poly[j] || 0) ^ gmul(c, poly[j - 1] || 0));
    poly = next;
  }
  return poly; // highest-first, poly[0] = 1
}

function rsRemainder(data, degree) {
  const gen = rsGenPoly(degree);
  const res = data.concat(new Array(degree).fill(0));
  for (let i = 0; i < data.length; i++) {
    const f = res[i];
    if (!f) continue;
    for (let j = 1; j < gen.length; j++) res[i + j] ^= gmul(gen[j], f);
  }
  return res.slice(data.length);
}

/* Bloques RS para ECC nivel M, versiones 1-10: [total, datos] por bloque. */
const QR_RS_M = {
  1: [[26, 16]], 2: [[44, 28]], 3: [[70, 44]], 4: [[50, 32], [50, 32]],
  5: [[67, 43], [67, 43]], 6: [[43, 27], [43, 27], [43, 27], [43, 27]],
  7: [[49, 31], [49, 31], [49, 31], [49, 31]],
  8: [[60, 38], [60, 38], [61, 39], [61, 39]],
  9: [[58, 36], [58, 36], [58, 36], [59, 37], [59, 37]],
  10: [[69, 43], [69, 43], [69, 43], [69, 43], [70, 44]],
};
const QR_ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };

function qrBuildMatrix(text, forcedVersion, forcedMask) {
  const bytes = typeof TextEncoder !== 'undefined' ? Array.from(new TextEncoder().encode(text)) : Array.from(Buffer.from(text, 'utf8'));
  // Versión mínima (byte mode: contador de 8 bits en v1-9, 16 en v10)
  let version = 0;
  for (let v = 1; v <= 10; v++) {
    const cap = QR_RS_M[v].reduce((s, b) => s + b[1], 0);
    if (4 + (v <= 9 ? 8 : 16) + bytes.length * 8 <= cap * 8) { version = v; break; }
  }
  if (forcedVersion) version = forcedVersion;
  if (!version) return null; // no cabe ni en v10: sin QR

  // ── bitstream de datos ──
  const dataCap = QR_RS_M[version].reduce((s, b) => s + b[1], 0);
  const bits = [];
  const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  push(0b0100, 4);                       // modo byte
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  for (let i = 0; i < 4 && bits.length < dataCap * 8; i++) bits.push(0); // terminador
  while (bits.length % 8) bits.push(0);
  const dataCw = [];
  for (let i = 0; i < bits.length; i += 8) dataCw.push(bits.slice(i, i + 8).reduce((a, b) => a * 2 + b, 0));
  const PAD = [0xEC, 0x11];
  for (let i = 0; dataCw.length < dataCap; i++) dataCw.push(PAD[i % 2]);

  // ── bloques + ECC + intercalado ──
  const blocks = [], eccs = [];
  let off = 0;
  for (const [total, dc] of QR_RS_M[version]) {
    const d = dataCw.slice(off, off + dc); off += dc;
    blocks.push(d); eccs.push(rsRemainder(d, total - dc));
  }
  const codewords = [];
  const maxD = Math.max(...blocks.map(b => b.length));
  for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.length) codewords.push(b[i]);
  const maxE = Math.max(...eccs.map(e => e.length));
  for (let i = 0; i < maxE; i++) for (const e of eccs) if (i < e.length) codewords.push(e[i]);

  // ── matriz ──
  const size = 17 + 4 * version;
  const M = Array.from({ length: size }, () => new Array(size).fill(null)); // null = libre para datos
  const setF = (r, c, v) => { if (r >= 0 && r < size && c >= 0 && c < size) M[r][c] = v ? 1 : 0; };
  const finder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const inR = r >= 0 && r <= 6, inC = c >= 0 && c <= 6;
      if (!inR || !inC) { setF(r0 + r, c0 + c, 0); continue; }
      setF(r0 + r, c0 + c, r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
    }
  };
  finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
  // timing
  for (let i = 8; i < size - 8; i++) { if (M[6][i] === null) M[6][i] = i % 2 === 0 ? 1 : 0; if (M[i][6] === null) M[i][6] = i % 2 === 0 ? 1 : 0; }
  // alineación: todas las combinaciones salvo las que pisan un finder
  const ap = QR_ALIGN[version];
  for (const r of ap) for (const c of ap) {
    if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++)
      setF(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  // reservar zonas de formato (se escriben tras elegir máscara)
  for (let i = 0; i < 8; i++) {
    if (M[8][i] === null) M[8][i] = 0;
    if (M[i][8] === null) M[i][8] = 0;
    if (M[8][size - 1 - i] === null) M[8][size - 1 - i] = 0;
    if (M[size - 1 - i][8] === null) M[size - 1 - i][8] = 0;
  }
  if (M[8][8] === null) M[8][8] = 0;
  M[size - 8][8] = 1; // módulo oscuro
  // info de versión (v ≥ 7): BCH(18,6), generador 0x1F25
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ (((rem >> 11) & 1) * 0x1f25);
    const vbits = (version << 12) | (rem & 0xfff);
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >> i) & 1;
      M[Math.floor(i / 3)][size - 11 + (i % 3)] = bit;
      M[size - 11 + (i % 3)][Math.floor(i / 3)] = bit;
    }
  }
  const isFunc = M.map(row => row.map(v => v !== null));

  // ── colocación zigzag ──
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  const getBit = () => { const b = bitIdx < totalBits ? (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1 : 0; bitIdx++; return b; };
  let col = size - 1, up = true;
  while (col > 0) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (const c of [col, col - 1]) if (!isFunc[r][c]) M[r][c] = getBit();
    }
    col -= 2; up = !up;
  }

  // ── máscaras (ISO 18004 §8.8.1) ──
  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r, c) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2 + (r * c) % 3) === 0,
    (r, c) => (((r * c) % 2 + (r * c) % 3) % 2) === 0,
    (r, c) => (((r + c) % 2 + (r * c) % 3) % 2) === 0,
  ];
  const applyMask = (k) => M.map((row, r) => row.map((v, c) => isFunc[r][c] ? v : (maskFn[k](r, c) ? v ^ 1 : v)));
  const writeFormat = (G, k) => {
    // ECC M = 00 → dato de formato = (00 << 3) | máscara; BCH(15,5) gen 0x537 ⊕ 0x5412
    const f = k;
    let rem = f;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537);
    const fmt = ((f << 10) | (rem & 0x3ff)) ^ 0x5412;
    const bit = (i) => (fmt >> i) & 1;
    // copia 1 (finder superior-izquierdo)
    for (let i = 0; i <= 5; i++) G[8][i] = bit(14 - i);
    G[8][7] = bit(8); G[8][8] = bit(7); G[7][8] = bit(6);
    for (let i = 0; i <= 5; i++) G[i][8] = bit(i);
    // copia 2 (columna junto al finder inferior-izq + fila bajo el superior-der)
    for (let i = 0; i < 7; i++) G[size - 7 + i][8] = bit(8 + i);
    for (let i = 0; i < 8; i++) G[8][size - 1 - i] = bit(i);
    return G;
  };
  const penalty = (G) => {
    let p = 0;
    for (let pass = 0; pass < 2; pass++) {          // N1
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c <= size; c++) {
          const cur = c < size ? (pass ? G[c][r] : G[r][c]) : -1;
          const prev = pass ? G[c - 1][r] : G[r][c - 1];
          if (cur === prev) run++;
          else { if (run >= 5) p += 3 + (run - 5); run = 1; }
        }
      }
    }
    for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++)   // N2
      if (G[r][c] === G[r][c + 1] && G[r][c] === G[r + 1][c] && G[r][c] === G[r + 1][c + 1]) p += 3;
    const P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    for (let r = 0; r < size; r++) for (let c = 0; c <= size - 11; c++) {   // N3
      let m1 = 1, m2 = 1, m3 = 1, m4 = 1;
      for (let i = 0; i < 11; i++) {
        if (G[r][c + i] !== P1[i]) m1 = 0;
        if (G[r][c + i] !== P2[i]) m2 = 0;
        if (G[c + i][r] !== P1[i]) m3 = 0;
        if (G[c + i][r] !== P2[i]) m4 = 0;
      }
      p += 40 * (m1 + m2 + m3 + m4);
    }
    let dark = 0;                                    // N4
    for (const row of G) for (const v of row) dark += v;
    p += 10 * Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5);
    return p;
  };

  let best = null, bestPen = Infinity, bestMask = 0;
  for (const k of (forcedMask != null ? [forcedMask] : [0, 1, 2, 3, 4, 5, 6, 7])) {
    const G = writeFormat(applyMask(k), k);
    const pen = penalty(G);
    if (pen < bestPen) { bestPen = pen; best = G; bestMask = k; }
  }
  return { matrix: best, size, version, mask: bestMask };
}

/* SVG autocontenido (sin dependencias; nítido en térmica 58/80 mm). */
function qrSvg(text, px = 118) {
  const q = qrBuildMatrix(text);
  if (!q) return '';
  const { matrix, size } = q;
  const quiet = 4, dim = size + quiet * 2;
  let d = '';
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++)
    if (matrix[r][c]) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}


function buildTicketHTML(sale, userName, cfg) {
  const numComp = formatComprobante(sale.documentType, sale.number, cfg);
  const tipoDoc  = tipoComprobante(sale.documentType);
  const codDoc   = codigoTipoDoc(sale.documentType);
  // Criterio ÚNICO de nota de venta (core/docTypes.js), compartido con el
  // ticket térmico ESC/POS (escpos.js) para que ambos caminos impriman igual.
  const esNotaVenta = isNotaVenta(sale.documentType);
  const customerDocType = customerDocumentType(sale.customerDocument, sale.documentType);
  const showCustomerSection = !esNotaVenta && (
    sale.documentType === 'factura' || sale.customerDocument || sale.customerName || sale.customer
  );
  const showCustomerAddress = customerDocType === '6' && sale.customerAddress && !esNotaVenta;
  const igvPct = cfg.igvPct || 18;
  const moneda = cfg.moneda || 'PEN';
  const total = Number(sale.total || 0);
  const base = Number(sale.base || total / (1 + igvPct / 100));
  const igv = Number(sale.igv || total - base);
  const change = Number(sale.change || 0);
  const emittedAt = sale.createdAt || sale.created_at || sale.emittedAt || sale.date || today;
  const emittedDateObj = emittedAt ? new Date(emittedAt) : null;
  const emittedDate = sale.date || (emittedDateObj && !Number.isNaN(emittedDateObj.getTime()) ? emittedDateObj.toLocaleDateString('es-PE') : today);
  const emittedHour = sale.time || sale.hour || (emittedDateObj && !Number.isNaN(emittedDateObj.getTime()) ? emittedDateObj.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }) : new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }));

  const refDocNumber = sale.referenceDocumentNumber || sale.reference_document_number || sale.reference || '';
  const refDocType = sale.referenceDocumentType || sale.reference_document_type || '';
  const refDocDate = sale.referenceDocumentDate || sale.reference_document_date || '';
  const reasonCode = sale.reasonCode || sale.reason_code || sale.noteReasonCode || '';
  const reasonText = sale.reason || sale.reasonText || sale.noteReason || '';
  const hashValue = sale.hash || sale.digestValue || sale.hashCpe || sale.signatureValue || '';
  const cdrCode = sale.cdrCode || sale.responseCode || '';
  const cdrDescription = sale.cdrDescription || sale.responseDescription || sale.sunatMessage || '';
  const sunatStatus = sale.sunatStatusLabel || sale.sunat_status || sale.status || '';
  const showReferenceSection = ['nota_credito', 'nota_debito'].includes(sale.documentType) || refDocNumber || reasonText || reasonCode;
  const noteDocLabel = sale.documentType === 'nota_credito' ? 'DOCUMENTO AFECTADO / MOTIVO' : sale.documentType === 'nota_debito' ? 'DOCUMENTO RELACIONADO / MOTIVO' : 'REFERENCIA';

  const items = (sale.items || []).map(i => {
    const grossItem = Number(i.grossTotal ?? (Number(i.unitPrice || 0) * Number(i.qty || 0)));
    const subtotal = Number(i.total ?? Math.max(0, grossItem - Number(i.discountAmount || 0)));
    const baseItem = subtotal / (1 + igvPct / 100);
    const detalle = `<b>${htmlEscape(i.product)}</b><br><span class="small">Lote: ${htmlEscape(i.lot || '-')} | RS: ${htmlEscape(i.sanitaryRegistry || i.active || '-')}${i.manufacturer ? ` | Lab: ${htmlEscape(i.manufacturer)}` : ''}</span>`;
    // Nota de venta = documento INTERNO: ticket simple, sin V.Unit ni valor sin IGV.
    // Solo Descripción | Cant | Importe (precio real ya con IGV).
    if (esNotaVenta) {
      return `
      <tr class="items">
        <td>${detalle}</td>
        <td class="right">${htmlEscape(String(i.qty))} ${htmlEscape(i.unit || 'UND')}</td>
        <td class="right">${money(subtotal)}</td>
      </tr>${Number(i.discountAmount || 0) > 0 ? `<tr class="items"><td colspan="3" class="right small">Descuento aplicado: -${money(i.discountAmount)}</td></tr>` : ''}`;
    }
    return `
      <tr class="items">
        <td colspan="4">${detalle}</td>
      </tr>
      <tr class="items">
        <td>${htmlEscape(String(i.qty))} ${htmlEscape(i.unit || 'UND')}</td>
        <td class="right">${money(i.unitPrice || 0)}</td>
        <td class="right">${money(baseItem)}</td>
        <td class="right">${money(subtotal)}</td>
      </tr>${Number(i.discountAmount || 0) > 0 ? `<tr class="items"><td colspan="4" class="right small">Descuento aplicado: -${money(i.discountAmount)}</td></tr>` : ''}`;
  }).join('');

  const payments = Array.isArray(sale.payments) ? sale.payments : (sale.paymentMethod ? [{ method: sale.paymentMethod, amount: total }] : []);
  const paymentsHTML = payments.map(p => `<tr><td>${labelPago(p.method)}</td><td class="right bold">${money(p.amount)}</td></tr>`).join('');

  // QR: lleva a la página PÚBLICA de consulta de esta instancia con el
  // comprobante precargado (pedido del 17/08/2026: "el qr debe llevar a esa
  // url con los datos del comprobante"). Si el backend algún día adjunta la
  // URL tokenizada del documento (publicUrlForDoc), esa manda.
  let validationUrl = sale.publicUrl || sale.public_url || '';
  if (!validationUrl) {
    try {
      const base = publicBase();
      validationUrl = `${window.location.origin}${base}?q=${encodeURIComponent(numComp)}#/consulta`;
    } catch { validationUrl = ''; }
  }

  return `<main class="ticket">
    <div class="center">
      ${logoParaTicket(cfg) ? `<div class="ticket-logo"><img src="${logoParaTicket(cfg)}" alt="Logo" style="max-width:120px;max-height:60px;object-fit:contain;margin-bottom:4px"></div>` : ''}
      ${cfg.nombreComercial ? `<div class="big">${htmlEscape(cfg.nombreComercial)}</div>` : ''}
      ${cfg.razonSocial ? `<div class="medium">${htmlEscape(cfg.razonSocial)}</div>` : ''}
      ${cfg.ruc && !esNotaVenta ? `<div class="small">RUC ${htmlEscape(cfg.ruc)}</div>` : ''}
      ${cfg.direccion ? `<div class="small">${htmlEscape(cfg.direccion)}</div>` : ''}
      ${!cfg.ruc && !cfg.razonSocial ? '<div class="small">⚠ Empresa no configurada: revisa Configuración → Mi empresa y vuelve a imprimir</div>' : ''}
      ${cfg.telefono ? `<div class="small">Tel: ${htmlEscape(cfg.telefono)}</div>` : ''}
      ${(cfg.departamento || cfg.provincia || cfg.distrito) ? `<div class="small">${htmlEscape([cfg.distrito, cfg.provincia, cfg.departamento].filter(Boolean).join(' / '))}</div>` : ''}
    </div>

    <hr class="line">

    <div class="center">
      <div class="badge-tipo">${htmlEscape(tipoDoc)}</div>
      <div class="big">${htmlEscape(numComp)}</div>
    </div>

    <hr class="line">

    <table>
      <tr><td>Fecha emisión</td><td class="right bold">${htmlEscape(emittedDate)}</td></tr>
      <tr><td>Hora</td><td class="right">${htmlEscape(emittedHour)}</td></tr>
      <tr><td>Cajero</td><td class="right">${htmlEscape(userName)}</td></tr>
      <tr><td>Caja</td><td class="right">${htmlEscape(sale.cashSessionCode || '—')}</td></tr>
      <tr><td>Moneda</td><td class="right">${htmlEscape(moneda)}</td></tr>
      ${sale.orderNumber ? `<tr><td>Operación</td><td class="right">${htmlEscape(sale.orderNumber)}</td></tr>` : ''}
    </table>

    ${showCustomerSection ? `
    <hr class="line">
    <table>
      <tr><th colspan="2">DATOS DEL CLIENTE</th></tr>
      <tr><td>${customerDocType === '6' ? 'Razón social' : 'Cliente'}</td><td class="right bold">${htmlEscape(sale.customer || sale.customerName || 'Cliente varios')}</td></tr>
      ${sale.customerDocument ? `<tr><td>${customerDocType === '6' ? 'RUC' : 'DNI/CE'}</td><td class="right">${htmlEscape(sale.customerDocument)}</td></tr>` : ''}
      ${showCustomerAddress ? `<tr><td>Dirección</td><td class="right small">${htmlEscape(sale.customerAddress)}</td></tr>` : ''}
    </table>` : ''}

    ${showReferenceSection ? `
    <hr class="line">
    <table>
      <tr><th colspan="2">${htmlEscape(noteDocLabel)}</th></tr>
      ${refDocType ? `<tr><td>Tipo</td><td class="right">${htmlEscape(refDocType)}</td></tr>` : ''}
      ${refDocNumber ? `<tr><td>Número</td><td class="right bold">${htmlEscape(refDocNumber)}</td></tr>` : ''}
      ${refDocDate ? `<tr><td>Fecha ref.</td><td class="right">${htmlEscape(refDocDate)}</td></tr>` : ''}
      ${reasonCode ? `<tr><td>Motivo cód.</td><td class="right">${htmlEscape(reasonCode)}</td></tr>` : ''}
      ${reasonText ? `<tr><td>Motivo</td><td class="right small">${htmlEscape(reasonText)}</td></tr>` : ''}
    </table>` : ''}

    <hr class="line">
    <table>
      <thead>
        <tr>
          <th>Descripción / Lote / RS</th>
          <th class="right small">Cant.</th>
          ${esNotaVenta ? `<th class="right small">Importe</th>` : `<th class="right small">V.Unit.</th>
          <th class="right small">V.Venta</th>`}
        </tr>
      </thead>
      <tbody>${items}</tbody>
    </table>

    <hr class="line">
    <table>
      ${!esNotaVenta ? `
      ${Number(sale.discount || sale.discount_total || 0) > 0 ? `<tr><td>Descuentos/promos</td><td class="right">-${money(sale.discount || sale.discount_total)}</td></tr>` : ''}
      <tr><td>Op. gravada (${igvPct}% IGV)</td><td class="right">${money(base)}</td></tr>
      <tr><td>IGV (${igvPct}%)</td><td class="right">${money(igv)}</td></tr>
      ` : `${Number(sale.discount || sale.discount_total || 0) > 0 ? `<tr><td>Descuentos/promos</td><td class="right">-${money(sale.discount || sale.discount_total)}</td></tr>` : ''}`}
      <tr class="total-row"><td>TOTAL ${htmlEscape(moneda)}</td><td class="right">${money(total)}</td></tr>
      ${sale.totalInWords ? `<tr><td colspan="2" class="small">SON: ${htmlEscape(sale.totalInWords)}</td></tr>` : ''}
    </table>

    ${payments.length ? `
    <hr class="line">
    <table>
      <thead><tr><th colspan="2">FORMA DE PAGO</th></tr></thead>
      <tbody>${paymentsHTML}</tbody>
      ${change > 0 ? `<tr><td>Vuelto</td><td class="right bold">${money(change)}</td></tr>` : ''}
    </table>` : ''}

    ${(hashValue || cdrCode || cdrDescription) ? `
    <hr class="line">
    <table>
      <tr><th colspan="2">VALIDACIÓN SUNAT</th></tr>
      ${cdrCode ? `<tr><td>CDR</td><td class="right">${htmlEscape(cdrCode)}</td></tr>` : ''}
      ${cdrDescription ? `<tr><td>Respuesta</td><td class="right small">${htmlEscape(cdrDescription)}</td></tr>` : ''}
      ${hashValue ? `<tr><td>Hash</td><td class="right small">${htmlEscape(hashValue)}</td></tr>` : ''}
    </table>` : ''}

    <hr class="line">
    ${!esNotaVenta && cfg.ruc && validationUrl ? `<div class="center" style="margin:8px 0 4px">${qrSvg(validationUrl)}<div class="small">Escanea para validar este comprobante</div></div>` : ''}
    ${!esNotaVenta ? `<div class="center small">
      <div>Representación impresa del comprobante electrónico</div>
      <div>Autorizado mediante R.S. 097-2012/SUNAT</div>
      <div><a href="https://www.sunat.gob.pe/ww1/olS2/m200.aspx" target="_blank" style="color:#0066cc;text-decoration:underline">Consultar en: sunat.gob.pe/ww1/olS2/m200.aspx</a></div>
      <div style="margin-top:8px">
        <a href="https://www.sunat.gob.pe/ww1/olS2/m200.aspx?ruc=${cfg.ruc}&tipo=${codDoc}&serie=${numComp.split('-')[0]}&numero=${numComp.split('-')[1] || ''}&timestamp=${Date.now()}" target="_blank" style="display:inline-block;padding:6px 12px;background:#0066cc;color:#fff;text-decoration:none;border-radius:4px;font-size:11px;font-weight:bold">
          🔍 Validar en SUNAT
        </a>
      </div>
    </div>` : ''}

    <hr class="line">
    <div class="center small">
      ${cfg.pieLinea1 ? `<div>${htmlEscape(cfg.pieLinea1)}</div>` : ''}
      ${cfg.pieLinea2 ? `<div>${htmlEscape(cfg.pieLinea2)}</div>` : ''}
      ${cfg.pieLinea3 ? `<div>${htmlEscape(cfg.pieLinea3)}</div>` : ''}
    </div>

    <div class="no-print" style="margin:12px 0;text-align:center">
      <button onclick="window.print()" style="padding:8px 20px;font-size:13px;font-weight:700;border:2px solid #111;border-radius:6px;cursor:pointer;background:#111;color:#fff">
        🖨 Imprimir ticket
      </button>
      <button onclick="window.close()" style="padding:8px 20px;font-size:13px;font-weight:700;border:2px solid #999;border-radius:6px;cursor:pointer;margin-left:8px">
        Cerrar
      </button>
    </div>
  </main>`;
}

/* ── Header estándar de tickets (logo + empresa) ──────────────────────────
   Reutilizado por buildTicketHTML, buildAbonoHTML, buildQuoteTicketHTML
   y buildEstadoCuentaHTML para que TODOS los tickets tengan la misma
   cabecera: logo, nombre comercial, razón social, RUC, dirección, teléfono. */
function buildCompanyHeaderHTML(cfg) {
  return `<div class="center">
    ${logoParaTicket(cfg) ? `<div class="ticket-logo"><img src="${logoParaTicket(cfg)}" alt="Logo" style="max-width:120px;max-height:60px;object-fit:contain;margin-bottom:4px"></div>` : ''}
    ${cfg.nombreComercial ? `<div class="big">${htmlEscape(cfg.nombreComercial)}</div>` : ''}
    ${cfg.razonSocial && cfg.razonSocial !== cfg.nombreComercial ? `<div class="medium">${htmlEscape(cfg.razonSocial)}</div>` : ''}
    ${cfg.ruc ? `<div class="small">RUC ${htmlEscape(cfg.ruc)}</div>` : ''}
    ${cfg.direccion ? `<div class="small">${htmlEscape(cfg.direccion)}</div>` : ''}
    ${cfg.telefono ? `<div class="small">Tel: ${htmlEscape(cfg.telefono)}</div>` : ''}
    ${(cfg.departamento || cfg.provincia || cfg.distrito) ? `<div class="small">${htmlEscape([cfg.distrito, cfg.provincia, cfg.departamento].filter(Boolean).join(' / '))}</div>` : ''}
  </div>`;
}

/* ── Footer estándar de tickets (botón imprimir + cerrar) ─────────────── */
function buildTicketFooterHTML() {
  return `<div class="no-print" style="text-align:center;margin-top:16px">
    <button onclick="window.print()" style="padding:8px 20px;font-size:13px;font-weight:700;border:2px solid #333;border-radius:6px;cursor:pointer">
      Imprimir
    </button>
    <button onclick="window.close()" style="padding:8px 20px;font-size:13px;font-weight:700;border:2px solid #999;border-radius:6px;cursor:pointer;margin-left:8px">
      Cerrar
    </button>
  </div>`;
}

/* ── Ticket de Cotización / Venta pendiente ──────────────────────────────
   Misma cabecera que el ticket de venta (logo + empresa). */
function buildQuoteTicketHTML(quote, cfg) {
  const m = (n) => `S/ ${Number(n || 0).toFixed(2)}`;
  const items = Array.isArray(quote.items) ? quote.items : (JSON.parse(quote.items || '[]'));
  const tipo = quote.tipo === 'cotizacion' ? 'COTIZACIÓN' : 'VENTA PENDIENTE';
  const statusColor = { vigente: '#166534', vencida: '#854d0e', convertida: '#1e40af', anulada: '#991b1b' };
  return `<main class="ticket">
    ${buildCompanyHeaderHTML(cfg)}
    <hr class="line">
    <div class="center">
      <div class="badge-tipo">${htmlEscape(tipo)}</div>
      <div class="big">${htmlEscape(quote.code || '')}</div>
      <div class="small" style="color:${statusColor[quote.status] || '#111'}">${htmlEscape((quote.status || '').toUpperCase())}</div>
    </div>
    <hr class="line">
    <table>
      <tr><td>Fecha</td><td class="right bold">${htmlEscape(quote.created_at ? new Date(quote.created_at).toLocaleDateString('es-PE') : '')}</td></tr>
      <tr><td>Cliente</td><td class="right bold">${htmlEscape(quote.customer_name || 'Varios')}</td></tr>
      ${quote.customer_document ? `<tr><td>Documento</td><td class="right">${htmlEscape(quote.customer_document)}</td></tr>` : ''}
      ${quote.customer_phone ? `<tr><td>Teléfono</td><td class="right">${htmlEscape(quote.customer_phone)}</td></tr>` : ''}
      ${quote.valid_until ? `<tr><td>Válido hasta</td><td class="right bold">${htmlEscape(quote.valid_until)}</td></tr>` : ''}
    </table>
    <hr class="line">
    <table>
      <thead><tr><th>Producto</th><th class="right">Cant.</th><th class="right">P.Unit</th><th class="right">Total</th></tr></thead>
      <tbody>
        ${items.map(it => `<tr class="items">
          <td><b>${htmlEscape(it.name || '')}</b></td>
          <td class="right">${it.qty}</td>
          <td class="right">${m(it.unit_price)}</td>
          <td class="right bold">${m(it.total)}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <hr class="line">
    <table>
      <tr><td>Subtotal</td><td class="right">${m(quote.subtotal)}</td></tr>
      <tr><td>IGV 18%</td><td class="right">${m(quote.igv)}</td></tr>
      <tr class="total-row"><td>TOTAL</td><td class="right">${m(quote.total)}</td></tr>
    </table>
    ${quote.notes ? `<hr class="line"><div class="small"><b>Nota:</b> ${htmlEscape(quote.notes)}</div>` : ''}
    <hr class="line">
    <div class="center small">Documento interno. No es comprobante SUNAT.</div>
    <div class="center small" style="margin-top:4px">Gracias por su preferencia</div>
    ${buildTicketFooterHTML()}
  </main>`;
}

/* ── Ticket de ORDEN DE VENTA (tienda web) ───────────────────────────────
   Mismo formato que el ticket de venta (cabecera con logo, líneas, totales y
   QR), para entregar o adjuntar la orden. Es documento INTERNO: no lleva RUC
   ni pretende ser comprobante; si la orden ya se convirtió, muestra el número
   del comprobante que se emitió. */
function buildOrdenTicketHTML(orden, cfg, extra = {}) {
  // Una línea por producto y debajo «cant. x precio | importe»: en 58/80 mm cuatro columnas
  // se pegaban («Cant.P.UnitImporte», «20 98.001960.00»).
  const m = (n) => `S/ ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const items = Array.isArray(orden.items) ? orden.items : [];
  const fecha = orden.creado_at ? new Date(String(orden.creado_at).replace(' ', 'T')) : null;
  const estados = { web: 'POR CONFIRMAR PAGO', por_validar: 'POR CONFIRMAR PAGO', pagado: 'PAGADO', en_camino: 'EN CAMINO', por_recoger: 'POR RECOGER', entregado: 'ENTREGADO', cancelado: 'ANULADO', rechazado: 'RECHAZADO', vencido: 'VENCIDO' };
  const pagos = { yape: 'Yape', plin: 'Plin', transferencia: 'Transferencia', efectivo: 'Efectivo' };
  const cab = `<div class="center">
    ${logoParaTicket(cfg) ? `<div class="ticket-logo"><img src="${logoParaTicket(cfg)}" alt="Logo" style="max-width:140px;max-height:80px;object-fit:contain;margin-bottom:4px"></div>` : ''}
    ${cfg.nombreComercial ? `<div class="big">${htmlEscape(cfg.nombreComercial)}</div>` : ''}
    ${cfg.direccion ? `<div class="small">${htmlEscape(cfg.direccion)}</div>` : ''}
    ${cfg.telefono ? `<div class="small">WhatsApp: ${htmlEscape(cfg.telefono)}</div>` : ''}
  </div>`;
  return `<main class="ticket">
    ${cab}
    <hr class="line">
    <div class="center">
      <div class="badge-tipo">ORDEN DE VENTA</div>
      <div class="big">${htmlEscape(orden.codigo || '')}</div>
      <div class="small bold">${htmlEscape(estados[orden.estado] || String(orden.estado || '').toUpperCase())}</div>
    </div>
    <hr class="line">
    <table>
      <tr><td>Fecha</td><td class="right bold">${fecha && !Number.isNaN(fecha.getTime()) ? htmlEscape(fecha.toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' })) : ''}</td></tr>
      <tr><td>Cliente</td><td class="right bold">${htmlEscape(orden.nombre || 'Cliente')}</td></tr>
      ${orden.doc_cliente ? `<tr><td>${String(orden.doc_cliente).length === 11 ? 'RUC' : 'DNI'}</td><td class="right">${htmlEscape(orden.doc_cliente)}</td></tr>` : ''}
      ${orden.numero ? `<tr><td>Celular</td><td class="right">${htmlEscape(String(orden.numero).replace(/^51/, ''))}</td></tr>` : ''}
      <tr><td>Entrega</td><td class="right">${orden.modalidad === 'delivery' ? 'Delivery' : orden.modalidad === 'shalom' ? 'Envío por Shalom' : 'Recojo en tienda'}</td></tr>
      ${['delivery', 'shalom'].includes(orden.modalidad) && orden.direccion_texto ? `<tr><td colspan="2" class="small">${htmlEscape(orden.direccion_texto)}</td></tr>` : ''}
      ${orden.pago_metodo ? `<tr><td>Pago</td><td class="right">${htmlEscape(pagos[orden.pago_metodo] || orden.pago_metodo)}</td></tr>` : ''}
    </table>
    <hr class="line">
    <table>
      <thead><tr><th>Producto</th><th class="right">Importe</th></tr></thead>
      <tbody>
        ${items.map((it) => `<tr class="items"><td colspan="2"><b>${htmlEscape(it.nombre || '')}</b></td></tr>
        <tr class="items">
          <td style="white-space:nowrap">${htmlEscape(String(it.qty ?? ''))} x ${m(it.precio)}</td>
          <td class="right bold" style="white-space:nowrap">${m(it.subtotal ?? Number(it.qty || 0) * Number(it.precio || 0))}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <hr class="line">
    <table>
      <tr class="total-row"><td>TOTAL</td><td class="right">${m(orden.total)}</td></tr>
    </table>
    ${extra.comprobante ? `<hr class="line"><div class="center small">Comprobante emitido: <b>${htmlEscape(extra.comprobante)}</b></div>` : ''}
    ${extra.urlOrden ? `<hr class="line"><div class="center">${qrSvg(extra.urlOrden, 110)}<div class="small">Sigue tu orden escaneando el código</div></div>` : ''}
    <hr class="line">
    <div class="center small">Orden de venta · documento interno, no es comprobante SUNAT.</div>
    <div class="center small" style="margin-top:4px">Gracias por tu compra</div>
    ${buildTicketFooterHTML()}
  </main>`;
}

/* ── Cotización / Venta pendiente en A4 ──────────────────────────────────
   Documento de página completa (@page A4): logo e identidad de la empresa
   emisora, datos del cliente y el detalle completo con totales. Es el mismo
   contenido del ticket pero en formato carta para entregar o guardar como
   PDF desde el diálogo de impresión del navegador. */
function buildQuoteA4HTML(quote, cfg) {
  const m = (n) => `S/ ${Number(n || 0).toFixed(2)}`;
  const items = Array.isArray(quote.items) ? quote.items : (JSON.parse(quote.items || '[]'));
  const tipo = quote.tipo === 'cotizacion' ? 'COTIZACIÓN' : 'VENTA PENDIENTE';
  const fecha = quote.created_at ? new Date(quote.created_at).toLocaleDateString('es-PE') : '';
  const fmtISO = (d) => { const [a, mm, dd] = String(d || '').slice(0, 10).split('-'); return (a && mm && dd) ? `${dd}/${mm}/${a}` : (d || ''); };
  const pie = [cfg.pieLinea1, cfg.pieLinea2, cfg.pieLinea3].filter(Boolean);
  return `<div class="a4-doc">
    <header class="a4-head">
      <div class="a4-emisor">
        ${logoParaTicket(cfg) ? `<img class="a4-logo" src="${logoParaTicket(cfg)}" alt="Logo">` : ''}
        <div>
          <div class="a4-nombre">${htmlEscape(cfg.nombreComercial || cfg.razonSocial || '')}</div>
          ${cfg.razonSocial && cfg.razonSocial !== cfg.nombreComercial ? `<div class="a4-dato">${htmlEscape(cfg.razonSocial)}</div>` : ''}
          ${cfg.ruc ? `<div class="a4-dato">RUC ${htmlEscape(cfg.ruc)}</div>` : ''}
          ${cfg.direccion ? `<div class="a4-dato">${htmlEscape(cfg.direccion)}</div>` : ''}
          ${cfg.telefono ? `<div class="a4-dato">Tel. ${htmlEscape(cfg.telefono)}${cfg.email ? ` · ${htmlEscape(cfg.email)}` : ''}</div>` : (cfg.email ? `<div class="a4-dato">${htmlEscape(cfg.email)}</div>` : '')}
        </div>
      </div>
      <div class="a4-docbox">
        <div class="a4-doctipo">${htmlEscape(tipo)}</div>
        <div class="a4-doccode">${htmlEscape(quote.code || '')}</div>
        ${fecha ? `<div class="a4-dato">Emitida: ${htmlEscape(fecha)}</div>` : ''}
        ${quote.valid_until ? `<div class="a4-dato">Válida hasta: <b>${htmlEscape(fmtISO(quote.valid_until))}</b></div>` : ''}
      </div>
    </header>
    <section class="a4-cliente">
      <div class="a4-label">Cliente</div>
      <div><b>${htmlEscape(quote.customer_name || 'Cliente varios')}</b>
        ${quote.customer_document ? ` · ${htmlEscape(quote.customer_document)}` : ''}
        ${quote.customer_phone ? ` · Tel. ${htmlEscape(quote.customer_phone)}` : ''}</div>
    </section>
    <table class="a4-items">
      <thead><tr><th class="c">#</th><th>Descripción</th><th class="r">Cant.</th><th class="r">P. unit.</th><th class="r">Importe</th></tr></thead>
      <tbody>
        ${items.map((it, i) => `<tr>
          <td class="c">${i + 1}</td>
          <td>${htmlEscape(it.name || '')}</td>
          <td class="r">${it.qty}</td>
          <td class="r">${m(it.unit_price)}</td>
          <td class="r">${m(it.total)}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <div class="a4-totales">
      <table>
        <tr><td>Subtotal</td><td class="r">${m(quote.subtotal)}</td></tr>
        <tr><td>IGV 18%</td><td class="r">${m(quote.igv)}</td></tr>
        <tr class="tot"><td>TOTAL</td><td class="r">${m(quote.total)}</td></tr>
      </table>
    </div>
    ${quote.notes ? `<section class="a4-notas"><div class="a4-label">Notas</div><div>${htmlEscape(quote.notes)}</div></section>` : ''}
    <footer class="a4-pie">
      <div>Documento interno${quote.tipo === 'cotizacion' ? ' — los precios pueden variar después de la fecha de validez' : ''}. No es comprobante de pago autorizado por SUNAT.</div>
      ${pie.map(l => `<div>${htmlEscape(l)}</div>`).join('')}
    </footer>
    ${buildTicketFooterHTML()}
  </div>`;
}

/* ── URL pública del cotizador (enlace de pago para el cliente) ──────────
   Se comparte por WhatsApp: el cliente adjunta ahí su voucher Yape/Plin.
   Resuelve el origen público real (subdominio o instancia por path). */
function publicQuoteUrl(token) {
  const base = API_BASE.startsWith('http') ? API_BASE : (window.location.origin + API_BASE);
  return `${base}/public/coti/${token}`;
}

/* ── URL pública de un comprobante ya emitido ────────────────────────────
   Es lo que viaja por WhatsApp cuando la impresora no responde o el cliente
   pide que se lo reenvíen. Mismo criterio de origen que publicQuoteUrl: solo
   el navegador sabe si la instancia vive en un subdominio o bajo un prefijo
   de path, así que la URL se arma acá y no en el backend. */
function publicSaleUrl(token) {
  const base = API_BASE.startsWith('http') ? API_BASE : (window.location.origin + API_BASE);
  return `${base}/public/comprobante/${token}`;
}

/* Ventana de impresión A4 (NO usa ticketCSS, que es de 58/80mm). Devuelve
   false si el navegador bloqueó el popup — el caller avisa con toast. */
function openA4PrintWindow(title, bodyHtml) {
  const w = window.open('', '_blank', 'width=920,height=1100');
  if (!w) return false;
  w.document.write(`<!doctype html><html lang="es"><head>
    <meta charset="utf-8"><title>${htmlEscape(title)}</title>
    <style>
      @page { size: A4; margin: 14mm; }
      * { box-sizing: border-box; }
      body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #111; background: #f1f3f5; }
      .a4-doc { width: 210mm; min-height: 297mm; margin: 0 auto; background: #fff; padding: 16mm 15mm; }
      .a4-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; }
      .a4-emisor { display: flex; gap: 12px; align-items: flex-start; }
      .a4-logo { max-width: 130px; max-height: 64px; object-fit: contain; }
      .a4-nombre { font-size: 18px; font-weight: 700; }
      .a4-dato { font-size: 11px; color: #333; margin-top: 1px; }
      .a4-docbox { border: 2px solid #111; border-radius: 8px; padding: 10px 16px; text-align: center; min-width: 190px; }
      .a4-doctipo { font-size: 12px; font-weight: 700; letter-spacing: .06em; }
      .a4-doccode { font-size: 18px; font-weight: 800; margin: 2px 0; }
      .a4-label { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: #555; margin-bottom: 2px; }
      .a4-cliente { margin: 18px 0 12px; padding: 8px 12px; background: #f6f7f9; border-radius: 6px; font-size: 12.5px; }
      .a4-items { width: 100%; border-collapse: collapse; font-size: 12px; }
      .a4-items th, .a4-items td { border: 1px solid #ccc; padding: 5px 8px; }
      .a4-items th { background: #f0f2f5; text-align: left; }
      .a4-items .r, .a4-totales .r { text-align: right; }
      .a4-items .c { text-align: center; width: 30px; }
      .a4-totales { display: flex; justify-content: flex-end; margin-top: 10px; }
      .a4-totales table { border-collapse: collapse; font-size: 12.5px; min-width: 220px; }
      .a4-totales td { padding: 4px 10px; }
      .a4-totales .tot td { font-weight: 800; font-size: 14px; border-top: 2px solid #111; }
      .a4-notas { margin-top: 14px; font-size: 12px; }
      .a4-pie { margin-top: 26px; padding-top: 8px; border-top: 1px solid #ddd; font-size: 10px; color: #666; }
      .a4-pie div { margin-top: 2px; }
      @media print { body { background: #fff; } .a4-doc { padding: 0; width: auto; min-height: 0; } .no-print { display: none !important; } }
    </style>
  </head><body>${bodyHtml}</body></html>`);
  w.document.close();
  return true;
}

/* ── Ticket de Estado de Cuenta (créditos) ────────────────────────────── */
function buildEstadoCuentaHTML(cli, docs, cfg) {
  const m = (n) => `S/ ${Number(n || 0).toFixed(2)}`;
  const tipoDoc = (t) => ({ boleta: 'Boleta', factura: 'Factura', nota: 'Nota de venta', nota_venta: 'Nota de venta' }[t] || t || '');
  const conSaldo = (docs || []).filter(d => Number(d.saldo) > 0);
  const filas = conSaldo.map(d => `<tr>
    <td><b>${htmlEscape(d.comprobante || '')}</b>${d.vence ? `<br><span class="small">vence ${htmlEscape(String(d.vence).slice(5))}</span>` : ''}</td>
    <td class="right bold">${m(d.saldo)}</td>
  </tr>`).join('');
  return `<main class="ticket">
    ${buildCompanyHeaderHTML(cfg)}
    <hr class="line">
    <div class="center bold medium">ESTADO DE CUENTA</div>
    <div class="center small">${htmlEscape(new Date().toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' }))}</div>
    <hr class="line">
    <table>
      <tr><td>Cliente</td><td class="right bold">${htmlEscape(cli.nombre || cli.customer_name || '')}</td></tr>
      <tr><td>Documento</td><td class="right">${htmlEscape(cli.documento || cli.customer_document || '—')}</td></tr>
      ${cli.codigo ? `<tr><td>Código</td><td class="right">${htmlEscape(cli.codigo)}</td></tr>` : ''}
    </table>
    <hr class="line">
    <div class="bold">DOCUMENTOS CON SALDO</div>
    ${conSaldo.length ? `<table>${filas}</table>` : '<div class="center small">— sin deuda pendiente —</div>'}
    <hr class="line">
    <table>
      <tr class="total-row"><td>DEUDA TOTAL</td><td class="right">${m(cli.saldo || 0)}</td></tr>
    </table>
    ${cli.linea > 0 ? `<table>
      <tr><td>Línea de crédito</td><td class="right">${m(cli.linea)}</td></tr>
      <tr><td>Disponible</td><td class="right bold">${m(Math.max(0, (cli.linea || 0) - (cli.saldo || 0)))}</td></tr>
    </table>` : ''}
    <hr class="line">
    <div class="center small">Documento interno de cobranza.<br>No es comprobante de pago autorizado por SUNAT.</div>
    ${buildTicketFooterHTML()}
  </main>`;
}

function openPrintWindow(title, html, cfg, targetWindow = null) {
  const ticketConfig = cfg || getTicketCfg();
  // Media hoja A4: ventana más ancha para ver la hoja con su línea de corte.
  const w = targetWindow || window.open('', '_blank', esMediaA4(ticketConfig) ? 'width=860,height=900' : 'width=460,height=800');
  if (!w) {
    // Regla del design system: nada de window.alert. openPrintWindow no es un
    // componente y no puede llamar a useDialog(), así que usa el puente que
    // registra cualquier vista montada con el useDialog() de este módulo.
    sysAlert({
      icon: '🖨️',
      title: 'El navegador bloqueó la ventana del ticket',
      text: 'Permite las ventanas emergentes de esta página y vuelve a imprimir.',
    });
    return false;
  }
  w.document.write(`<!doctype html><html lang="es"><head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width">
    <title>${htmlEscape(title)}</title>
    <style>${ticketCSS(ticketConfig)}</style>
  </head><body>
    ${html}
    <script>${ticketPageSizeScript(ticketConfig)}<\/script>
    <script>
      // Auto-print si está configurado
      const autoPrint = ${ticketConfig.autoPrint ? 'true' : 'false'};
      if (autoPrint) { setTimeout(() => { window.print(); }, 400); }
    <\/script>
  </body></html>`);
  w.document.close();
  return true;
}

function printSaleTicket(sale, userName = 'Cajero', cfg) {
  const ticketCfg = cfg || getTicketCfg();
  const html = buildTicketHTML(sale, userName, ticketCfg);
  return openPrintWindow(`${tipoComprobante(sale.documentType)} ${formatComprobante(sale.documentType, sale.number, ticketCfg)}`, html, ticketCfg);
}

/* ══ IMPRESIÓN UNIFICADA v63 — ESC/POS + fallback browser ══
   Intenta ESC/POS según configuración; si falla o es modo 'browser',
   usa window.print() como respaldo. */
/* ── Recibo de ABONO ───────────────────────────────────────────────────────
   Documento INTERNO de cobranza, no un comprobante SUNAT. Usa el mismo
   openPrintWindow y el mismo ticketCSS que el ticket de venta, así sale con el
   ancho y la tipografía que ya tiene configurada la ticketera. */
function buildAbonoHTML(abono, userName, cfg) {
  const m = (n) => `S/ ${Number(n || 0).toFixed(2)}`;
  // Etiqueta y valor van en <tr><td>/<td class="right">, igual que el ticket de
  // venta: .right es solo text-align, no un layout — con dos <span> las
  // palabras salían pegadas ("Fecha23/08/26", "TOTAL ABONADOS/ 10.00").
  const fila = (l, v, cls = '') =>
    `<tr><td${cls ? ` class="${cls}"` : ''}>${htmlEscape(l)}</td>` +
    `<td class="right${cls ? ` ${cls}` : ''}">${htmlEscape(v)}</td></tr>`;

  const cab = [
    fila('Fecha', abono.fecha || ''),
    userName ? fila('Cajero', userName) : '',
    abono.cliente ? fila('Cliente', abono.cliente) : '',
    abono.documentoCliente ? fila('Documento', abono.documentoCliente) : '',
  ].join('');

  const aplicaciones = (abono.aplicaciones || []).map((d) => `
    <div class="bold" style="margin-top:4px">${htmlEscape(d.comprobante || '')}</div>
    <table>
      ${fila('Saldo anterior', m(d.saldoAntes))}
      ${fila('Abono', m(d.monto))}
      ${fila('Saldo actual', m(d.saldoDespues))}
    </table>`).join('<div class="line"></div>');

  const pago = [
    fila('Metodo', abono.metodo || ''),
    abono.operacion ? fila('N. operacion', abono.operacion) : '',
  ].join('');

  const deuda = abono.deudaAntes == null ? '' : `
    <div class="line"></div>
    <div class="bold">DEUDA TOTAL DEL CLIENTE</div>
    <table>
      ${fila('Antes', m(abono.deudaAntes))}
      ${fila('Ahora', m(abono.deudaDespues))}
    </table>`;

  return `<main class="ticket">
    ${buildCompanyHeaderHTML(cfg)}
    <div class="line"></div>
    <div class="center bold medium">RECIBO DE ABONO</div>
    <div class="line"></div>
    <table>${cab}</table>
    <div class="line"></div>
    <div class="bold">APLICADO A</div>
    ${aplicaciones}
    <div class="line"></div>
    <table>${pago}</table>
    <div class="line double"></div>
    <table>${fila('TOTAL ABONADO', m(abono.total), 'bold')}</table>
    ${deuda}
    <div class="line"></div>
    <div class="center small">Documento interno de cobranza.<br>No es comprobante de pago autorizado por SUNAT.</div>
    <div class="center small" style="margin-top:4px">Gracias por su pago</div>
    ${buildTicketFooterHTML()}
  </main>`;
}

/* Espejo de printSaleUnified: serie, servidor local o navegador — y en los dos
   primeros, si falla, ABRE la ventana igual. Antes el modo navegador (que es el
   valor por defecto) devolvía useFallback y no imprimía nada. */
async function printAbonoUnified(abono, userName = 'Cajero', cfg, toastFn) {
  const ticketCfg = cfg || getTicketCfg();
  const method = ticketCfg.printerMethod || 'browser';
  const abrirVentana = () =>
    openPrintWindow('Recibo de abono', buildAbonoHTML(abono, userName, ticketCfg), ticketCfg);

  if (method === 'serial') {
    try {
      if (!WebSerialDriver.isConnected) await WebSerialDriver.connectAuto(Number(ticketCfg.baudRate || 9600));
      await WebSerialDriver.print(buildEscPosAbono(abono, userName, ticketCfg));
      toastFn?.('Recibo enviado a la ticketera.');
      return true;
    } catch (e) {
      toastFn?.(`La ticketera falló (${e.message}). Se abre la ventana de impresión.`, 'warning');
      abrirVentana();
      return false;
    }
  }

  if (method === 'server') {
    try {
      if (ticketCfg.serverUrl) LocalServerDriver.setUrl(ticketCfg.serverUrl);
      await LocalServerDriver.print(buildEscPosAbono(abono, userName, ticketCfg));
      toastFn?.('Recibo enviado al servidor de impresión.');
      return true;
    } catch (e) {
      toastFn?.(`El servidor de impresión falló (${e.message}). Se abre la ventana.`, 'warning');
      abrirVentana();
      return false;
    }
  }

  abrirVentana();
  return true;
}

/** Ticket de TEXTO plano (estado de cuenta, constancias) por la misma pila
 *  de salida que los recibos: ticketera serie, servidor local o ventana.
 *  Devuelve el cfg resuelto para que el llamador arme la cabecera. */
function resolveTicketCfg(cfg) { return cfg || getTicketCfg(); }

async function printTextTicketUnified(titulo, texto, cfg, toastFn) {
  const ticketCfg = resolveTicketCfg(cfg);
  const method = ticketCfg.printerMethod || 'browser';
  const abrirVentana = () => openPrintWindow(
    titulo,
    `<pre style="font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:11px;line-height:1.5;margin:0;white-space:pre;">${String(texto).replace(/[<>&]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[ch]))}</pre>`,
    ticketCfg
  );
  const buffer = () => {
    const enc = new TextEncoder();
    // ESC @ (init) + texto sin tildes (CP437 básico) + avance + corte GS V 0
    const plano = String(texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return Uint8Array.from([0x1B, 0x40, ...enc.encode(plano + '\n\n\n\n'), 0x1D, 0x56, 0x00]);
  };
  if (method === 'serial') {
    try {
      if (!WebSerialDriver.isConnected) await WebSerialDriver.connectAuto(Number(ticketCfg.baudRate || 9600));
      await WebSerialDriver.print(buffer());
      toastFn?.('Ticket enviado a la ticketera.');
      return true;
    } catch (e) { toastFn?.(`La ticketera falló (${e.message}). Se abre la ventana.`, 'warning'); abrirVentana(); return false; }
  }
  if (method === 'server') {
    try {
      if (ticketCfg.serverUrl) LocalServerDriver.setUrl(ticketCfg.serverUrl);
      await LocalServerDriver.print(buffer());
      toastFn?.('Ticket enviado al servidor de impresión.');
      return true;
    } catch (e) { toastFn?.(`El servidor de impresión falló (${e.message}). Se abre la ventana.`, 'warning'); abrirVentana(); return false; }
  }
  abrirVentana();
  return true;
}

async function printSaleUnified(sale, userName = 'Cajero', cfg, toastFn) {
  const ticketCfg = cfg || getTicketCfg();
  const method = ticketCfg.printerMethod || 'browser';

  if (method === 'serial') {
    try {
      if (!WebSerialDriver.isConnected) {
        await WebSerialDriver.connectAuto(Number(ticketCfg.baudRate || 9600));
      }
      const buf = buildEscPosTicket(sale, userName, ticketCfg);
      await WebSerialDriver.print(buf);
      toastFn?.('✓ Ticket enviado a ticketera (USB/Serial)');
      return true;
    } catch (e) {
      toastFn?.(`⚠ ESC/POS falló: ${e.message}. Abriendo navegador...`, 'warning');
      printSaleTicket(sale, userName, ticketCfg);
      return false;
    }
  }

  if (method === 'server') {
    try {
      if (ticketCfg.serverUrl) LocalServerDriver.setUrl(ticketCfg.serverUrl);
      const buf = buildEscPosTicket(sale, userName, ticketCfg);
      await LocalServerDriver.print(buf);
      toastFn?.('✓ Ticket enviado al servidor de impresión');
      return true;
    } catch (e) {
      toastFn?.(`⚠ Servidor de impresión falló: ${e.message}. Abriendo navegador...`, 'warning');
      printSaleTicket(sale, userName, ticketCfg);
      return false;
    }
  }

  // browser (default)
  printSaleTicket(sale, userName, ticketCfg);
  _logPrint(sale, 'browser');
  return true;
}

/* ── Log de impresión al backend (trazabilidad) ── */
async function _logPrint(sale, method) {
  try {
    await apiFetch('/printer/log', {
      method: 'POST',
      body: JSON.stringify({
        sale_id:         sale.id,
        document_number: sale.number,
        document_type:   sale.documentType,
        printer_method:  method,
        status:          'sent',
      }),
    });
  } catch { /* no bloquear si falla el log */ }
}


function printCashCloseReport(session, sales, counted, userName = 'Usuario') {
  const cfg = getTicketCfg();
  const sessionSales = sales.filter(s => s.cashSessionId === session.id);
  const totalVendido = sessionSales.reduce((a,b)=>a+Number(b.total||0),0);
  const METHODS = ['efectivo','yape','plin','tarjeta','transferencia'];
  const concil = METHODS.map(method => {
    const ventasMethod = sessionSales.filter(s => s.paymentMethod === method || (Array.isArray(s.payments) && s.payments.some(p=>p.method===method)));
    const expected = ventasMethod.reduce((a,b)=>a+Number(b.total||0),0) + (method==='efectivo' ? Number(session.openingAmount||0) : 0);
    const cnt = Number(counted[method]||0);
    return { method, expected, counted:cnt, diff:cnt-expected };
  });
  const totalEsperado = concil.reduce((a,b)=>a+b.expected,0);
  const totalContado  = concil.reduce((a,b)=>a+b.counted,0);
  const diffTotal     = totalContado - totalEsperado;

  const rows = concil.map(r=>`
    <tr>
      <td>${labelPago(r.method)}</td>
      <td class="right">${money(r.expected)}</td>
      <td class="right">${money(r.counted)}</td>
      <td class="right bold" style="color:${Math.abs(r.diff)<=0.05?'#166534':r.diff>0?'#1e40af':'#991b1b'}">${r.diff>0?'+':''}${money(r.diff)}</td>
    </tr>`).join('');

  const html = `<main class="ticket">
    <div class="center">
      <div class="big">${htmlEscape(cfg.nombreComercial)}</div>
      <div class="medium">REPORTE DE CIERRE DE CAJA</div>
      <div class="small">RUC ${htmlEscape(cfg.ruc)} | Estab. ${htmlEscape(cfg.establecimiento||'0001')}</div>
    </div>
    <hr class="line">
    <table>
      <tr><td>Caja</td><td class="right bold">${htmlEscape(session.code||'—')}</td></tr>
      <tr><td>Turno</td><td class="right">${htmlEscape(session.shift||'—')}</td></tr>
      <tr><td>Apertura</td><td class="right">${htmlEscape(session.openedAt||'—')}</td></tr>
      <tr><td>Cierre</td><td class="right">${new Date().toLocaleString('es-PE',{dateStyle:'short',timeStyle:'short'})}</td></tr>
      <tr><td>Responsable</td><td class="right">${htmlEscape(userName)}</td></tr>
      <tr><td>Fondo inicial</td><td class="right">${money(session.openingAmount||0)}</td></tr>
    </table>
    <hr class="line">
    <table>
      <thead>
        <tr><th>Método</th><th class="right">Sistema</th><th class="right">Contado</th><th class="right">Dif.</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <hr class="line double">
    <table>
      <tr><td class="bold">Total esperado</td><td class="right bold">${money(totalEsperado)}</td></tr>
      <tr><td class="bold">Total contado</td><td class="right bold">${money(totalContado)}</td></tr>
      <tr><td class="big">DIFERENCIA</td><td class="right big" style="color:${Math.abs(diffTotal)<=0.05?'#166534':'#991b1b'}">${diffTotal>=0?'+':''}${money(diffTotal)}</td></tr>
    </table>
    <hr class="line">
    <table>
      <tr><td>Ventas del turno</td><td class="right">${sessionSales.length}</td></tr>
      <tr><td>Total vendido</td><td class="right bold">${money(totalVendido)}</td></tr>
    </table>
    <hr class="line">
    <div class="small">
      <div>Firma cajero: _______________________</div><br>
      <div>${_showPharma ? 'Firma supervisor/QF: ________________' : 'Firma supervisor: ________________'}</div>
    </div>
    <div class="no-print" style="margin:10px 0;text-align:center">
      <button onclick="window.print()" style="padding:7px 18px;font-size:12px;font-weight:700;border:2px solid #111;border-radius:6px;cursor:pointer;background:#111;color:#fff">🖨 Imprimir cierre</button>
    </div>
  </main>`;
  return openPrintWindow(`Cierre de caja ${session.code}`, html, cfg);
}

async function openCashClosureTicket(sessionId, toastFn) {
  if (!sessionId) {
    toastFn?.('No se encontró la sesión de caja para ver el ticket.', 'warning');
    return false;
  }
  try {
    const payload = await apiFetch(`/cash/${sessionId}/ticket`);
    const cfg = getTicketCfg();
    const title = payload?.ticket_number || payload?.session?.code || `Cierre ${sessionId}`;
    if (payload?.ticket_html) {
      openPrintWindow(title, payload.ticket_html, cfg);
      return true;
    }
    toastFn?.('No se encontró el formato de cierre para ticketera.', 'warning');
    return false;
  } catch (e) {
    toastFn?.(e.message || 'No se pudo abrir el ticket de cierre.', 'warning');
    return false;
  }
}

export {
  qrSvg,
  buildTicketHTML,
  buildCompanyHeaderHTML,
  buildTicketFooterHTML,
  buildQuoteTicketHTML,
  buildOrdenTicketHTML,
  buildQuoteA4HTML,
  publicQuoteUrl,
  publicSaleUrl,
  openA4PrintWindow,
  buildEstadoCuentaHTML,
  openPrintWindow,
  printSaleTicket,
  printAbonoUnified,
  resolveTicketCfg,
  printTextTicketUnified,
  printSaleUnified,
  _logPrint,
  printCashCloseReport,
  openCashClosureTicket,
};
