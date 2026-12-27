// پل HTTP شبیه PostgREST روی PostgreSQL واقعی، برای سنجش «از رابط تا سرور».
//
// چرا این فایل وجود دارد: آزمون مرورگری با شبیه‌ساز فقط قرارداد کلاینت را
// می‌سنجد. آزمون PGlite فقط SQL را. برای ادعای «سند و انبار در سرور اتمیک‌اند»
// باید مرورگر واقعی به همان دیتابیس واقعی وصل شود.
//
// دامنهٔ امنیتی: فقط کلاستر دورریختنی محلی/CI. JWT با HMAC و رازِ همان اجرا
// ساخته می‌شود؛ auth.uid() از claim خوانده می‌شود، نه از پارامتر ورودی.
import http from 'node:http';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';

const b64u=(b)=>Buffer.from(b).toString('base64url');

export function signJwt(payload,secret){
  const head=b64u(JSON.stringify({alg:'HS256',typ:'JWT'}));
  const body=b64u(JSON.stringify(payload));
  const sig=crypto.createHmac('sha256',secret).update(head+'.'+body).digest('base64url');
  return head+'.'+body+'.'+sig;
}

// نقش‌های Supabase + auth.uid() از claim، بدون set_config دستی.
export const AUTH_BOOTSTRAP = `
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then
    create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create schema if not exists private;
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid $$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', 'anon') $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.jwt', true), '')::jsonb,
    nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
`;

// اجرای یک دستور به‌عنوان نقش authenticated با claim مشخص، در تراکنش خودش.
function psql(sql,{env,db,user='postgres'}={}){
  return new Promise((resolve)=>{
    const args=['-X','-q','-A','-t','-v','ON_ERROR_STOP=0','-U',user,'-d',db,'-c',sql];
    const p=spawn('psql',args,{env});
    let out='',err='';
    p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);
    p.on('close',code=>resolve({code,out,err}));
  });
}

export function createBridge({pgEnv,db,jwtSecret,users}){
  const server=http.createServer(async(req,res)=>{
    const send=(status,body,headers={})=>{
      res.writeHead(status,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*',
        'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*',...headers});
      res.end(body===undefined?'':JSON.stringify(body));
    };
    if(req.method==='OPTIONS')return send(204);
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const url=new URL(req.url,'http://127.0.0.1');
    const auth=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
    const body=raw?JSON.parse(raw):null;

    // ---- auth: شناسه کاربر از توکن امضاشده، نه از بدنه ----
    if(url.pathname==='/bridge/token'){
      const who=(body&&body.user)||'';
      if(!users[who])return send(401,{error:'unknown user'});
      return send(200,{access_token:signJwt({sub:users[who],role:'authenticated',aud:'authenticated'},jwtSecret)});
    }
    if(!auth)return send(401,{message:'missing token'});
    const parts=auth.split('.');
    const expect=crypto.createHmac('sha256',jwtSecret).update(parts[0]+'.'+parts[1]).digest('base64url');
    if(parts.length!==3||expect!==parts[2])return send(401,{message:'bad signature'});
    const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString());
    const uid=claims.sub;
    if(!uid)return send(401,{message:'no sub'});

    const prelude=`begin; select set_config('request.jwt.claim.sub','${uid}',true);
      select set_config('request.jwt.claim.role','authenticated',true);
      set local role authenticated;`;

    // ---- RPC: finora_* ----
    if(url.pathname.startsWith('/bridge/rpc/')){
      const fn=url.pathname.split('/').pop();
      if(!/^finora_[a-z0-9_]+$/.test(fn))return send(400,{message:'bad rpc name'});
      const args=Object.entries(body||{}).map(([k,v])=>{
        const lit=typeof v==='object'&&v!==null?JSON.stringify(v).replace(/'/g,"''"):String(v).replace(/'/g,"''");
        return `'${lit}'`;
      });
      // نام‌های پارامتر از کلیدهای بدنه، به‌صورت صریح: f(p_x => '...')
      // PostgREST پارامترها را از نوعِ ستون تابع می‌فهمد؛ این‌جا نوع صریح می‌دهیم
      // تا توابع هم‌نام (overload) بدون ابهام انتخاب شوند.
      const TYPES={p_event:'jsonb',p_payload:'jsonb',p_upserts:'jsonb',p_deletes:'jsonb',
        p_snapshot:'jsonb',p_decision:'jsonb',p_patch:'jsonb'};
      const named=Object.keys(body||{}).map((k,i)=>`${k} => ${args[i]}${TYPES[k]?'::'+TYPES[k]:''}`).join(', ');
      // PostgREST با نام تابع و پارامترهای داده‌شده فراخوانی می‌کند و overload
      // هم‌نام را با نبودِ پارامترهای دیگر رد می‌کند؛ توابعی که با این نام
      // ابهام دارند باید صریح نوشته شوند.
      const sigMap=globalThis.__FINORA_RPC_SIG||{};
      const sig=sigMap[fn];
      // sig باید فقط نوع‌ها باشد، نه نام کامل با اسکیما
      // برای رفع ابهام overload، پارامترها را با نوع صریح می‌نویسیم:
      // finora_sync_records(p_upserts::jsonb, p_deletes::jsonb)
      const call=sig?`${fn}(${named})`:`${fn}(${named})`;
      const sql=`${prelude} select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) from ${call} r; commit;`;
      const r=await psql(sql,{env:pgEnv,db});
      if(r.err&&/ERROR|FATAL/.test(r.err)){
        const m=r.err.match(/(FINORA_[A-Z_]+)[^\n]*/);
        const code=r.err.match(/SQLSTATE|\b(22023|42501|23505|P0001)\b/);
        return send(400,{message:(m?m[0]:r.err.split('\n')[0]).trim(),code:code?code[1]:'P0001',details:r.err.split('\n').slice(0,12).join(' | ').slice(0,1200)});
      }
      const line=(r.out||'').trim().split('\n').filter(Boolean).pop()||'[]';
      let rows=[];try{rows=JSON.parse(line)}catch{rows=[]}
      const value=Array.isArray(rows)?(rows.length?rows[0]:null):rows;
      return send(200,value);
    }

    // ---- REST read: /bridge/rest/records?select=...&order=...&offset=&limit= ----
    if(url.pathname==='/bridge/rest/records'&&req.method==='GET'){
      const select=url.searchParams.get('select')||'collection,id,data';
      const offset=Number(url.searchParams.get('offset')||0);
      const limit=Number(url.searchParams.get('limit')||1000);
      const cols=select.split(',').map(c=>c.trim()).filter(c=>/^[a-z_]+$/.test(c));
      const order=['collection','id'];
      const sql=`${prelude} select coalesce(jsonb_agg(t),'[]'::jsonb) from (
        select ${cols.join(',')} from public.records
        order by ${order.join(',')} offset ${offset} limit ${limit}) t; commit;`;
      const r=await psql(sql,{env:pgEnv,db});
      if(r.err&&/ERROR|FATAL/.test(r.err))return send(400,{message:r.err.split('\n')[0]});
      const line=(r.out||'').trim().split('\n').filter(Boolean).pop()||'[]';
      let rows=[];try{rows=JSON.parse(line)}catch{rows=[]}
      return send(200,rows);
    }

    // ---- REST write: POST /bridge/rest/records {rows:[{collection,id,data}]} ----
    if(url.pathname==='/bridge/rest/records'&&req.method==='POST'){
      const rows=(body&&body.rows)||[];
      const payload=rows.map(r=>({collection:String(r.collection),id:String(r.id),data:r.data}));
      // ثبت رکورد با سازمان کاربر (همان چیزی که مسیر واقعی می‌نویسد).
      const sql=`${prelude}
        with org as (select organization_id from public.licenses where user_id='${uid}' limit 1)
        insert into public.records(owner_id,organization_id,collection,id,data)
        select '${uid}', (select organization_id from org), x.collection, x.id, x.data
        from jsonb_to_recordset('${JSON.stringify(payload).replace(/'/g,"''")}'::jsonb)
        as x(collection text, id text, data jsonb)
        on conflict do nothing;
        commit;`;
      const r=await psql(sql,{env:pgEnv,db});
      if(r.err&&/ERROR|FATAL/.test(r.err))return send(400,{message:r.err.split('\n')[0]});
      return send(200,{ok:true});
    }
    return send(404,{message:'not found'});
  });
  return server;
}
