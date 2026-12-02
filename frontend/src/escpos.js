import { DEFAULT_PRINTER_URL } from './core/printerDefaults.js';
import { isNotaVenta } from './core/docTypes.js';

/**
 * PJG Farma v63 — Módulo ESC/POS para ticketeras térmicas
 * Soporta:
 *   1. Web Serial API (USB/serial nativo en Chrome/Edge)
 *   2. Servidor de impresión local (localhost:9100 raw socket via fetch)
 *   3. window.print() (fallback universal)
 *
 * Comprobantes según normativa peruana:
 *   - Boleta de Venta (tipo 03) — R.S. 007-99/SUNAT, R.S. 097-2012/SUNAT
 *   - Factura Electrónica (tipo 01)
 *   - Nota de Venta (interna)
 *
 * ESC/POS básico compatible con Epson TM-T20, Bixolon SRP-330,
 * POS-80, genéricos chinos 80mm, Citizen CT-S310, etc.
 */

/* ── Constantes ESC/POS ── */
const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export const ESCPOS = {
  INIT: [ESC, 0x40],
  BOLD_ON: [ESC, 0x45, 0x01],
  BOLD_OFF: [ESC, 0x45, 0x00],
  CENTER: [ESC, 0x61, 0x01],
  LEFT: [ESC, 0x61, 0x00],
  RIGHT: [ESC, 0x61, 0x02],
  DOUBLE_HEIGHT: [ESC, 0x21, 0x10],
  DOUBLE_BOTH: [ESC, 0x21, 0x30],
  NORMAL_SIZE: [ESC, 0x21, 0x00],
  // Fuente A (normal, 12×24) y B (condensada, 9×17). La B es lo más pequeño
  // que imprime una ticketera: se usa para el pie de la etiqueta de posología.
  FONT_A: [ESC, 0x4d, 0x00],
  FONT_B: [ESC, 0x4d, 0x01],
  CUT: [GS, 0x56, 0x42, 0x00], // partial cut
  FULL_CUT: [GS, 0x56, 0x00],
  FEED_3: [ESC, 0x64, 0x03],
  FEED_5: [ESC, 0x64, 0x05],
  LINE: [0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d], // --------
};

/* ── Codificación CP437 / CP850 (latin) ──
   La mayoría de ticketeras genéricas aceptan CP850.
   Caracteres especiales del español mapeados manualmente. */
function encodeLatinCP850(str) {
  const cp850Map = {
    á: 0xa0,
    é: 0x82,
    í: 0xa1,
    ó: 0xa2,
    ú: 0xa3,
    Á: 0xb5,
    É: 0x90,
    Í: 0xd6,
    Ó: 0xe0,
    Ú: 0xe9,
    ñ: 0xa4,
    Ñ: 0xa5,
    ü: 0x81,
    Ü: 0x9a,
    "¿": 0xa8,
    "¡": 0xad,
    "°": 0xf8,
    S: 0x53,
    "/": 0x2f,
    "–": 0x2d,
    "—": 0x2d,
    "\u2013": 0x2d,
    "\u2014": 0x2d,
    // Fracciones y punto medio de la etiqueta de posolog\u00eda (\u00ab\u00bd pastilla\u00bb,
    // \u00abBotica \u00b7 26/08/2026\u00bb). Sin estos, el byte crudo cae en la zona de
    // dibujo de cajas de CP850 y sale un garabato en vez del glifo.
    "\u00bd": 0xab,
    "\u00bc": 0xac,
    "\u00b7": 0xfa,
    "\u00aa": 0xa6,
    "\u00ba": 0xa7,
    // CP850 no tiene \u00be: se deletrea en ASCII (valor de tipo secuencia).
    "\u00be": [0x33, 0x2f, 0x34],
  };
  const bytes = [];
  for (const ch of str) {
    if (cp850Map[ch] !== undefined) {
      // El mapa admite un byte o una secuencia de bytes (para los glifos sin
      // equivalente en CP850, que se escriben con varios caracteres ASCII).
      const mapped = cp850Map[ch];
      if (Array.isArray(mapped)) bytes.push(...mapped);
      else bytes.push(mapped);
    } else {
      const code = ch.charCodeAt(0);
      bytes.push(code < 256 ? code : 0x3f); // '?' fallback
    }
  }
  return new Uint8Array(bytes);
}

function textLine(text) {
  const bytes = encodeLatinCP850(text);
  const result = new Uint8Array(bytes.length + 1);
  result.set(bytes);
  result[bytes.length] = LF;
  return result;
}

function cmd(...args) {
  return new Uint8Array(args.flat());
}

/* ── Helpers de bajo nivel, compartidos ────────────────────────────────────
   Se exportan para que OTROS generadores térmicos (hoy core/posologia.js, la
   etiqueta de indicaciones de uso) hablen exactamente el mismo ESC/POS: la
   misma tabla CP850 con los acentos del castellano y el mismo ensamblado de
   buffer. Duplicar el encoder es cómo se separan dos impresiones que deberían
   salir iguales — el mismo motivo por el que existe core/docTypes.js. */

/** Una línea de texto CP850 + salto (idéntica a la del ticket de venta). */
export function escposLine(text) {
  return textLine(text);
}

/** Concatena secuencias de bytes de comando (ESCPOS.*) en un Uint8Array. */
export function escposCmd(...args) {
  return cmd(...args);
}

/** Une los tramos de un documento en el buffer final que va a la impresora. */
export function escposConcat(parts) {
  const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
  const buffer = new Uint8Array(totalLen);
  let offset = 0;
  parts.forEach((p) => {
    buffer.set(p, offset);
    offset += p.length;
  });
  return buffer;
}

/* ── Separador ── */
function separator(char = "-", cols = 42) {
  return textLine(char.repeat(cols));
}

/* ── Texto justificado a dos columnas (izq · der) ── */
function twoCol(left, right, cols = 42) {
  const l = String(left || "").slice(0, cols - right.length - 1);
  const r = String(right || "");
  const pad = cols - l.length - r.length;
  return textLine(l + " ".repeat(Math.max(1, pad)) + r);
}

/* ── Fecha legible Perú ── */
function fmtDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("T")[0].split("-");
  return `${d}/${m}/${y}`;
}

function nowTime() {
  return new Date().toLocaleTimeString("es-PE", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/* ── Money ── */
function money(v) {
  return `S/ ${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function customerDocumentType(customerDocument, docType) {
  const digits = String(customerDocument || "").replace(/\D/g, "");
  if (digits.length === 11) return "6";
  if (digits.length === 8) return "1";
  return docType === "factura" ? "6" : "1";
}

/**
 * Construye el buffer ESC/POS de un ticket de venta.
 * @param {object} sale   - objeto de venta normalizado del frontend
 * @param {string} cashier - nombre del cajero
 * @param {object} cfg    - config de ticketera (empresa activa)
 * @returns {Uint8Array}
 */
export function buildEscPosTicket(sale, cashier, cfg) {
  cfg = cfg || {};
  const cols =
    Number(cfg.anchoMM || 80) <= 58 ? 32 : Number(cfg.anchoMM) <= 72 ? 36 : 42;
  const igvPct = Number(cfg.igvPct || 18);
  const moneda = cfg.moneda || "PEN";

  const total = Number(sale.total || 0);
  const base = Number(sale.base || total / (1 + igvPct / 100));
  const igv = Number(sale.igv || total - base);
  const change = Number(sale.change || 0);

  const docType = sale.documentType || "boleta";
  const esFactura = docType === "factura";
  // Criterio ÚNICO de nota de venta (core/docTypes.js), el mismo que usa
  // buildTicketHTML en core/shared.jsx. La nota de venta es documento INTERNO:
  // sin IGV, sin V.Unit, sin QR ni textos fiscales.
  const esNota = isNotaVenta(docType);
  const customerDocType = customerDocumentType(sale.customerDocument, docType);
  const showCustomerSection =
    !esNota &&
    (docType === "factura" ||
      sale.customerDocument ||
      sale.customerName ||
      sale.customer);

  const numComp = formatComprobanteSerie(docType, sale.number, cfg);
  const tipoDoc =
    docType === "factura"
      ? "FACTURA ELECTRONICA"
      : esNota
        ? "NOTA DE VENTA"
        : docType === "nota_credito"
          ? "NOTA DE CREDITO ELECTRONICA"
          : docType === "nota_debito"
            ? "NOTA DE DEBITO ELECTRONICA"
            : docType === "guia_remision"
              ? "GUIA DE REMISION ELECTRONICA"
              : "BOLETA DE VENTA ELECTRONICA";

  const parts = [];
  const p = (...bytes) => parts.push(cmd(...bytes));
  const t = (text) => parts.push(textLine(text));
  const sep = (ch) => parts.push(separator(ch, cols));
  const two = (l, r) => parts.push(twoCol(l, r, cols));

  // INIT
  p(ESCPOS.INIT);

  // ── Cabecera emisor ──
  p(ESCPOS.CENTER);
  p(ESCPOS.DOUBLE_BOTH);
  t(truncate(cfg.nombreComercial || "MI TIENDA", 20));
  p(ESCPOS.NORMAL_SIZE);
  p(ESCPOS.BOLD_ON);
  t(truncate(cfg.razonSocial || "", cols));
  p(ESCPOS.BOLD_OFF);
  // La nota de venta no es comprobante SUNAT: no lleva el RUC del emisor.
  if (!esNota) t(`RUC ${cfg.ruc || "00000000000"}`);
  t(truncate(cfg.direccion || "", cols));
  if (cfg.telefono) t(`Tel: ${cfg.telefono}`);
  if (cfg.email) t(cfg.email);

  sep("-");

  // ── Tipo y número de comprobante ──
  p(ESCPOS.CENTER, ESCPOS.BOLD_ON);
  t(tipoDoc);
  p(ESCPOS.DOUBLE_HEIGHT);
  t(numComp);
  p(ESCPOS.NORMAL_SIZE, ESCPOS.BOLD_OFF);

  sep("-");

  // ── Datos de emisión ──
  p(ESCPOS.LEFT);
  two("Fecha", fmtDate(sale.date));
  two("Hora", nowTime());
  two("Cajero", truncate(cashier || "Cajero", 20));
  if (sale.cashSessionCode) two("Caja", sale.cashSessionCode);
  two("Moneda", moneda);

  // ── Datos del cliente (obligatorio factura) ──
  if (showCustomerSection) {
    sep("-");
    p(ESCPOS.BOLD_ON);
    t(customerDocType === "6" ? "DATOS DEL CLIENTE" : "CLIENTE");
    p(ESCPOS.BOLD_OFF);
    two(
      customerDocType === "6" ? "Razon social" : "Cliente",
      truncate(sale.customer || sale.customerName || "Cliente varios", 20),
    );
    if (sale.customerDocument) {
      two(customerDocType === "6" ? "RUC" : "DNI/CE", sale.customerDocument);
    }
    if (customerDocType === "6" && sale.customerAddress) {
      two("Direccion", truncate(sale.customerAddress, cols - 12));
    }
  }

  sep("=");

  // ── Ítems ──
  p(ESCPOS.BOLD_ON);
  t(
    esNota
      ? // Nota de venta: Descripcion | Cant | Importe (precio real, ya con IGV)
        padRight("Descripcion", cols - 15) +
          padLeft("Cant", 6) +
          padLeft("Importe", 9)
      : padRight("Descripcion", cols - 14) +
          padLeft("V.Unit", 7) +
          padLeft("Total", 7),
  );
  p(ESCPOS.BOLD_OFF);
  sep("-");

  const items = sale.items || [];
  items.forEach((item) => {
    const nombre = truncate(item.product || item.name || "-", cols);
    t(nombre);
    const loteRS = `Lote:${truncate(item.lot || "-", 12)} RS:${truncate(item.sanitaryRegistry || "-", 10)}`;
    t(loteRS);
    const qty = Number(item.qty || 0);
    const uPrice = Number(item.unitPrice || item.unit_price || 0);
    const gross = Number(item.grossTotal ?? item.gross_total ?? qty * uPrice);
    const discount = Number(item.discountAmount ?? item.discount_amount ?? 0);
    const subTotal = Number(item.total ?? Math.max(0, gross - discount));
    two(
      esNota
        ? `  ${qty} ${item.unit || "UND"}`
        : `  ${qty} ${item.unit || "UND"} x ${money(uPrice)}`,
      money(subTotal),
    );
    if (discount > 0) two("  Descuento", "-" + money(discount));
  });

  sep("=");

  // ── Totales ──
  const discountTotal = Number(sale.discount || sale.discount_total || 0);
  if (discountTotal > 0) two("Descuentos/promos", "-" + money(discountTotal));
  // La nota de venta NO desglosa IGV ni imprime "Total sin IGV": solo el TOTAL.
  if (!esNota) {
    two(`Op. gravada (${igvPct}%)`, money(base));
    two(`IGV (${igvPct}%)`, money(igv));
  }
  p(ESCPOS.BOLD_ON, ESCPOS.DOUBLE_HEIGHT);
  two(`TOTAL ${moneda}`, money(total));
  p(ESCPOS.NORMAL_SIZE, ESCPOS.BOLD_OFF);

  // ── Pagos ──
  const payments = Array.isArray(sale.payments)
    ? sale.payments
    : [{ method: sale.paymentMethod || "efectivo", amount: total }];
  sep("-");
  p(ESCPOS.BOLD_ON);
  t("FORMA DE PAGO:");
  p(ESCPOS.BOLD_OFF);
  payments.forEach((pay) => {
    two(labelPago(pay.method), money(pay.amount));
  });
  if (change > 0) {
    p(ESCPOS.BOLD_ON);
    two("Vuelto:", money(change));
    p(ESCPOS.BOLD_OFF);
  }

  sep("-");

  // ── Representación impresa (R.S. 097-2012/SUNAT) ──
  // La nota de venta NO es comprobante electrónico: sin textos fiscales,
  // sin "Consulte en sunat.gob.pe" y sin cadena QR/hash.
  if (!esNota) {
    p(ESCPOS.CENTER);
    t("Representacion impresa del");
    t("comprobante electronico");
    t("R.S. 097-2012/SUNAT");
    t("Consulte en: sunat.gob.pe");

    // QR data string (para que el cajero pueda validar manualmente)
    const codDoc =
      docType === "factura"
        ? "01"
        : docType === "boleta"
          ? "03"
          : docType === "nota_credito"
            ? "07"
            : docType === "nota_debito"
              ? "08"
              : docType === "guia_remision"
                ? "09"
                : "00";
    const [serie, correl] = numComp.split("-");
    const qrStr = `${cfg.ruc}|${codDoc}|${serie}|${correl}|${igv.toFixed(2)}|${total.toFixed(2)}|${sale.date || ""}|${customerDocType}|${sale.customerDocument || "-"}`;
    // QR como texto (las ticketeras genéricas no siempre tienen módulo QR nativo)
    sep("-");
    t("Hash SUNAT:");
    // Dividir el QR en líneas de cols chars
    for (let i = 0; i < qrStr.length; i += cols) {
      t(qrStr.slice(i, i + cols));
    }

    sep("-");
  }

  // ── Pie ──
  if (cfg.pieLinea1) {
    p(ESCPOS.CENTER);
    t(truncate(cfg.pieLinea1, cols));
  }
  if (cfg.pieLinea2) t(truncate(cfg.pieLinea2, cols));
  if (cfg.pieLinea3) t(truncate(cfg.pieLinea3, cols));

  // ── QF Responsable DIGEMID ──
  if (cfg.qfResponsable) {
    sep("-");
    p(ESCPOS.CENTER);
    t("Q.F. Responsable:");
    t(truncate(cfg.qfResponsable, cols));
    if (cfg.cmpQf) t(`CMP: ${cfg.cmpQf}`);
  }

  // Feed + corte
  p(ESCPOS.FEED_5);
  p(ESCPOS.CUT);

  // Combinar todo
  const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
  const buffer = new Uint8Array(totalLen);
  let offset = 0;
  parts.forEach((p) => {
    buffer.set(p, offset);
    offset += p.length;
  });
  return buffer;
}

/* ── Helpers de formato ── */
function truncate(str, max) {
  return String(str || "").slice(0, max);
}
function padRight(str, n) {
  return String(str || "")
    .slice(0, n)
    .padEnd(n);
}
function padLeft(str, n) {
  return String(str || "")
    .slice(0, n)
    .padStart(n);
}

function formatComprobanteSerie(docType, number, cfg) {
  if (/^[A-Z0-9]{4}-\d+$/.test(String(number || ""))) return number;
  const serie =
    docType === "factura"
      ? cfg.serieFactura || "F001"
      : isNotaVenta(docType)
        ? cfg.serieNotaVenta || "NV01"
        : docType === "nota_credito"
          ? cfg.serieNotaCredito || cfg.serieNC || "BC01"
          : docType === "nota_debito"
            ? cfg.serieNotaDebito || cfg.serieND || "BD01"
            : docType === "guia_remision"
              ? cfg.serieGuiaRemision || cfg.serieGuia || "T001"
              : cfg.serieBoleta || "B001";
  const corr = String(number || 1).padStart(7, "0");
  return `${serie}-${corr}`;
}

function labelPago(method) {
  const map = {
    efectivo: "Efectivo",
    yape: "Yape QR",
    plin: "Plin QR",
    tarjeta: "Tarjeta POS",
    transferencia: "Transferencia",
    mixto: "Pago mixto",
  };
  return map[String(method || "").toLowerCase()] || method || "-";
}

/* ═══════════════════════════════════════════════════
   DRIVERS DE IMPRESIÓN
═══════════════════════════════════════════════════ */

/**
 * Driver 1: Web Serial API (Chrome 89+, Edge 89+)
 * Conecta directo al puerto USB/serial de la ticketera.
 */
export const WebSerialDriver = {
  _port: null,
  _writer: null,

  isAvailable() {
    return typeof navigator !== "undefined" && "serial" in navigator;
  },

  async connect(baudRate = 9600) {
    if (!this.isAvailable())
      throw new Error("Web Serial API no disponible en este navegador.");
    if (this._port) return true; // ya conectado
    try {
      this._port = await navigator.serial.requestPort();
      await this._port.open({ baudRate });
      return true;
    } catch (e) {
      this._port = null;
      throw new Error(`No se pudo conectar: ${e.message}`);
    }
  },

  async connectAuto(baudRate = 9600) {
    if (!this.isAvailable()) throw new Error("Web Serial API no disponible.");
    try {
      const ports = await navigator.serial.getPorts();
      if (ports.length === 0) return await this.connect(baudRate);
      this._port = ports[0];
      await this._port.open({ baudRate });
      return true;
    } catch {
      return await this.connect(baudRate);
    }
  },

  async print(buffer) {
    if (!this._port)
      throw new Error("Ticketera no conectada. Conecta primero.");
    const writer = this._port.writable.getWriter();
    try {
      await writer.write(buffer);
    } finally {
      writer.releaseLock();
    }
  },

  async disconnect() {
    try {
      if (this._port) await this._port.close();
    } catch {}
    this._port = null;
    this._writer = null;
  },

  get isConnected() {
    return !!this._port;
  },
};

/**
 * Driver 2: Servidor de impresión local (PrintNode, CUPS, o script simple)
 * El servidor local escucha en localhost:9100 y reenvía el buffer ESC/POS
 * a la impresora. Compatible con PrintNode Agent, QZ Tray, o un script Python simple.
 *
 * Script Python simple de ejemplo (guardar como print_server.py):
 *   import socket, sys
 *   s = socket.socket(); s.bind(('127.0.0.1', 9100)); s.listen(1)
 *   while True:
 *     conn, _ = s.accept()
 *     with open('/dev/usb/lp0','wb') as f: f.write(conn.recv(65536))
 *     conn.close()
 */
export const LocalServerDriver = {
  _url: DEFAULT_PRINTER_URL,

  setUrl(url) {
    this._url = url;
  },

  async print(buffer) {
    const resp = await fetch(this._url, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: buffer,
    });
    if (!resp.ok)
      throw new Error(`Error del servidor de impresión: ${resp.status}`);
    return true;
  },

  async testConnection() {
    try {
      const resp = await fetch(this._url.replace("/print", "/status"), {
        method: "GET",
      });
      return resp.ok;
    } catch {
      return false;
    }
  },
};

/**
 * Driver 3: window.print() — Fallback universal
 * Abre ventana con HTML optimizado para 80mm y lanza el diálogo de impresión.
 * Compatible con cualquier navegador y OS. Requiere que el usuario configure
 * la impresora predeterminada a la ticketera.
 */
export const WindowPrintDriver = {
  print(htmlContent, title = "Ticket") {
    const w = window.open("", "_blank", "width=360,height=700");
    if (!w) {
      // Sin window.alert (regla del design system): devolver false alcanza —
      // quien llama sabe que el driver es WindowPrint y traduce el fallo con
      // printerFailureNotice(). El motivo técnico nunca se le muestra al cajero.
      return false;
    }
    w.document.write(htmlContent);
    w.document.close();
    setTimeout(() => {
      w.print();
    }, 400);
    return true;
  },
};

/* ══ EL FALLO DE IMPRESIÓN, EN CRISTIANO ═══════════════════════════════════
   printTicket() devuelve { ok:false, method, error }. El `error` es del driver
   («Failed to open serial port: NetworkError», «ERR_CONNECTION_REFUSED») y NO
   se le muestra jamás al cajero: no le dice qué hacer y lo asusta.

   Lo que sí sirve es QUÉ driver falló, porque cada uno tiene un arreglo
   distinto en el mostrador. `printerFailureNotice` traduce eso a la frase y el
   consejo que el cajero puede ejecutar sin llamar a nadie.

   Los nombres de driver son los que usa el POS: WebSerial · LocalServer ·
   WindowPrint. Cualquier otro cae en un mensaje genérico honesto.           */
export const PRINTER_DRIVERS = {
  WebSerial: {
    equipo: "impresora USB / serie",
    motivo: "La impresora no contestó.",
    consejo: "Enciéndela, revisa el papel y el cable.",
  },
  LocalServer: {
    equipo: "impresora de red / ayudante de impresión",
    motivo: "El programa de impresión de esta PC está cerrado.",
    consejo: "Ábrelo desde el escritorio y reintenta.",
  },
  WindowPrint: {
    equipo: "ticket por navegador",
    motivo: "El navegador bloqueó la ventana del ticket.",
    consejo: "Permite las ventanas emergentes de esta página.",
  },
};

/** Nombre de driver a partir del printerMethod de la configuración. */
export function printerDriverName(printerMethod) {
  if (printerMethod === "serial") return "WebSerial";
  if (printerMethod === "server") return "LocalServer";
  return "WindowPrint";
}

export function printerFailureNotice(driver) {
  return (
    PRINTER_DRIVERS[driver] || {
      equipo: "impresora",
      motivo: "La impresora no respondió.",
      consejo: "Revisa que esté encendida y conectada.",
    }
  );
}

/**
 * printTicket — función unificada que intenta los drivers en orden:
 * 1. Web Serial si está disponible y hay puerto guardado
 * 2. Servidor local si está configurado
 * 3. window.print() como fallback
 */
export async function printTicket(sale, cashier, cfg) {
  const method = cfg.printerMethod || "browser"; // 'serial' | 'server' | 'browser'

  try {
    if (method === "serial" && WebSerialDriver.isAvailable()) {
      if (!WebSerialDriver.isConnected) {
        await WebSerialDriver.connectAuto(Number(cfg.baudRate || 9600));
      }
      const buf = buildEscPosTicket(sale, cashier, cfg);
      await WebSerialDriver.print(buf);
      return { ok: true, method: "serial" };
    }

    if (method === "server") {
      if (cfg.serverUrl) LocalServerDriver.setUrl(cfg.serverUrl);
      const buf = buildEscPosTicket(sale, cashier, cfg);
      await LocalServerDriver.print(buf);
      return { ok: true, method: "server" };
    }

    // Fallback: browser print
    // fallback: manejado en main.jsx via printSaleTicket
    return { ok: true, method: "browser", useFallback: true };
  } catch (e) {
    return { ok: false, method, error: e.message };
  }
}

/* ── Recibo de ABONO ───────────────────────────────────────────────────────
   Documento INTERNO de cobranza, no un comprobante SUNAT — el pie lo dice.
   Usa los mismos helpers y el mismo ancho configurado que el ticket de venta
   (42 columnas en 80 mm, 36 en 72, 32 en 58). */
export function buildEscPosAbono(abono, cashier, cfg) {
  cfg = cfg || {};
  const cols =
    Number(cfg.anchoMM || 80) <= 58 ? 32 : Number(cfg.anchoMM) <= 72 ? 36 : 42;

  const parts = [];
  const line = (t) => parts.push(textLine(t));
  const sep = (ch) => parts.push(separator(ch, cols));
  const two = (l, r) => parts.push(twoCol(l, r, cols));
  const centrar = (t) => {
    const txt = String(t || "").slice(0, cols);
    const pad = Math.max(0, Math.floor((cols - txt.length) / 2));
    line(" ".repeat(pad) + txt);
  };
  const money = (n) => "S/ " + Number(n || 0).toFixed(2);

  parts.push(ESCPOS.INIT);
  parts.push(ESCPOS.ALIGN_CENTER, ESCPOS.BOLD_ON);
  centrar(cfg.nombreComercial || cfg.razonSocial || "");
  parts.push(ESCPOS.BOLD_OFF);
  if (cfg.razonSocial && cfg.razonSocial !== cfg.nombreComercial) centrar(cfg.razonSocial);
  if (cfg.ruc) centrar("RUC " + cfg.ruc);
  if (cfg.direccion) centrar(cfg.direccion);
  parts.push(ESCPOS.ALIGN_LEFT);
  line("");

  sep("-");
  parts.push(ESCPOS.ALIGN_CENTER, ESCPOS.BOLD_ON);
  centrar("RECIBO DE ABONO");
  if (abono.numero) centrar("N. " + abono.numero);
  parts.push(ESCPOS.BOLD_OFF, ESCPOS.ALIGN_LEFT);
  sep("-");

  two("Fecha", abono.fecha || "");
  if (cashier) two("Cajero", String(cashier).slice(0, cols - 10));
  if (abono.cliente) two("Cliente", String(abono.cliente).slice(0, cols - 11));
  if (abono.documentoCliente) two("Documento", abono.documentoCliente);
  sep("-");

  // Un abono general se reparte entre varios documentos: se listan todos, para
  // que el cliente vea a qué se aplicó cada sol.
  line("APLICADO A");
  for (const d of (abono.aplicaciones || [])) {
    line(String(d.comprobante || "").slice(0, cols));
    two("  Saldo anterior", money(d.saldoAntes));
    two("  Abono", money(d.monto));
    two("  Saldo actual", money(d.saldoDespues));
  }
  sep("-");

  two("Metodo", abono.metodo || "");
  if (abono.operacion) two("Operacion", abono.operacion);
  sep("-");
  parts.push(ESCPOS.BOLD_ON);
  two("TOTAL ABONADO", money(abono.total));
  parts.push(ESCPOS.BOLD_OFF);
  sep("-");

  if (abono.deudaAntes != null) {
    line("DEUDA TOTAL DEL CLIENTE");
    two("  Antes", money(abono.deudaAntes));
    two("  Ahora", money(abono.deudaDespues));
    sep("-");
  }

  line("");
  parts.push(ESCPOS.ALIGN_CENTER);
  centrar("Documento interno de cobranza.");
  centrar("No es comprobante de pago");
  centrar("autorizado por SUNAT.");
  line("");
  centrar("Gracias por su pago");
  parts.push(ESCPOS.ALIGN_LEFT);
  line("");
  line("");
  parts.push(ESCPOS.CUT);

  // Mismo ensamblado que buildEscPosTicket: concatenar los tramos en un buffer.
  const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
  const buffer = new Uint8Array(totalLen);
  let offset = 0;
  parts.forEach((p) => { buffer.set(p, offset); offset += p.length; });
  return buffer;
}

/* Misma selección de driver que printTicket: serie, servidor local o navegador. */
export async function printAbono(abono, cashier, cfg) {
  cfg = cfg || {};
  const method = cfg.printerMethod || "browser";
  try {
    if (method === "serial" && WebSerialDriver.isAvailable()) {
      if (!WebSerialDriver.isConnected) {
        await WebSerialDriver.connectAuto(Number(cfg.baudRate || 9600));
      }
      await WebSerialDriver.print(buildEscPosAbono(abono, cashier, cfg));
      return { ok: true, method: "serial" };
    }
    if (method === "server") {
      if (cfg.serverUrl) LocalServerDriver.setUrl(cfg.serverUrl);
      await LocalServerDriver.print(buildEscPosAbono(abono, cashier, cfg));
      return { ok: true, method: "server" };
    }
    return { ok: true, method: "browser", useFallback: true };
  } catch (e) {
    return { ok: false, method, error: e.message };
  }
}

/* ── Test de impresora (imprime línea de prueba) ── */
export async function testPrinter(cfg) {
  const buf = buildTestBuffer(cfg);
  const method = cfg.printerMethod || "browser";
  try {
    if (method === "serial" && WebSerialDriver.isAvailable()) {
      if (!WebSerialDriver.isConnected)
        await WebSerialDriver.connectAuto(Number(cfg.baudRate || 9600));
      await WebSerialDriver.print(buf);
      return { ok: true };
    }
    if (method === "server") {
      if (cfg.serverUrl) LocalServerDriver.setUrl(cfg.serverUrl);
      await LocalServerDriver.print(buf);
      return { ok: true };
    }
    return {
      ok: false,
      error: 'Usa "Ticket de prueba" para el modo navegador.',
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function buildTestBuffer(cfg) {
  const parts = [];
  const p = (...b) => parts.push(cmd(...b));
  const t = (text) => parts.push(textLine(text));
  p(ESCPOS.INIT, ESCPOS.CENTER, ESCPOS.BOLD_ON);
  t("*** PRUEBA DE IMPRESORA ***");
  p(ESCPOS.BOLD_OFF);
  t(`Ancho: ${cfg.anchoMM || 80}mm`);
  t(`Fecha: ${fmtDate(new Date().toISOString())}`);
  t(`Hora: ${nowTime()}`);
  t(`Empresa: ${cfg.nombreComercial || "MI TIENDA"}`);
  t(`RUC: ${cfg.ruc || "00000000000"}`);
  parts.push(separator("-", 42));
  t("Impresora operativa OK");
  p(ESCPOS.FEED_3, ESCPOS.CUT);
  const totalLen = parts.reduce((a, p) => a + p.length, 0);
  const buf = new Uint8Array(totalLen);
  let off = 0;
  parts.forEach((p) => {
    buf.set(p, off);
    off += p.length;
  });
  return buf;
}
