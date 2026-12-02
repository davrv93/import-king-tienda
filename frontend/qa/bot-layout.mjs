import fs from 'node:fs';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
const auth=JSON.parse(fs.readFileSync('../laravel/storage/app/qa-conocimiento-auth.json','utf8'));
const browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
try {
 const page=await browser.newPage();await page.setViewport({width:1512,height:711});
 await page.evaluateOnNewDocument(a=>{sessionStorage.setItem('pjg_oauth_session',JSON.stringify(a));localStorage.setItem('eule_companies_v1',JSON.stringify([a.company]));localStorage.setItem('eule_active_company_v1',String(a.company.id));},auth);
 await page.goto(process.env.BOT_LAYOUT_URL || 'http://127.0.0.1:5621/pf_whatsapp',{waitUntil:'networkidle2'});
 await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Bot'));
 await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Bot').click());
 await page.waitForSelector('.bk-card-cab');
 await page.evaluate(()=>[...document.querySelectorAll('.bk-card-cab')].find(b=>b.textContent.includes('Aprendizaje')).click());
 await page.waitForSelector('.apr-kpis');
 for (const [width,height] of [[1512,711],[1280,720],[1024,768],[390,844]]) {
   await page.setViewport({width,height});
   await page.$eval('.apr',e=>e.scrollIntoView({block:'end'}));
   await page.evaluate(()=>window.scrollTo(0,300));
   const m=await page.evaluate(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return{top:r.top,bottom:r.bottom,height:r.height};};return{scroll:scrollY,rootHeight:document.documentElement.scrollHeight,viewport:innerHeight,width:document.documentElement.scrollWidth,sidebar:rect('.sidebar'),view:rect('.view-body'),sim:rect('.bk-sim'),input:rect('.bk-entrada')};});
   if(width>980){assert.equal(m.scroll,0,`Scroll exterior a ${width}px`); assert(m.rootHeight<=height+1,`Franja exterior a ${width}px`);}
   assert(m.width<=width,`Desborde a ${width}px`);
   if(width>1100){assert(m.sim.top>=m.view.top, 'Simulador tapa la cabecera');assert(m.input.bottom<=m.view.bottom+1,'Entrada del simulador fuera de pantalla');assert(m.sim.height<height,'Simulador supera la ventana');}
   await page.screenshot({path:`../docs/qa-conocimiento/layout-corregido-${width}.png`});
   console.log(`OK ${width}×${height}: ${width>980?'sin scroll exterior':'desplazamiento móvil y sin desborde horizontal'}${width>1100?', simulador y entrada dentro del área visible':''}.`);
 }
 // Conocimiento y sus diálogos conservan el desplazamiento y el foco.
 await page.setViewport({width:1512,height:711});
 await page.evaluate(()=>[...document.querySelectorAll('.bk-card-cab')].find(b=>b.textContent.includes('Conocimiento')).click());
 await page.waitForSelector('#bk-conocimiento input[type=file]');
 await page.$eval('#bk-conocimiento',e=>e.scrollIntoView({block:'start'}));
 await page.evaluate(()=>[...document.querySelectorAll('#bk-conocimiento button')].find(b=>b.textContent.trim()==='Preguntas').click());
 await page.evaluate(()=>[...document.querySelectorAll('#bk-conocimiento button')].find(b=>b.textContent.trim()==='Nueva pregunta').click());
 await page.waitForSelector('[role=dialog]');
 assert(await page.$eval('[role=dialog]',e=>e.getBoundingClientRect().top>=0));
 console.log('OK modal de Conocimiento visible tras recorrer Aprendizaje.');
} finally {await browser.close();}
