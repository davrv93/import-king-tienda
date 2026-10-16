import { abrir, ir } from '../e2e/lib/sesion.mjs';
const { browser, page } = await abrir({ real: true });
await ir(page, 'cash');
await new Promise((r) => setTimeout(r, 2500));
console.log('MAIN:', await page.evaluate(() => { const m = document.querySelector('.app-main') || document.querySelector('main'); return m ? m.innerText.replace(/\n+/g, ' | ').slice(0, 900) : 'NO MAIN'; }));
console.log('ABRIR/CAJA BTNS:', await page.evaluate(() => Array.from(document.querySelectorAll('button')).map((b) => b.innerText.trim()).filter((t) => /abrir|caja|turno|apertur/i.test(t))));
await browser.close();
