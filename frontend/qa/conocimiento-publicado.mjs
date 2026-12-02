import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
const browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
try{
 const page=await browser.newPage();const errores=[];page.on('pageerror',e=>errores.push(e.message));
 const response=await page.goto('https://import-king.org/sistema/pf_whatsapp',{waitUntil:'networkidle2'});assert.equal(response.status(),200);
 const texto=await page.$eval('body',e=>e.innerText);assert(texto.includes('Import King')||texto.includes('IMPORT KING'));
 assert.deepEqual(errores,[]);console.log('OK producción: sistema HTTP 200 y login renderizado sin errores de JavaScript.');
}finally{await browser.close();}
