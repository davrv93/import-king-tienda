/**
 * La entrada (`index-*.js`) no puede volver a arrastrar el barril de las
 * vistas. Plan de rendimiento, entrada JS: core/shared.jsx y components/ui.jsx
 * (tabla, modales, selectores, ticket, comprobantes…) salieron de la entrada
 * al separar core/armazon.jsx; un solo `import … from '…/shared.jsx'` estático
 * en cualquier módulo alcanzable desde main.jsx los devuelve enteros, sin
 * error ni aviso. Lo mismo con las piezas que se cargan a demanda.
 *
 * Recorre los `import` ESTÁTICOS desde main.jsx (los `import()` dinámicos no
 * cuentan: son chunks aparte) y comprueba que ninguno llega a esos módulos.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FUERA_DE_LA_ENTRADA = [
  'core/shared.jsx',
  'components/ui.jsx',
  'components/Breadcrumbs.jsx',
  'components/MenusBarra.jsx',
  'components/BranchGateModal.jsx',
  'components/PantallasDeExcepcion.jsx',
  'components/GuiaPrimerIngreso.jsx',
  'components/NoAutorizadoView.jsx',
  'core/tourAccion.js',
  'core/panicArm.js',
  'core/motorSonda.js',
  'core/actualizacionSegura.js',
  'core/clientesOffline.js',
  'views/TutorialsView.jsx',
  'config/catalogo.contrato.json',
];

function importsEstaticos(archivo) {
  const src = fs.readFileSync(archivo, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  const out = [];
  const re = /^\s*(?:import|export)\s+(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;
  let m;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}

function resolver(desde, esp) {
  if (!esp.startsWith('.')) return null; // paquetes y módulos virtuales
  const base = path.resolve(path.dirname(desde), esp.split('?')[0]);
  for (const c of [base, `${base}.js`, `${base}.jsx`, path.join(base, 'index.js')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

function grafoDesde(entrada) {
  const visto = new Set();
  const pila = [entrada];
  while (pila.length) {
    const f = pila.pop();
    if (visto.has(f)) continue;
    visto.add(f);
    if (!/\.(jsx?|mjs)$/.test(f)) continue;
    for (const esp of importsEstaticos(f)) {
      const r = resolver(f, esp);
      if (r && !visto.has(r)) pila.push(r);
    }
  }
  return [...visto].map((f) => path.relative(SRC, f).split(path.sep).join('/'));
}

describe('entrada ligera', () => {
  const grafo = grafoDesde(path.join(SRC, 'main.jsx'));

  it('recorre el grafo de la entrada (App y el armazón incluidos)', () => {
    expect(grafo).toContain('App.jsx');
    expect(grafo).toContain('core/armazon.jsx');
    expect(grafo).toContain('components/uiBase.jsx');
  });

  it.each(FUERA_DE_LA_ENTRADA)('%s no se importa estático desde la entrada', (mod) => {
    expect(grafo).not.toContain(mod);
  });
});
