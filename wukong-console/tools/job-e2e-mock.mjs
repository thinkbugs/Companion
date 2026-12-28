import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const root='C:/Users/戎耀会/Documents/codex/ubtrobot/wukong-console';
const db=require(root+'/server/db');const{now,randomToken,sha256}=require(root+'/server/util');
const admin=db.get("SELECT * FROM users WHERE status='active' ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id LIMIT 1");
const sid=randomToken(32),csrf=randomToken(24);
db.run('INSERT INTO admin_sessions (id,user_id,csrf,ip,ua,created_at,expires_at) VALUES (?,?,?,?,?,?,?)',sha256(sid),admin.id,csrf,'127.0.0.1','job-e2e',now(),now()+3600000);
const H={Cookie:'wc_sid='+sid,'x-csrf-token':csrf,'content-type':'application/json'};
async function call(path,opt={}){const r=await fetch('http://127.0.0.1:8801'+path,{method:opt.method||'GET',headers:H,body:opt.body?JSON.stringify(opt.body):undefined});const d=await r.json().catch(()=>({}));return{status:r.status,data:d};}
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
try{
 const jobs=await call('/api/jobs');console.log('jobs',jobs.status,jobs.data.jobs&&jobs.data.jobs.map(j=>j.code));
 const tools=await call('/api/job-tools');console.log('tools',tools.status,tools.data.tools&&tools.data.tools.length);
 const start=await call('/api/job-sessions',{method:'POST',body:{jobCode:'receptionist',deviceId:1,params:{mock:true}}});
 const id=start.data.session&&start.data.session.id;console.log('start',start.status,id,start.data.session&&start.data.session.status);
 let s=null;
 for(let i=0;i<30;i++){await sleep(500);const r=await call('/api/job-sessions/'+id);s=r.data.session;if(s&&['waiting_approval','completed','failed'].includes(s.status))break;}
 console.log('pausedAt',s&&s.status,'steps',s&&s.steps.map(x=>x.seq+':'+x.status).join(','));
 const ap=await call('/api/job-approvals?status=pending');console.log('pendingApprovals',ap.data.approvals&&ap.data.approvals.length,ap.data.approvals&&ap.data.approvals[0]&&ap.data.approvals[0].title);
 if(ap.data.approvals&&ap.data.approvals[0]){
  const dec=await call('/api/job-approvals/'+ap.data.approvals[0].id+'/decide',{method:'POST',body:{decision:'approved',note:'e2e approve'}});console.log('decide',dec.status,dec.data.approval&&dec.data.approval.status);
 }
 for(let i=0;i<30;i++){await sleep(500);const r=await call('/api/job-sessions/'+id);s=r.data.session;if(s&&['completed','failed','aborted'].includes(s.status))break;}
 console.log('final',s&&s.status,'error',s&&s.error,'resume',s&&s.resume_count);
 const ev=await call('/api/job-sessions/'+id+'/events?since=0');console.log('events',ev.status,ev.data.events&&ev.data.events.length,ev.data.events&&ev.data.events.map(e=>e.type).join(','));
 const metrics=await call('/api/job-metrics');console.log('metrics',metrics.status,JSON.stringify(metrics.data.sessions));
}catch(e){console.error('E2E_ERR',e.message)}finally{db.run('DELETE FROM admin_sessions WHERE id=?',sha256(sid));}
