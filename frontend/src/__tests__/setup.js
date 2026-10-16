// Los tests de rutas y migas escriben window.location.hash: se fija el modo
// hash del router (core/router.js) antes de importar cualquier módulo.
if (typeof window !== 'undefined') {
  window.__PJG_ENV = { ...(window.__PJG_ENV || {}), PJG_ROUTER_MODE: 'hash' };
}
/**
 * Setup para tests con jsdom. Mockea módulos pesados que shared.jsx importa
 * pero que Breadcrumbs no necesita.
 */
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

// Mock de assets estáticos (png, etc.)
vi.mock('../assets/eule-mascot.png', () => ({ default: '' }));

// Mock de módulos pesados que shared.jsx arrastra pero Breadcrumbs no usa
vi.mock('../edgeAiChatbot.jsx', () => ({ EdgeAiChatbot: () => null }));
vi.mock('../complianceFormats.jsx', () => ({ ComplianceFormatsView: () => null }));
vi.mock('../escpos.js', () => ({ WebSerialDriver: null, LocalServerDriver: null, buildEscPosTicket: () => '', testPrinter: () => {} }));
vi.mock('../semanticDispatcher', () => ({ analyzeSemanticInput: () => ({}), getSemanticStats: () => ({}), searchSemanticProducts: () => [], searchSemanticQueries: () => [] }));
vi.mock('../components/pos/PosPromotionsPanel.jsx', () => ({ PosPromotionsPanel: () => null }));
vi.mock('../components/sales/SalesPromotionsView.jsx', () => ({ SalesPromotionsView: () => null }));
vi.mock('../components/tracking/TrackingTimeline.jsx', () => ({ TrackingTimeline: () => null, trackingTone: () => '' }));
vi.mock('../components/DigemidInstallGuide.jsx', () => ({ DigemidInstallGuide: () => null }));
vi.mock('../data/semanticDispatcherData.json', () => ({ default: {} }));
vi.mock('../core/offlineStore.js', () => ({ kvGet: () => null, kvSet: () => {} }));
vi.mock('../core/netStatus.js', () => ({ setNetworkDown: () => {}, isNetworkDown: () => false, isAppOffline: () => false }));
vi.mock('../core/offlineAvailability.js', () => ({ getOfflineUnavailableNavIds: () => [] }));

// Mock pesado de ui.jsx: stubs mínimos para los componentes que Breadcrumbs podría necesitar
vi.mock('../components/ui.jsx', () => ({
  Badge: ({ children }) => React.createElement('span', null, children),
  Button: ({ children, onClick, ...props }) => React.createElement('button', { onClick, ...props }, children),
  DataTable: () => null,
  Drawer: () => null,
  Field: () => null,
  Kpi: () => null,
  Modal: () => null,
  SearchableSelect: () => null,
  ToastContainer: () => null,
  UxFlowGuide: () => null,
  UxQuickFilters: () => null,
  UxTabGroups: () => null,
  useToast: () => ({ toast: () => {} }),
  useDialog: () => ({ open: () => {}, close: () => {} }),
}));
