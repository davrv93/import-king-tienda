import puppeteer from 'puppeteer-core';
const URL = 'http://localhost:5400/#/creditos/cliente/2';
async function main() {
  const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 768, deviceScaleFactor: 1 });
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 15000 });
  await new Promise(r => setTimeout(r, 3000));
  
  // Get page text and structure
  const info = await page.evaluate(() => {
    return {
      title: document.title,
      bodyText: document.body.innerText.substring(0, 500),
      url: window.location.href,
      hash: window.location.hash,
      html: document.body.innerHTML.substring(0, 2000),
    };
  });
  console.log(JSON.stringify(info, null, 2));
  await page.close();
  await browser.close();
}
main().catch(err => { console.error(err); process.exit(1); });
