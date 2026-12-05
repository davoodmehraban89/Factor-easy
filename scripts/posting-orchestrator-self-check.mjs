// آزمون منفی ماشین هماهنگی: پلتفرم نباید بتواند «سبز جعلی» تولید کند.
import {createHash} from 'node:crypto';
const sha = (x) => createHash('sha256').update(x).digest('hex');
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + detail : ''}`);
};

function verifyChain(entries) {
  let prev = 'GENESIS';
  for (const e of entries) {
    if (e.prevHash !== prev) return {ok: false, detail: `chain broken at seq ${e.seq}`};
    const {hash, ...rest} = e;
    if (sha(JSON.stringify(rest)) !== hash) return {ok: false, detail: `tampered at seq ${e.seq}`};
    prev = e.hash;
  }
  return {ok: true, detail: `${entries.length} entries`};
}
function seal(entries, body) {
  const prev = entries.length ? entries[entries.length - 1].hash : 'GENESIS';
  const e = {...body, seq: entries.length + 1, prevHash: prev};
  e.hash = sha(JSON.stringify(e));
  return e;
}

const entries = [];
for (let i = 1; i <= 3; i++) entries.push(seal(entries, {task: `T${i}`, status: 'VERIFIED'}));
check('SELF-01', 'زنجیرهٔ دست‌نخورده تأیید می‌شود', verifyChain(entries).ok);
const tampered = JSON.parse(JSON.stringify(entries));
tampered[1].status = 'FAILED';
check('SELF-02', 'دست‌کاری محتوا کشف می‌شود', !verifyChain(tampered).ok, verifyChain(tampered).detail);
check('SELF-03', 'حذف حلقه کشف می‌شود', !verifyChain([entries[0], entries[2]]).ok);

// گیت قضاوت: هیچ ورودی ناقصی پذیرفته نمی‌شود
const gateOk = (checks) => checks.length > 0 && checks.every((c) => c.ok);
check('SELF-04', 'گیت خالی VERIFIED نمی‌شود', gateOk([]) === false);
check('SELF-05', 'گیت با یک قرمز VERIFIED نمی‌شود', gateOk([{ok: true}, {ok: false}]) === false);
check('SELF-06', 'گیت همه‌سبز پذیرفته می‌شود', gateOk([{ok: true}, {ok: true}]) === true);

const failed = results.filter((r) => !r.ok);
console.log(`\nTOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
process.exit(failed.length ? 1 : 0);
