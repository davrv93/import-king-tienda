import '../styles/vistas/tutorials.css';
import * as Shared from "../core/shared.jsx";
import { getTutorialPhase, FULL_ONBOARDING_STEPS, ONBOARDING_STORIES, ONBOARDING_INSTRUCTIONS, ONBOARDING_TOUR_FIELDS, TUTORIAL_LIBRARY } from '../core/tutoriales.js';
import { navigateTo } from '../core/router.js';
const {
  React,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  NAV_IDS,
  NAV_ITEMS,
  PURCHASE_VIEW_TABS,
  SALES_VIEW_TABS,
  asArray,
  cartLineKey,
  fmtDate,
  IGV,
  intFmt,
  money,
  promoRewardLabel,
  promoScopeLabel,
  today,
  Badge,
  Button,
  DataTable,
  Drawer,
  Field,
  Kpi,
  Modal,
  SearchableSelect,
  ToastContainer,
  UxFlowGuide,
  UxQuickFilters,
  UxTabGroups,
  useToast,
  euleMascot,
  loadCompanies,
  loadActiveCompanyId,
  getActiveCompany,
  getTicketCfgFromCompany,
  readCertMetadata,
  getStoredAuth,
  setStoredAuth,
  computeEffectiveStock,
  normalizeProductRow,
  normalizeProductRows,
  productToApiPayload,
  normalizeSalePayload,
  apiFetch,
  downloadApiFile,
  splitTax,
  normalizeInventoryPayload,
  normalizeSalesAdvancedPayload,
  compactCode,
  currentDateTime,
  htmlEscape,
  getTicketCfg,
  setTicketCfg,
  ticketCSS,
  formatComprobante,
  tipoComprobante,
  codigoTipoDoc,
  labelPago,
  safeStableJson,
  usePersistentState,
  useHashRoute,
  Breadcrumbs,
  CashStatusTicker,
  CompanySwitcher,
  TopbarMoreMenu,
  AppShell,
  API_BASE,
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_SECRET,
  FULL_ONBOARDING_KEY,
  POS_LAYOUT_KEY,
  POS_BESTSELLERS_CONFIG_KEY,
  POS_BESTSELLERS_DEFAULT_CONFIG,
  POS_PROMO_CONTEXT_DEFAULT,
  COMPANIES_KEY,
  ACTIVE_COMPANY_KEY,
  COMPANY_TEMPLATE,
  COMPANY_DEMO,
  DEMO_USERS,
  AUTH_STORAGE_KEY,
  inflightApiGetRequests,
  DOC_SERIES_TYPES,
  posDocTypeToSeriesType,
  seriesPreview,
  seriesMatchesDoc,
  TICKET_CFG_KEY,
  DEFAULT_TICKET_CFG,
  DIGEMID_ALERTS_INITIAL,
  PURCHASES_INITIAL,
  SALES_RUNTIME_SEED,
  DELIVERY_STATUSES,
  productSelectLabel,
  productSelectMeta,
  providerSelectLabel,
  providerSelectMeta,
  poSelectLabel,
  poSelectMeta,
  BOTTOM_NAV,
} = Shared;

function buildOperationalTutorialMission(
  tutorial,
  mode = "full",
  phaseIndex = 0,
) {
  const phases =
    mode === "phase"
      ? [getTutorialPhase(tutorial, phaseIndex)]
      : asArray(tutorial?.phases);
  const customSteps = [];
  phases.forEach((phase, idx) => {
    if (!phase) return;
    customSteps.push({
      title: phase.title || `Paso ${idx + 1}`,
      route: phase.route,
      help:
        phase.userAction ||
        phase.objective ||
        "Sigue este paso en la pantalla real del sistema.",
      example: phase.objective,
      validation:
        "Antes de avanzar, confirma que los campos obligatorios estén completos y que el sistema no muestre alertas.",
      action: phase.action,
      aliases: phase.aliases,
      selector: phase.selector,
      required: phase.required,
    });
    asArray(phase.fields).forEach((f) =>
      customSteps.push({
        title: f.label,
        route: phase.route,
        help: `${phase.title}: ${f.validation}`,
        example: f.example,
        validation: f.validation,
      }),
    );
  });
  return {
    id: `guided-${tutorial?.id || "tutorial"}-${mode}-${phaseIndex}`,
    level: "Tutorial operativo",
    title: tutorial?.title || "Tutorial guiado",
    subtitle: tutorial?.subtitle || "Recorrido guiado sobre la app real.",
    route: customSteps[0]?.route || tutorial?.phases?.[0]?.route || "pos",
    customSteps,
  };
}

function TutorialsView({ setView, onStartTour, onOpenGuideChoice }) {
  const [tutorialId, setTutorialId] = usePersistentState(
    "eule_guided_tutorial_selected_v1",
    "operacion-diaria",
  );
  const tutorial =
    asArray(TUTORIAL_LIBRARY).find((t) => t.id === tutorialId) ||
    TUTORIAL_LIBRARY[0];
  const phases = asArray(tutorial?.phases);

  const startTour = (mode = "full", phaseIndex = 0) => {
    const mission = buildOperationalTutorialMission(tutorial, mode, phaseIndex);
    if (mission.route) {
      setView(mission.route);
      navigateTo(mission.route);
    }
    setTimeout(() => onStartTour?.(mission), 180);
  };

  return (
    <div className="tutorial-launcher">
      <section className="panel tutorial-clean-hero">
        <div>
          <Badge type="info">📘 Tutoriales guiados</Badge>
          <h2>Aprende trabajando sobre la pantalla real</h2>
          <p>
            El tutorial ya no es un tablero pesado. Te lleva al módulo correcto,
            resalta el campo que debes llenar y explica la validación que debe
            cumplirse.
          </p>
        </div>
        <div className="tutorial-clean-actions">
          <Button variant="primary" onClick={() => startTour("full")}>
            Iniciar flujo completo
          </Button>
          <Button onClick={() => onOpenGuideChoice?.()}>
            Elegir cómo aprender
          </Button>
          <Button onClick={() => setView("pos")}>Abrir POS</Button>
        </div>
      </section>

      <section className="tutorial-clean-layout">
        <aside className="panel tutorial-clean-list">
          <h3>Recorridos</h3>
          {TUTORIAL_LIBRARY.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`tutorial-card-btn ${tutorial.id === t.id ? "active" : ""}`}
              onClick={() => setTutorialId(t.id)}
            >
              <span>{t.badge}</span>
              <strong>{t.title}</strong>
              <small>{t.subtitle}</small>
            </button>
          ))}
        </aside>

        <main className="panel tutorial-clean-main">
          <div className="tutorial-clean-main-head">
            <div>
              <Badge type="success">{tutorial.badge}</Badge>
              <h2>{tutorial.title}</h2>
              <p>{tutorial.subtitle}</p>
              <small>Dirigido a: {tutorial.audience}</small>
            </div>
            <Button variant="primary" onClick={() => startTour("full")}>
              Guiarme paso a paso
            </Button>
          </div>

          {tutorial.id === "operacion-diaria" && (
            <div className="tutorial-compact-scenario">
              <span>Producto: {tutorial.scenario.product}</span>
              <span>Caja inicial: {money(tutorial.scenario.openingCash)}</span>
              <span>Venta: {tutorial.scenario.saleQty} unidades</span>
              <span>OC: {tutorial.scenario.purchaseCode}</span>
            </div>
          )}

          <div className="tutorial-real-steps">
            {phases.map((phase, i) => (
              <article key={phase.id} className="tutorial-real-step">
                <div className="tutorial-step-number">{i + 1}</div>
                <div>
                  <h3>{phase.title}</h3>
                  <p>{phase.objective}</p>
                  <small>
                    <strong>Qué hará el sistema:</strong>{" "}
                    {asArray(phase.backend).slice(0, 2).join(" · ")}
                  </small>
                </div>
                <div className="tutorial-step-actions">
                  <Button
                    onClick={() => {
                      setView(phase.route);
                      navigateTo(phase.route);
                    }}
                  >
                    Abrir módulo
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => startTour("phase", i)}
                  >
                    Guiar este paso
                  </Button>
                </div>
              </article>
            ))}
          </div>

          <div className="tutorial-clean-note">
            <strong>Regla de uso:</strong> el tutorial enseña en contexto. Lo
            legal y obligatorio no se oculta; se explica justo cuando toca
            llenar el campo.
          </div>
        </main>
      </section>
    </div>
  );
}

const COMPLETE_GUIDE_STEP_IDS = [
  "producto",
  "caja",
  "venta-uno",
  "nota-credito",
  "reporte-ventas",
  "orden-compra",
  "reporte-compras",
];

function getOnboardingStepsByMode(mode = "all") {
  if (mode === "complete") {
    return FULL_ONBOARDING_STEPS.filter((step) =>
      COMPLETE_GUIDE_STEP_IDS.includes(step.id),
    );
  }
  return FULL_ONBOARDING_STEPS;
}

function FullSystemOnboarding({
  open,
  onClose,
  setView,
  onStartTour,
  onFinish,
  guideMode = "all",
}) {
  const [idx, setIdx] = useState(0);
  const onboardingSteps = getOnboardingStepsByMode(guideMode);
  const safeIdx = Math.min(idx, Math.max(onboardingSteps.length - 1, 0));
  const step =
    onboardingSteps[safeIdx] || onboardingSteps[0] || FULL_ONBOARDING_STEPS[0];
  const guideLabel =
    guideMode === "complete"
      ? "Guía completa de control"
      : "Guía de operación diaria";
  const guideSubtitle =
    guideMode === "complete"
      ? "Eule te guiará por producto, caja, venta, nota de crédito y reportes de compras y ventas."
      : "Eule te acompaña para operar la botica con pasos cortos y prácticos.";

  useEffect(() => {
    if (open) setIdx(0);
  }, [open, guideMode]);

  if (!open) return null;
  const progress = Math.round(((safeIdx + 1) / onboardingSteps.length) * 100);
  const goNow = () => {
    if (step.route) setView(step.route);
    navigateTo(step.route || "pos");
    onClose?.();
    setTimeout(() => onStartTour?.(step), 180);
  };
  const finish = () => {
    onFinish?.();
    onClose?.();
  };
  return (
    <div
      className="eule-onboard-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Onboarding operativo PJG Farma"
    >
      <section className="eule-onboard-modal eule-onboard-modal-missions">
        <button className="eule-onboard-close" type="button" onClick={finish}>
          ×
        </button>
        <header className="eule-onboard-topbar">
          <div className="eule-onboard-brand-card">
            <div className="eule-onboard-mascot-wrap">
              <img src={euleMascot} alt="Eule, mascota de PJG Farma" />
            </div>
            <div className="eule-onboard-brand-copy">
              <strong>PJG Farma</strong>
              <span>
                {guideLabel} · {safeIdx + 1}/{onboardingSteps.length}
              </span>
              <small>{guideSubtitle}</small>
            </div>
          </div>
          <div className="eule-onboard-progress-wrap">
            <div className="eule-onboard-progress">
              <span style={{ width: `${progress}%` }} />
            </div>
            <small>{progress}% completado</small>
          </div>
        </header>
        <div className="eule-onboard-body-grid">
          <aside
            className="eule-onboard-mission-list"
            aria-label="Misiones del onboarding"
          >
            {onboardingSteps.map((mission, i) => (
              <button
                key={mission.id}
                type="button"
                className={i === safeIdx ? "active" : ""}
                onClick={() => setIdx(i)}
              >
                <span className="mission-icon">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span>
                  <strong>{mission.level}</strong>
                  <small>{mission.subtitle}</small>
                </span>
              </button>
            ))}
          </aside>
          <article className="eule-onboard-stage-card">
            <Badge type="info">{step.level}</Badge>
            <h2>{step.title}</h2>
            <p className="eule-onboard-subtitle">{step.subtitle}</p>
            <div className="eule-onboard-stage-columns">
              <div className="eule-onboard-panel">
                <h4>Puntos clave</h4>
                <ul>
                  {step.checklist.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
              <div className="eule-onboard-panel">
                <h4>Datos relacionados</h4>
                <div className="eule-onboard-badges">
                  {step.demo.map((x) => (
                    <span key={x}>{x}</span>
                  ))}
                </div>
              </div>
            </div>
            <div className="eule-onboard-instructions strong-guide">
              <h4>Eule te acompañará paso a paso.</h4>
              <p>
                {ONBOARDING_STORIES[step.id] ||
                  "Sigue la misión paso a paso antes de ir al módulo."}
              </p>
              <ol>
                {(
                  ONBOARDING_TOUR_FIELDS[step.id] ||
                  ONBOARDING_INSTRUCTIONS[step.id] ||
                  []
                ).map((x, i) => (
                  <li key={i}>
                    <strong>{x.title || x}</strong>
                    {x.help ? <span> — {x.help}</span> : null}
                  </li>
                ))}
              </ol>
            </div>
          </article>
        </div>
        <footer className="eule-onboard-actions eule-onboard-actions-old">
          <Button
            onClick={() => setIdx(Math.max(0, safeIdx - 1))}
            disabled={safeIdx === 0}
          >
            ← Anterior
          </Button>
          {safeIdx < onboardingSteps.length - 1 && (
            <Button onClick={() => setIdx(safeIdx + 1)}>Siguiente →</Button>
          )}
          <span className="eule-onboard-action-spacer" />
          <Button onClick={onClose}>Más tarde</Button>
          <Button variant="primary" onClick={goNow}>
            Ir ahora
          </Button>
          <Button onClick={finish}>Listo, entendí la guía</Button>
        </footer>
      </section>
    </div>
  );
}

function GuidedMissionTour({ mission, onClose, setView }) {
  const [pos, setPos] = useState(0);
  const [validationError, setValidationError] = useState("");
  const steps = mission
    ? mission.customSteps ||
      ONBOARDING_TOUR_FIELDS[mission.id] ||
      ONBOARDING_INSTRUCTIONS[mission.id]?.map((x) => ({
        title: x,
        help: "Completa este punto antes de continuar.",
      })) ||
      []
    : [];
  const current = mission
    ? steps[pos] || steps[0] || { title: mission.title, help: mission.subtitle }
    : null;
  const done = steps.length ? pos >= steps.length - 1 : true;

  const normalizeText = (value = "") =>
    String(value || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[*:]/g, "")
      .replace(/\s+/g, " ")
      .trim();

  const findButtonByText = (patterns = []) => {
    const wanted = patterns.map(normalizeText).filter(Boolean);
    return Array.from(document.querySelectorAll("button, a, summary")).find(
      (el) => {
        const txt = normalizeText(el.textContent);
        return wanted.some((p) => txt.includes(p));
      },
    );
  };

  const runStepAction = (step) => {
    if (!step?.action) return;
    const clickLater = (patterns, delay = 120) =>
      setTimeout(() => {
        const btn = findButtonByText(patterns);
        if (btn) btn.click();
      }, delay);
    switch (step.action) {
      case "catalog_create":
        clickLater(["Nuevo producto", "+ Nuevo producto", "+ Nuevo"]);
        break;
      case "catalog_save":
        clickLater(["Guardar producto", "Guardar cambios"], 250);
        break;
      case "purchase_order_create":
        clickLater(["+ Nueva Orden", "Nueva Orden"]);
        break;
      case "pos_rx":
        clickLater(["Registrar receta"]);
        break;
      case "pos_customer":
        clickLater(["Agregar DNI/RUC", "Datos del cliente"]);
        break;
      case "pos_discounts":
        clickLater(["Descuentos y cliente frecuente"]);
        break;
      case "cash_open":
        clickLater(["Abrir caja", "Abrir turno", "Ir a Caja"]);
        break;
      default:
        break;
    }
  };

  const getTargetElement = (step) => {
    if (!step) return null;
    const selectors = Array.isArray(step.selector)
      ? step.selector
      : step.selector
        ? [step.selector]
        : [];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el)
        return (
          el.closest(
            ".field, .nb-field, td, th, .pos-compact-searchbar, .pos-compact-result-row, .pos-v63-pay-methods, .pos-v63-checkout-card, .panel",
          ) || el
        );
    }

    const candidates = Array.from(
      document.querySelectorAll(
        "label, .field > label, th, .nb-label, button, summary, .pos-v63-pay-label, .catalog-flow-steps span, .catalog-row-actions button, .pos-compact-result-row, .pos-compact-bestseller-card",
      ),
    );
    const names = [step.title, ...(step.aliases || [])]
      .map((x) => normalizeText(String(x || "").replace(/\s*\*\s*$/, "")))
      .filter(Boolean);
    let matched = null;
    for (const el of candidates) {
      const txt = normalizeText(el.textContent);
      if (!txt) continue;
      if (names.some((n) => txt.includes(n) || n.includes(txt))) {
        matched = el;
        break;
      }
    }
    if (!matched) return null;
    return (
      matched.closest(
        ".field, .nb-field, td, th, .pos-v63-pay-methods, .pos-v63-checkout-card, .catalog-flow-steps, .catalog-row-actions, .panel",
      ) || matched
    );
  };

  const getInputFromTarget = (target) => {
    if (!target) return null;
    if (target.matches?.("input, select, textarea")) return target;
    return (
      target.querySelector?.(
        'input:not([type="checkbox"]):not([type="radio"]), select, textarea',
      ) || null
    );
  };

  const clearHighlights = () => {
    document
      .querySelectorAll(".tour-field-highlight, .tour-required-missing")
      .forEach((el) => {
        el.classList.remove("tour-field-highlight", "tour-required-missing");
        el.removeAttribute("data-tour-label");
      });
  };

  const highlightCurrent = (markMissing = false) => {
    clearHighlights();
    const target = getTargetElement(current);
    if (!target) return null;
    target.classList.add("tour-field-highlight");
    if (markMissing) target.classList.add("tour-required-missing");
    target.setAttribute("data-tour-label", current?.title || "Campo");
    target.scrollIntoView({
      behavior: "smooth",
      block: "center",
      inline: "nearest",
    });
    const input = getInputFromTarget(target);
    if (input && !input.disabled) {
      setTimeout(() => input.focus?.({ preventScroll: true }), 240);
    }
    return target;
  };

  const canAdvance = () => {
    setValidationError("");
    const target = highlightCurrent(false);
    if (!current?.required || !target) return true;
    const input = getInputFromTarget(target);
    if (!input || input.disabled) return true;
    const value = String(input.value || "").trim();
    if (!value) {
      target.classList.add("tour-required-missing");
      setValidationError(
        "Completa este dato obligatorio para continuar con la guía.",
      );
      return false;
    }
    return true;
  };

  useEffect(() => {
    setPos(0);
    setValidationError("");
  }, [mission?.id]);

  useEffect(() => {
    if (!mission || !setView) return;
    const targetRoute = current?.route || mission.route;
    if (!targetRoute) return;
    setView(targetRoute);
    navigateTo(targetRoute);
  }, [mission?.id, current?.route, mission?.route, setView]);

  useEffect(() => {
    if (!mission || !current) return;
    setValidationError("");
    const actionTimer = setTimeout(() => runStepAction(current), 180);
    const highlightTimer = setTimeout(() => highlightCurrent(false), 520);
    return () => {
      clearTimeout(actionTimer);
      clearTimeout(highlightTimer);
      clearHighlights();
    };
  }, [mission?.id, pos, current?.title, current?.action, current?.route]);

  if (!mission) return null;

  return (
    <div
      className="eule-guided-tour-card eule-guided-tour-card-compact"
      role="dialog"
      aria-live="polite"
    >
      <div className="eule-guided-tour-head">
        <img src={euleMascot} alt="Eule" />
        <div>
          <strong>
            {mission.level}: {mission.title}
          </strong>
          <small>
            Guía paso a paso · {Math.min(pos + 1, steps.length || 1)} de{" "}
            {steps.length || 1}
          </small>
        </div>
        <button type="button" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="eule-guided-tour-body">
        <span className="eule-tour-pill">
          {current.required ? "Dato obligatorio" : "Paso guiado"}
        </span>
        <h3>{current.title}</h3>
        <p>{current.help}</p>
        {current.example && (
          <small>
            <strong>Ejemplo:</strong> {current.example}
          </small>
        )}
        {current.validation && (
          <small>
            <strong>Validación:</strong> {current.validation}
          </small>
        )}
        {validationError && (
          <div className="eule-tour-validation">{validationError}</div>
        )}
        <small>
          La guía abrirá la pantalla correcta y resaltará el campo disponible.
          Completa los obligatorios antes de avanzar.
        </small>
      </div>
      <div className="eule-guided-tour-actions">
        <Button
          onClick={() => {
            setValidationError("");
            setPos(Math.max(0, pos - 1));
          }}
          disabled={pos === 0}
        >
          Anterior
        </Button>
        {!done ? (
          <Button
            variant="primary"
            onClick={() => {
              if (canAdvance()) setPos(pos + 1);
            }}
          >
            Siguiente
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={() => {
              if (canAdvance()) onClose?.();
            }}
          >
            Terminar guía
          </Button>
        )}
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════
   ROOT APP
════════════════════════════════════════════════ */

export { TutorialsView, FullSystemOnboarding, GuidedMissionTour };
