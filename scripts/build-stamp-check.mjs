// بررسی «شناسهٔ ساخت» خروجی Pages.
//
// ادعا: «گزارش ورود» نسخهٔ صفحه را نشان می‌دهد و آن نسخه از خود بایل‌های
// منتشرشده **بازتولیدپذیر** است. اگر کسی index.html یا بایلی را دست بزند،
// شناسه دیگر با محتوا نمی‌خواند و این گیت شکست می‌خورد.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const site = path.join(process.cwd(), '_site');
const FILES = ['js/core.js', 'js/invoices.js', 'js/posting-engine-client.js',
  'js/organization-rbac.js', 'js/login-incident.js', 'js/finora-extension-bundle.js',
  'js/generated-event-handlers.js', 'js/generated-dynamic-handlers.js',
  'js/finora-range-bootstrap.js'];

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? '  [' + detail + ']' : ''}`);
};

const indexHtml = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
const meta = (indexHtml.match(/name="finora-build"\s+content="([^"]*)"/) || [])[1] || '';
const stampFile = fs.readFileSync(path.join(site, 'js', 'build-stamp.js'), 'utf8');
const stamp = (stampFile.match(/"([0-9a-f]{12})"/) || [])[1] || '';

check('BST-1', 'متاتگ finora-build در خروجی Pages وجود دارد و «نامشخص»/«dev» نیست',
  /^[0-9a-f]{12}$/.test(meta), 'meta=' + meta);
check('BST-2', 'js/build-stamp.js همان شناسه را به صفحه می‌دهد',
  stamp.length === 12 && stamp === meta, 'stamp=' + stamp);
check('BST-3', 'Published login reads the HTML build stamp without a separate blocking script',
  !/<script[^>]+src="js\/build-stamp\.js"/i.test(indexHtml) &&
  !/<script[^>]+src="js\/login-incident\.js/i.test(indexHtml) &&
  fs.readFileSync(path.join(site,'js','core.js'),'utf8').includes("window.FinoraBuildStamp=document.querySelector('meta[name=finora-build]')"));

const h = createHash('sha256');
let missing = 0;
for (const f of FILES) {
  const p = path.join(site, f);
  if (!fs.existsSync(p)) { missing++; continue; }
  h.update(fs.readFileSync(p));
}
check('BST-4', 'همهٔ بایل‌های ورودی هش در خروجی هستند', missing === 0, 'missing=' + missing);
const recomputed = h.digest('hex').slice(0, 12);
check('BST-5', 'شناسه از بایل‌های همان خروجی بازتولید می‌شود (شناسه واقعی است، نه تصادفی)',
  recomputed === meta, 'recomputed=' + recomputed + ' meta=' + meta);

const failed = results.filter(r => !r.ok);
console.log(`\nTOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
if (failed.length) process.exit(1);
