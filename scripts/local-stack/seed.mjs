// دادهٔ ساختگی محیط آزمایشی: یک کاربر ساختگی، یک شرکت، و دو رکورد قابل مشاهده.
// رمز فقط در .env.local همان ماشین نوشته می‌شود (git-ignored) و هیچ رمز واقعی نیست.
import pg from 'pg';
import fs from 'node:fs';
import crypto from 'node:crypto';
const ROOT = process.argv[2] || '/home/user/stack';
const PORT = Number(process.env.FINORA_LOCAL_PG_PORT || 5433);
const EMAIL = process.env.FINORA_LOCAL_EMAIL || 'owner.test@finora.local';
const PASSWORD = process.env.FINORA_LOCAL_PASSWORD || ('Local-' + crypto.randomBytes(6).toString('hex') + '-1');
const COMPANY = process.env.FINORA_LOCAL_COMPANY || 'شرکت آزمون محلی فینورا';

const auth = process.env.FINORA_ENV_AUTH || 'http://127.0.0.1:9999';
const signup = await fetch(auth + '/signup', {method: 'POST', headers: {'content-type': 'application/json'},
  body: JSON.stringify({email: EMAIL, password: PASSWORD})});
if (!signup.ok && signup.status !== 422) {
  console.error('signup failed', signup.status, (await signup.text()).slice(0, 200));
  process.exit(1);
}
const c = new pg.Client({host: '127.0.0.1', port: PORT, user: 'postgres', database: 'postgres'});
await c.connect();
const {rows: [u]} = await c.query('select id from auth.users where email=$1', [EMAIL]);
await c.query(`insert into public.profiles(id, username, role, email, full_name)
  values ($1,'owner_test','admin',$2,'مالک آزمون محلی')
  on conflict (id) do update set role='admin', email=excluded.email`, [u.id, EMAIL]);
const {rows: [o]} = await c.query(`select id from public.organizations where owner_user_id=$1 order by created_at limit 1`, [u.id]);
await c.query(`insert into public.organization_members(organization_id, user_id, status, is_owner)
  values ($1,$2,'active',true) on conflict do nothing`, [o.id, u.id]);
await c.query(`update public.licenses set plan='lifetime', status='active', ends_at='2099-01-01',
  modules='{full_suite}'::text[] where user_id=$1`, [u.id]);
await c.query(`update public.organizations set name=$1 where id=$2`, [COMPANY, o.id]);
await c.query(`insert into public.records(owner_id, organization_id, collection, id, data) values
  ($1,$2,'companies','C_LOCAL_1', jsonb_build_object('name',$3,'entityType','legal')),
  ($1,$2,'contacts','CT_LOCAL_1', '{"name":"مشتری آزمون","role":"customer"}'::jsonb)
  on conflict do nothing`, [u.id, o.id, COMPANY]);
await c.end();
fs.writeFileSync(ROOT + '/.env.local', `FINORA_ENV_EMAIL=${EMAIL}\nFINORA_ENV_PASSWORD=${PASSWORD}\nFINORA_ENV_COMPANY=${COMPANY}\n`);
console.log('دادهٔ ساختگی آماده شد؛ رمز تصادفی محلی در .env.local');
