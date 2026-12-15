import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import appModule from '../src/web/app.js';
const { createApp } = appModule;
import configDefault from '../src/config.js';

function fixture(role='admin', config=configDefault) {
  const token='session-token'; const csrf='csrf-secret'; const settingsValues=new Map([['TELEGRAM_BOT_TOKEN','private-token']]);
  const authService={
    async resolveSession(value){return value===token?{id:'u1',email:'admin@example.com',role,csrfToken:csrf,tokenHash:'hash'}:null;},
    async login(email,password){return email==='admin@example.com'&&password==='password'?{ok:true,token,csrfToken:csrf,expiresAt:'later',user:{id:'u1',email,role}}:{ok:false};},
    async logout(){},
  };
  const settings={async get(key,fallback=null){return settingsValues.has(key)?settingsValues.get(key):fallback;},async set(key,value){settingsValues.set(key,value);}};
  const sources={async listAll(){return[];},async create(value){return value;},async update(id,value){return{id,...value};},async remove(){},async get(){return null;},async markDueNow(){}};
  const api={async dashboard(){return{counts:{}};},async listOpportunities(filters){return{items:[],total:0,filters};},async opportunity(){return null;},async listChannels(){return[];},async listRuns(){return{items:[],total:0};},async run(){return null;}};
  const app=createApp({settings:config,apiDependencies:{authService,settings,sources,api}});
  return {app,token,csrf,settingsValues};
}
const cookie=(token)=>`bikat_session=${token}`;

test('API login validates input, sets HttpOnly session cookie and exposes session identity',async()=>{
  const f=fixture();
  const invalid=await request(f.app).post('/api/auth/login').send({email:'nope',password:''});
  assert.equal(invalid.status,400);
  const login=await request(f.app).post('/api/auth/login').send({email:'admin@example.com',password:'password'});
  assert.equal(login.status,200); assert.match(login.headers['set-cookie'][0],/HttpOnly/); assert.equal(login.body.csrfToken,f.csrf);
  const me=await request(f.app).get('/api/auth/me').set('Cookie',cookie(f.token));
  assert.equal(me.status,200); assert.equal(me.body.user.email,'admin@example.com');
});

test('protected API rejects missing sessions and enforces CSRF for mutations',async()=>{
  const f=fixture();
  assert.equal((await request(f.app).get('/api/sources')).status,401);
  const noCsrf=await request(f.app).post('/api/sources').set('Cookie',cookie(f.token)).send({name:'Feed',url:'https://example.com'});
  assert.equal(noCsrf.status,403);
  const withCsrf=await request(f.app).post('/api/sources').set('Cookie',cookie(f.token)).set('x-csrf-token',f.csrf).send({name:'Feed',url:'https://example.com'});
  assert.equal(withCsrf.status,201);
});

test('source API accepts the Afriwork adapter type',async()=>{
  const f=fixture();
  const result=await request(f.app).post('/api/sources')
    .set('Cookie',cookie(f.token))
    .set('x-csrf-token',f.csrf)
    .send({name:'Afriwork',type:'afriwork',url:'https://afriworket.com/jobs',enabled:true});
  assert.equal(result.status,201);
  assert.equal(result.body.type,'afriwork');
});

test('viewer sessions cannot perform admin mutations',async()=>{
  const f=fixture('viewer');
  const result=await request(f.app).post('/api/automation/pause').set('Cookie',cookie(f.token)).set('x-csrf-token',f.csrf);
  assert.equal(result.status,403);
});

test('settings secret values are write-only and unconfigured settings are metadata',async()=>{
  const f=fixture();
  const result=await request(f.app).get('/api/settings').set('Cookie',cookie(f.token));
  assert.equal(result.status,200); assert.deepEqual(result.body.TELEGRAM_BOT_TOKEN,{configured:true});
  assert.equal(JSON.stringify(result.body).includes('private-token'),false);
});

test('AI settings require an enabled provider and persist editable model identifiers',async()=>{
  const config={...configDefault,geminiKey:'',geminiModel:'',openRouterApiKey:'',openRouterModel:'',openRouterEnabled:false};
  const f=fixture('admin',config);
  const rejected=await request(f.app).patch('/api/settings').set('Cookie',cookie(f.token)).set('x-csrf-token',f.csrf).send({ai_enabled:true});
  assert.equal(rejected.status,400);
  const saved=await request(f.app).patch('/api/settings').set('Cookie',cookie(f.token)).set('x-csrf-token',f.csrf).send({ai_enabled:true,GEMINI_API_KEY:'fixture-key',GEMINI_MODEL:'gemini-test-model'});
  assert.equal(saved.status,200);
  assert.equal(config.geminiEnabled,true);
  assert.equal(config.geminiModel,'gemini-test-model');
  const result=await request(f.app).get('/api/settings').set('Cookie',cookie(f.token));
  assert.deepEqual(result.body.GEMINI_API_KEY,{configured:true});
  assert.equal(result.body.GEMINI_MODEL,'gemini-test-model');
  assert.equal(JSON.stringify(result.body).includes('fixture-key'),false);
});

test('opportunity filters and mutation bodies return structured validation errors',async()=>{
  const f=fixture();
  const invalid=await request(f.app).get('/api/opportunities?limit=1000').set('Cookie',cookie(f.token));
  assert.equal(invalid.status,400);
  const invalidEdit=await request(f.app).patch('/api/opportunities/id').set('Cookie',cookie(f.token)).set('x-csrf-token',f.csrf).send({unexpected:true});
  assert.equal(invalidEdit.status,400);
});

test('public opportunity API caches results and filters to published entries',async()=>{
  const f=fixture();
  const result=await request(f.app).get('/api/public/opportunities');
  assert.equal(result.status,200); assert.match(result.headers['cache-control'],/max-age=60/); assert.equal(result.body.filters.publishedOnly,true);
});
