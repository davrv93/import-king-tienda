import fs from 'node:fs';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
const auth = JSON.parse(fs.readFileSync('../laravel/storage/app/qa-conocimiento-auth.json', 'utf8'));
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage(); const errors=[];
page.on('pageerror', e => errors.push(e.message));
await page.setViewport({width:1440,height:1050});
await page.evaluateOnNewDocument(a=>{sessionStorage.setItem('pjg_oauth_session',JSON.stringify(a));localStorage.setItem('eule_companies_v1',JSON.stringify([a.company]));localStorage.setItem('eule_active_company_v1',String(a.company.id));},auth);
const clickText=async(label,exact=true)=>{await page.waitForFunction((l,ex)=>[...document.querySelectorAll('button')].some(b=>ex?b.textContent.trim()===l:b.textContent.includes(l)),{},label,exact);await page.evaluate((l,ex)=>[...document.querySelectorAll('button')].find(b=>ex?b.textContent.trim()===l:b.textContent.includes(l)).click(),label,exact);};
try{
 await page.goto('http://127.0.0.1:5621/pf_whatsapp',{waitUntil:'networkidle2'});
 await clickText('Bot'); await clickText('Conocimiento',false);
 await page.waitForSelector('#bk-conocimiento input[type=file]');
 assert.equal(await page.$eval('#bk-conocimiento input[type=checkbox]',e=>e.checked),false);
 for(const t of ['Preguntas','Flujos','Menú libre','Probar mi bot','Documentos'])await clickText(t);
 await page.screenshot({path:'../docs/qa-conocimiento/escritorio.png',fullPage:true});
 await clickText('Preguntas');await clickText('Nueva pregunta');await page.waitForSelector('[role=dialog]');
 await page.evaluate(()=>{const d=document.querySelector('[role=dialog]');const fields=[...d.querySelectorAll('input,textarea')].filter(e=>e.type!=='file');const set=(e,v)=>{Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,v);e.dispatchEvent(new Event('input',{bubbles:true}));};set(fields[0],'¿Cómo guardar frasco QA navegador?');set(fields[2],'Conservar lejos del sol.');});
 const saved=page.waitForResponse(r=>r.url().endsWith('/conocimiento/preguntas')&&r.request().method()==='POST');
 await page.evaluate(()=>[...document.querySelector('[role=dialog]').querySelectorAll('button')].find(b=>b.textContent.trim()==='Guardar').click());const resp=await saved;assert.equal(resp.status(),200);const result=await resp.json();assert.equal(result.pregunta.estado,'borrador');
 await page.waitForFunction(()=>!document.querySelector('[role=dialog]'));
 await page.evaluate(async(a,id)=>{const r=await fetch(`/api/botica/whatsapp/bot/conocimiento/preguntas/${id}`,{method:'DELETE',headers:{Authorization:`Bearer ${a.access_token}`,'X-Tenant-Slug':'import-king'}});if(!r.ok)throw Error('No se limpió pregunta QA');},auth,result.pregunta.id);
 await clickText('Flujos');await clickText('Nuevo flujo');await page.waitForSelector('[role=dialog]');assert(await page.$eval('[role=dialog]',e=>e.textContent.includes('Opciones numeradas')));await page.keyboard.press('Escape');
 await page.setViewport({width:390,height:844});
 for(const t of ['clinical','glass','elegant','requiem','pharma-violet']){await page.evaluate(t=>document.documentElement.dataset.theme=t,t);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,`Desborde en ${t}`);}
 await page.screenshot({path:'../docs/qa-conocimiento/movil.png',fullPage:true});assert.deepEqual(errors,[]);
 console.log('OK navegador: cinco pestañas, modal, pregunta guardada por API, editor de flujos y cinco temas a 390px.');
}catch(e){await page.screenshot({path:'../docs/qa-conocimiento/error-navegador.png',fullPage:true});console.log('Pantalla:',await page.$eval('body',e=>e.innerText.slice(-2000)));throw e;}finally{await browser.close();}
