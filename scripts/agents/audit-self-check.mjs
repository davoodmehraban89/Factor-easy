// آزمون خود ایجنت صحت‌سنجی: باید در برابر «سبز جعلی» قرمز شود.
// اگر این آزمون سبز نباشد، AUD-01 هم بی‌ارزش است.
import {reconcileClaims, findDisabledTests, topLevelDestructive} from './audit.mjs';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + detail : ''}`);
};

const claim = (total, pass, ids) => ({total, pass, gates: ids.map((id) => ({id, ok: true}))});
const measure = (ids, fail = 0) => ({total: ids.length, pass: ids.length - fail, fail, ids});

const full = Array.from({length: 40}, (_, i) => `G${String(i + 1).padStart(2, '0')}`);

// ادعا و اندازه‌گیری هم‌خوان
check('AUDS-01', 'ادعای درست تأیید می‌شود', reconcileClaims(claim(40, 40, full), measure(full)).length === 0);

// ادعای بیش از واقعیت: ۴۰ gate ادعا، ۳۹ اجرا
check('AUDS-02', 'ادعای ۴۰ gate با ۳۹ اجرا کشف می‌شود',
  reconcileClaims(claim(40, 40, full), measure(full.slice(0, 39))).some((f) => /≠/.test(f)));

// سبز روی مجموعهٔ خالی (همان نقصی که واقعاً رخ داد)
check('AUDS-03', 'سبز روی مجموعهٔ خالی رد می‌شود',
  reconcileClaims(claim(0, 0, []), measure([])).length > 0);

// gate جاافتاده در شاهد
check('AUDS-04', 'gate اجراشده اما ثبت‌نشده کشف می‌شود',
  reconcileClaims(claim(3, 3, ['G01', 'G02']), measure(['G01', 'G02', 'G03'])).some((f) => /ثبت نشده/.test(f)));

// gate ثبت‌شده اما اجرانشده (شاهد ساختگی)
check('AUDS-05', 'gate ثبت‌شده اما اجرانشده کشف می‌شود',
  reconcileClaims(claim(3, 3, ['G01', 'G02', 'G03']), measure(['G01', 'G02'])).some((f) => /اجرا نشد/.test(f)));

// شکست واقعی
check('AUDS-06', 'شکست واقعی آزمون حتماً تخلف است',
  reconcileClaims(claim(2, 2, ['G01', 'G02']), measure(['G01', 'G02'], 1)).some((f) => /شکست/.test(f)));

// تست خاموش‌شده
check('AUDS-07', 'test.skip کشف می‌شود', findDisabledTests("it.skip('x',()=>{})").length === 1);
check('AUDS-08', 'test.only کشف می‌شود', findDisabledTests("describe.only('x',()=>{})").length === 1);
check('AUDS-09', 'تست سالم تخلفی ندارد', findDisabledTests("it('x',()=>{ expect(1).toBe(1) })").length === 0);

// تخریب داده در مهاجرت
check('AUDS-10', 'DROP TABLE در سطح بالا کشف می‌شود', topLevelDestructive('create table a();\ndrop table b;').length === 1);
check('AUDS-11', 'DELETE داخل بدنهٔ تابع تخلف نیست',
  topLevelDestructive('create function f() returns void as $$\nbegin\n delete from public.records where owner_id = '+"'x'"+';\nend;\n$$ language plpgsql;\nsecurity invoker;').length === 0);
check('AUDS-12', 'TRUNCATE در سطح بالا کشف می‌شود', topLevelDestructive('truncate public.records;').length === 1);

const failed = results.filter((r) => !r.ok);
console.log(`\nTOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
process.exit(failed.length ? 1 : 0);
