import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const root='C:/Users/戎耀会/Documents/codex/ubtrobot/wukong-console';
const db=require(root+'/server/db');const{now,randomToken,sha256}=require(root+'/server/util');
const owner=db.get("SELECT u.id FROM app_users u JOIN app_device_members m ON m.user_id=u.id WHERE m.device_id=1 AND u.status='active' ORDER BY CASE m.relation WHEN 'owner' THEN 0 ELSE 1 END LIMIT 1");
const token=randomToken(32);
db.run('INSERT INTO app_sessions (id,user_id,token_hash,expires_at,ip,ua,created_at,auth_method) VALUES (?,?,?,?,?,?,?,?)',token.slice(0,24),owner.id,sha256(token),now()+3600000,'127.0.0.1','job-app-e2e',now(),'password');
const H={'x-app-token':token,'content-type':'application/json'};
const BASE='http://127.0.0.1:8801';
async function call(p,opt={}){const r=await fetch(BASE+p,{method:opt.method||'GET',headers:H,body:opt.body?JSON.stringify(opt.body):undefined});const d=await r.json().catch(()=>({}));return{status:r.status,data:d};}
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
try{
 const jobs=await call('/api/app/v1/jobs');console.log('jobs',jobs.status,jobs.data.jobs&&jobs.data.jobs.map(j=>j.code));
 const ov=await call('/api/app/v1/me/overview');console.log('overview',ov.status,'activeJobs',ov.data.activeJobs,'pendingApprovals',ov.data.pendingApprovals);
 const st=await call('/api/app/v1/jobs/receptionist/start',{method:'POST',body:{deviceId:1,params:{mock:true},goal:'小程序启动接待'}});
 const id=st.data.session&&st.data.session.id;console.log('start',st.status,id,st.data.session&&st.data.session.status);
 let s;
 for(let i=0;i<30;i++){await sleep(500);const r=await call('/api/app/v1/job-sessions/'+id);s=r.data.session;if(s&&['waiting_approval','completed','failed'].includes(s.status))break;}
 console.log('state',s&&s.status);
 const ap=await call('/api/app/v1/job-approvals?status=pending');const a=ap.data.approvals&&ap.data.approvals[0];console.log('approvals',ap.status,ap.data.approvals&&ap.data.approvals.length,a&&a.title);
 if(a){const d=await call('/api/app/v1/job-approvals/'+a.id+'/decide',{method:'POST',body:{decision:'approved',note:'app approve'}});console.log('decide',d.status,d.data.approval&&d.data.approval.status);}
 for(let i=0;i<30;i++){await sleep(500);const r=await call('/api/app/v1/job-sessions/'+id);s=r.data.session;if(s&&['completed','failed','aborted'].includes(s.status))break;}
 console.log('final',s&&s.status,s&&s.error);
 const ev=await call('/api/app/v1/job-sessions/'+id+'/events?since=0');console.log('events',ev.status,ev.data.events&&ev.data.events.length);
 const ov2=await call('/api/app/v1/me/overview');console.log('overview2',ov2.status,'activeJobs',ov2.data.activeJobs,'pendingApprovals',ov2.data.pendingApprovals);
}finally{db.run('DELETE FROM app_sessions WHERE id=?',token.slice(0,24));}
