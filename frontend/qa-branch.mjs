import puppeteer from 'puppeteer-core';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const B1 = 4, B2 = 5;
const MOCK_AUTH = {
  access_token: 'mock-token-qa', token_type: 'Bearer', expiresAt: Date.now() + 6*3600*1000,
  user: { id: 1, name: 'Admin Demo', email: 'admin@demo.com', role: 'admin', branch_ids: [B1, B2] },
  company: { id: 142, name: 'QA Sucursales', slug: 'qa-branch-mw', business_type: 'frigorifico' },
};
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
page.on('pageerror', e => console.log('PAGEERROR:', String(e).slice(0, 250)));
await page.evaluateOnNewDocument((a) => {
  sessionStorage.setItem('pjg_oauth_session', JSON.stringify(a));
  localStorage.setItem('eule_companies_v1', JSON.stringify([a.company]));
  localStorage.setItem('eule_active_company_v1', String(a.company.id));
}, MOCK_AUTH);
await page.setRequestInterception(true);
page.on('request', (req) => {
  const u = req.url();
  const H = { status: 200, contentType: 'application/json' };
  if (u.includes('/auth/me')) {
    req.respond({ ...H, body: JSON.stringify({ id: 1, name: 'Admin Demo', role: 'admin', branch_ids: [B1, B2],
      branches: [ { id: B1, code: 'SUC-01', name: 'Central', is_default: true }, { id: B2, code: 'SUC-02', name: 'Sur', is_default: false } ] }) });
  } else if (u.includes('/api/')) {
    req.respond({ ...H, body: JSON.stringify({}) });
  } else req.continue();
});

// 1) Al entrar con 2 sucursales y sin elección previa → gate modal
await page.goto('http://localhost:5199/aplicaciones', { waitUntil: 'networkidle2', timeout: 20000 });
await new Promise(r => setTimeout(r, 2200));
const gate1 = await page.evaluate(() => ({
  gate: !!document.querySelector('[aria-label="Elegir sucursal"]'),
  opciones: [...document.querySelectorAll('[aria-label="Elegir sucursal"] button')].length,
  defaultMarcada: [...document.querySelectorAll('[aria-label="Elegir sucursal"] button')].some(b => b.textContent.includes('Central')),
}));
console.log('GATE_AL_ENTRAR:', JSON.stringify(gate1));
await page.screenshot({ path: './qa-shots/branch-gate.png' });

// 2) Elegir SUC-02 "Sur" → localStorage pjg_branch_id = 5 y modal cierra
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('[aria-label="Elegir sucursal"] button')];
  btns.find(b => b.textContent.includes('Sur')).click();
});
await new Promise(r => setTimeout(r, 300));
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('[aria-label="Elegir sucursal"] button')];
  btns.find(b => b.textContent.includes('Ingresar')).click();
});
await new Promise(r => setTimeout(r, 700));
const after = await page.evaluate(() => ({
  gate: !!document.querySelector('[aria-label="Elegir sucursal"]'),
  branchLS: localStorage.getItem('pjg_branch_id'),
  branchSS: sessionStorage.getItem('pjg_branch_id'),
}));
console.log('DESPUES_ELEGIR:', JSON.stringify(after));

// 3) Píldora en topbar muestra "Sur"; cambiar a "Central" emite branch:changed
const pill = await page.evaluate(() => document.querySelector('.branch-switcher .company-pill')?.textContent || null);
console.log('PILL:', JSON.stringify(pill));
await page.evaluate(() => {
  let fired = 0;
  window.addEventListener('branch:changed', () => { window.__branchFired = (window.__branchFired || 0) + 1; });
  document.querySelector('.branch-switcher .company-pill').click();
});
await new Promise(r => setTimeout(r, 300));
await page.evaluate(() => {
  const item = [...document.querySelectorAll('.branch-switcher .company-dropdown-item')].find(b => b.textContent.includes('Central'));
  item.click();
});
await new Promise(r => setTimeout(r, 700));
const sw = await page.evaluate(() => ({
  fired: window.__branchFired || 0,
  branchLS: localStorage.getItem('pjg_branch_id'),
  pill: document.querySelector('.branch-switcher .company-pill')?.textContent,
  headerTop: document.querySelector('.store-header h1')?.textContent || document.querySelector('.topbar h1')?.textContent || '(vista sin header)',
}));
console.log('SWITCH:', JSON.stringify(sw));
await page.screenshot({ path: './qa-shots/branch-switcher.png' });

// 4) F5 → gate NO reaparece (ya se preguntó en esta pestaña), pill mantiene Central
await page.reload({ waitUntil: 'networkidle2' });
await new Promise(r => setTimeout(r, 2200));
const afterReload = await page.evaluate(() => ({
  gate: !!document.querySelector('[aria-label="Elegir sucursal"]'),
  pill: document.querySelector('.branch-switcher .company-pill')?.textContent,
}));
console.log('AFTER_RELOAD:', JSON.stringify(afterReload));

// 5) Empresa con 1 sola sucursal → ni gate ni píldora
await page.evaluate(() => {
  sessionStorage.setItem('pjg_oauth_session', JSON.stringify({ ...JSON.parse(sessionStorage.getItem('pjg_oauth_session')),
    company: { id: 7, name: 'Una sola', slug: 'una', business_type: 'frigorifico' } }));
  sessionStorage.setItem('pjg_branch_gate_seen', ''); // forzar re-pregunta
});
await page.setRequestInterception(false);
await page.setRequestInterception(true);
page.removeAllListeners('request');
page.on('request', (req) => {
  const u = req.url();
  const H = { status: 200, contentType: 'application/json' };
  if (u.includes('/auth/me')) {
    req.respond({ ...H, body: JSON.stringify({ id: 1, name: 'Admin', role: 'admin', branch_ids: [B1],
      branches: [ { id: B1, code: 'SUC-01', name: 'Central', is_default: true } ] }) });
  } else if (u.includes('/api/')) req.respond({ ...H, body: JSON.stringify({}) });
  else req.continue();
});
await page.goto('http://localhost:5199/aplicaciones', { waitUntil: 'networkidle2' });
await new Promise(r => setTimeout(r, 2200));
const single = await page.evaluate(() => ({
  gate: !!document.querySelector('[aria-label="Elegir sucursal"]'),
  pill: !!document.querySelector('.branch-switcher'),
}));
console.log('EMPRESA_1_SUCURSAL:', JSON.stringify(single));

await browser.close();
