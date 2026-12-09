const { setTimeout: delay } = require('node:timers/promises');

async function openWorkspace(browser, basePath = '') {
    const page = await browser.newPage();
    const url = new URL('http://localhost:3000');
    url.pathname = basePath;
    await page.setViewport({ width: 1080, height: 1024 });
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    return page;
}

async function main() {
    const args = process.argv.slice(2);
    const index = args.indexOf('--server-base-path');
    const browser = await require('puppeteer').launch({ args: ['--no-sandbox'] });
    try {
        await openWorkspace(browser, index < 0 ? '' : args[index + 1]);
        await delay(60 * 60 * 1000);
    } finally {
        await browser.close();
    }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { openWorkspace };
