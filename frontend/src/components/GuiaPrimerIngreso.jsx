// ══════════════════════════════════════════════════════════════════════════
// Elección de guía del primer ingreso (y del botón de ayuda de la barra) y la
// misión de la guía rápida. Salieron de App.jsx (plan de rendimiento, entrada
// JS): se bajan al abrir la elección y se precalientan tras la vista de
// aterrizaje (núcleo perezoso del service worker), así que abren sin red.
// ══════════════════════════════════════════════════════════════════════════
import React from 'react';
import euleMascot from '../assets/eule-mascot.png';

const QUICK_GUIDE_MISSION = {
  id: "first-login-quick-guide",
  route: "catalog",
  level: "Guía rápida",
  title: "Producto, lote, venta y comprobante",
  subtitle:
    "Registra un producto, carga su lote, vende en caja y emite el comprobante.",
  meta: { onboardingChoiceMode: "quick" },
  customSteps: [
    {
      title: "Nombre comercial *",
      route: "catalog",
      action: "catalog_create",
      required: true,
      selector: 'input[placeholder="Ej. Amoxicilina 500mg"]',
      aliases: ["Nombre comercial"],
      help: "Primero crea la ficha del medicamento que se venderá.",
    },
    {
      title: "Principio activo *",
      route: "catalog",
      action: "catalog_create",
      required: true,
      selector: 'input[placeholder="Ej. Amoxicilina trihidrato"]',
      aliases: [
        "Compuesto químico / principio activo",
        "Principio activo",
        "Compuesto químico",
      ],
      help: "Permite encontrar el medicamento por su nombre genérico.",
    },
    {
      title: "Registro sanitario *",
      route: "catalog",
      required: true,
      selector: 'input[placeholder="EE-00000 / BE-00000"]',
      aliases: ["Registro sanitario"],
      help: "Dato obligatorio para vender con control sanitario. Formato EE-00000 o BE-00000.",
    },
    {
      title: "Lote inicial *",
      route: "catalog",
      required: true,
      aliases: ["Lote inicial", "Lote"],
      help: "Registra el número de lote del stock disponible. Ejemplo: L-2026-001.",
    },
    {
      title: "Stock inicial *",
      route: "catalog",
      required: true,
      aliases: ["Stock inicial"],
      help: "Cantidad de unidades disponibles para empezar a vender.",
    },
    {
      title: "Precio de venta *",
      route: "catalog",
      required: true,
      aliases: ["Precio unitario", "Precio de venta", "Precio"],
      help: "Precio que verá el cajero en el punto de venta.",
    },
    {
      title: "Guardar producto",
      route: "catalog",
      action: "catalog_save",
      aliases: ["Guardar producto", "Guardar cambios"],
      help: "Guarda el producto para que esté disponible en el Punto de Venta. El asistente lo hará automáticamente.",
    },
    {
      title: "Buscar medicamento",
      route: "pos",
      selector: 'input[placeholder*="Buscar medicamento"]',
      aliases: ["Buscar medicamento"],
      help: "En Venta, busca el producto o escanea el código de barras.",
    },
    {
      title: "Agregar al carrito",
      route: "pos",
      aliases: ["Agregar", "Carrito"],
      help: "Agrega el producto con lote y stock disponible.",
    },
    {
      title: "Tipo de comprobante",
      route: "pos",
      aliases: ["Tipo de comprobante", "Comprobante"],
      help: "Elige boleta o factura según corresponda.",
    },
    {
      title: "Cobrar y emitir comprobante",
      route: "pos",
      aliases: ["Cobrar", "Emitir", "Ticket"],
      help: "Registra la venta, actualiza el stock e imprime o muestra el comprobante.",
    },
  ],
};

function FirstLoginGuideChoice({
  open,
  onSelect,
  onClose,
  fromTopbar = false,
  vertical = null,
}) {
  if (!open) return null;
  const options = [
    {
      id: "quick",
      title: "Guía rápida",
      tag: "Para empezar hoy",
      description: "Producto, lote, stock, punto de venta y comprobante.",
      steps: [
        "Registrar producto",
        "Cargar lote y stock",
        "Vender y emitir comprobante",
      ],
    },
    {
      id: "complete",
      title: "Guía completa",
      tag: "Control completo",
      description:
        "Compra, ingreso al almacén, revisión de stock, mostrador opcional y venta.",
      steps: ["Compra", "Ingreso a almacén", "Mostrador y venta"],
    },
    {
      id: "all",
      title: "Misiones",
      tag: "Recorrido por módulos",
      description:
        "Todos los módulos del sistema con tu asistente, paso a paso y a tu ritmo.",
      steps: [
        "Productos y catálogo",
        "Caja y ventas",
        "Compras, reportes y configuración",
      ],
    },
  ];
  return (
    <div
      className="eule-guide-choice-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Elegir guía"
    >
      <section className="eule-guide-choice-modal">
        <button
          type="button"
          className="eule-guide-choice-close"
          onClick={onClose}
        >
          ×
        </button>
        <header className="eule-guide-choice-head">
          {vertical?.assistant?.emoji
            ? <span style={{ fontSize: 44, lineHeight: 1 }} role="img" aria-label="Mascota asistente">{vertical.assistant.emoji}</span>
            : <img src={euleMascot} alt="Mascota asistente" />}
          <div>
            <span className="eyebrow">
              {fromTopbar ? "Centro de aprendizaje" : "Primer ingreso"}
            </span>
            <h2>
              {fromTopbar
                ? "¿Qué guía quieres abrir?"
                : `¿Cómo quieres aprender a usar ${vertical?.branding?.appName || "PJG Farma"}?`}
            </h2>
            <p>
              {fromTopbar
                ? "Elige el modo de aprendizaje que prefieras."
                : "Tu elección se guardará en el sistema para no depender solo del navegador."}
            </p>
          </div>
        </header>
        <div className="eule-guide-choice-grid">
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`eule-guide-choice-card ${option.id === "quick" ? "recommended" : ""}`}
              onClick={() => onSelect(option.id)}
            >
              <span className="eule-guide-choice-tag">{option.tag}</span>
              <strong>{option.title}</strong>
              <p>{option.description}</p>
              <ol>
                {option.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <span className="eule-guide-choice-action">Abrir esta guía</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

export { QUICK_GUIDE_MISSION, FirstLoginGuideChoice };
