const express = require('express');
const { z } = require('zod');
const crypto = require('crypto');
const authDefault = require('../auth/service');
const { createApiAuth } = require('../auth/api-middleware');
const sourcesDefault = require('../storage/source-store');
const settingsDefault = require('../storage/settings-store');
const opportunityDefault = require('../storage/opportunity-store');
const queueDefault = require('../storage/publish-queue-store');
const logDefault = require('../storage/publish-log-store');
const apiDefault = require('../storage/api-store');
const { testSource } = require('../sources/test-source');
const { buildOpportunityPost } = require('../presentation/telegram-post');
const { createTelegramClient, resetDefaultClient } = require('../integrations/telegram');
const cfg = require('../config');
const { getSupabaseClient, requireNoError } = require('../integrations/supabase');

const category = z.enum(['job','internship','scholarship','hackathon','event','opensource']);
const sourceSchema = z.object({ name:z.string().trim().min(1).max(160), type:z.enum(['html','rss','telegram','api','sitemap']).optional(), url:z.string().url(), enabled:z.boolean().optional(), categories:z.array(category).optional(), channel_id:z.string().uuid().nullable().optional(), interval_minutes:z.number().int().positive().max(10080).optional(), max_items_per_run:z.number().int().positive().max(500).optional(), freshness_hours:z.number().int().positive().max(8760).optional(), config:z.record(z.string(),z.unknown()).optional(), respect_robots:z.boolean().optional() }).strict();
const channelSchema = z.object({ name:z.string().trim().min(1).max(160), telegram_chat_id:z.string().trim().min(1).max(128), handle:z.string().trim().max(128).nullable().optional(), categories:z.array(category).optional(), enabled:z.boolean().optional(), max_posts_per_hour:z.number().int().positive().max(60).optional(), quiet_hours:z.record(z.string(),z.unknown()).nullable().optional(), follow_footer:z.string().max(1000).nullable().optional() }).strict();
const pagination = (query) => ({ limit:Math.min(Math.max(Number(query.limit)||50,1),100), offset:Math.max(Number(query.offset)||0,0) });
const secrets = new Set(['TELEGRAM_BOT_TOKEN','GEMINI_API_KEY','OPENROUTER_API_KEY','SUPABASE_SECRET_KEY','TICK_TOKEN','ADMIN_PASSWORD']);
const settingKeys = new Set(['automation_enabled','posting_enabled','dry_run','classification_keywords','ai_enabled','alerts_enabled','max_posts_per_run','TELEGRAM_BOT_TOKEN','GEMINI_API_KEY','OPENROUTER_API_KEY','TICK_TOKEN']);
const configValue=(config,key)=>({TELEGRAM_BOT_TOKEN:config.botToken,GEMINI_API_KEY:config.geminiKey,OPENROUTER_API_KEY:config.openRouterApiKey,TICK_TOKEN:config.tickToken}[key]);

function createApiRouter({ authService=authDefault, sources=sourcesDefault, settings=settingsDefault, opportunities=opportunityDefault, queue=queueDefault, logs=logDefault, api=apiDefault, scheduler, config=cfg }={}) {
  const router=express.Router();
  const auth=createApiAuth(authService);
  router.use(express.json({limit:'256kb'}));
  router.use(auth.session);
  const admin=[auth.requireAdmin,auth.csrf];
  const wrap=(fn)=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
  const db=()=>getSupabaseClient();

  router.post('/auth/login',wrap(async(req,res)=>{
    const parsed=z.object({email:z.string().email().max(254),password:z.string().min(1).max(200)}).safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:'Invalid request',details:parsed.error.issues});
    const result=await authService.login(parsed.data.email,parsed.data.password,req.ip);
    if(!result.ok)return res.status(result.limited?429:401).json({error:result.limited?'Too many attempts. Try again later.':'Invalid email or password'});
    res.set('Set-Cookie',`${auth.cookieName}=${encodeURIComponent(result.token)}; ${auth.cookieOptions}`);
    return res.json({user:result.user,csrfToken:result.csrfToken,expiresAt:result.expiresAt});
  }));
  router.post('/auth/logout',auth.requireSession,auth.csrf,wrap(async(req,res)=>{
    await authService.logout(req.adminSession); res.set('Set-Cookie',`${auth.cookieName}=; ${auth.clearCookieOptions}`); res.json({ok:true});
  }));
  router.get('/auth/me',auth.requireSession,(req,res)=>res.json({user:{id:req.adminSession.id,email:req.adminSession.email,role:req.adminSession.role},csrfToken:req.adminSession.csrfToken}));

  router.get('/dashboard',auth.requireSession,wrap(async(_req,res)=>res.json(await api.dashboard())));
  router.get('/sources',auth.requireSession,wrap(async(_req,res)=>res.json(await sources.listAll())));
  router.post('/sources',...admin,wrap(async(req,res)=>{const p=sourceSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Invalid source',details:p.error.issues});res.status(201).json(await sources.create(p.data));}));
  router.patch('/sources/:id',...admin,wrap(async(req,res)=>{const p=sourceSchema.partial().safeParse(req.body);if(!p.success)return res.status(400).json({error:'Invalid source',details:p.error.issues});const row=await sources.update(req.params.id,p.data);res.json(row);}));
  router.delete('/sources/:id',...admin,wrap(async(req,res)=>{await sources.remove(req.params.id);res.status(204).end();}));
  router.post('/sources/:id/test',...admin,wrap(async(req,res)=>{const source=await sources.get(req.params.id);if(!source)return res.status(404).json({error:'Source not found'});res.json(await testSource(source));}));
  router.post('/sources/:id/run',...admin,wrap(async(req,res)=>{const source=await sources.get(req.params.id);if(!source)return res.status(404).json({error:'Source not found'});await sources.markDueNow(source.id);scheduler?.tick('source-manual').catch(()=>{});res.status(202).json({accepted:true});}));
  router.post('/sources/:id/toggle',...admin,wrap(async(req,res)=>{const p=z.object({enabled:z.boolean()}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'enabled must be boolean'});res.json(await sources.update(req.params.id,{enabled:p.data.enabled}));}));

  const listQuery=z.object({status:z.string().optional(),category:category.optional(),source:z.string().uuid().optional(),q:z.string().max(160).optional(),from:z.string().datetime().optional(),to:z.string().datetime().optional(),reject_code:z.string().max(80).optional(),limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).default(0)});
  const listOpportunities=(publicOnly=false)=>wrap(async(req,res)=>{const p=listQuery.safeParse(req.query);if(!p.success)return res.status(400).json({error:'Invalid filters',details:p.error.issues});const result=await api.listOpportunities({...p.data,publishedOnly:publicOnly});if(publicOnly)res.set('Cache-Control','public, max-age=60, stale-while-revalidate=300');res.json(result);});
  router.get('/opportunities',auth.requireSession,listOpportunities());
  router.get('/public/opportunities',listOpportunities(true));
  router.get('/opportunities/:id/preview',auth.requireSession,wrap(async(req,res)=>{const row=await api.opportunity(req.params.id);if(!row)return res.status(404).json({error:'Opportunity not found'});res.json(render(row,config));}));
  router.get('/opportunities/:id',auth.requireSession,wrap(async(req,res)=>{const row=await api.opportunity(req.params.id);if(!row)return res.status(404).json({error:'Opportunity not found'});res.json({...row,preview:render(row,config),events:await api.eventsForOpportunity(row.id)});}));
  const editOpportunity=z.object({category:category.optional(),data:z.record(z.string(),z.unknown()).optional(),apply:z.record(z.string(),z.unknown()).optional(),deadline:z.string().date().nullable().optional(),reject_reason:z.string().max(2000).nullable().optional()}).strict();
  router.patch('/opportunities/:id',...admin,wrap(async(req,res)=>{const p=editOpportunity.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Invalid opportunity',details:p.error.issues});const old=await api.opportunity(req.params.id);if(!old)return res.status(404).json({error:'Opportunity not found'});const data={...old.data,...(p.data.data||{})};const apply={...old.apply,...(p.data.apply||{})};data.apply=apply;const row=await api.saveOpportunity(old.id,{...p.data,data,apply,rendered:buildOpportunityPost(p.data.category||old.category,data,{url:old.source_url,source:'BikatTech'},config.channelHandle)});res.json(row);}));
  router.post('/opportunities',...admin,wrap(async(req,res)=>{const p=z.object({category,data:z.record(z.string(),z.unknown()),apply:z.record(z.string(),z.unknown()).default({}),source_url:z.string().url(),deadline:z.string().date().nullable().optional()}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'Invalid opportunity',details:p.error.issues});const canonical=new URL(p.data.source_url);canonical.hash='';const key=crypto.createHash('sha256').update(`${p.data.category}:${canonical.toString()}`).digest('hex');const row=await api.createOpportunity({category:p.data.category,source_url:p.data.source_url,canonical_url:canonical.toString(),dedupe_key:key,status:'discovered',extraction_method:'manual',data:p.data.data,apply:p.data.apply,deadline:p.data.deadline||null});res.status(201).json(row);}));
  router.post('/opportunities/:id/publish',...admin,wrap(async(req,res)=>{const p=z.object({channel_ids:z.array(z.string().uuid()).min(1).optional(),channel_id:z.string().uuid().optional()}).refine(v=>v.channel_ids||v.channel_id).safeParse(req.body);if(!p.success)return res.status(400).json({error:'Select at least one channel',details:p.error.issues});const row=await api.opportunity(req.params.id);if(!row)return res.status(404).json({error:'Opportunity not found'});const ids=p.data.channel_ids||[p.data.channel_id];const results=[];for(const id of ids){results.push(await queue.enqueueOpportunity(row.id,row.category,id));}res.status(202).json({queued:results});}));
  router.post('/opportunities/:id/requeue',...admin,wrap(async(req,res)=>{const row=await api.opportunity(req.params.id);if(!row)return res.status(404).json({error:'Opportunity not found'});await api.updateQueue(row.id,{status:'queued',attempts:0,next_attempt_at:new Date().toISOString(),last_error:null});await opportunities.updateStatus(row.id,'queued');res.status(202).json({queued:true});}));
  router.post('/opportunities/:id/reject',...admin,wrap(async(req,res)=>{const p=z.object({reason:z.string().trim().min(1).max(2000)}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'A rejection reason is required'});const row=await api.opportunity(req.params.id);if(!row)return res.status(404).json({error:'Opportunity not found'});res.json(await api.saveOpportunity(row.id,{status:'rejected',reject_reason:p.data.reason}));}));
  router.post('/opportunities/:id/restore',...admin,wrap(async(req,res)=>{const row=await api.opportunity(req.params.id);if(!row)return res.status(404).json({error:'Opportunity not found'});res.json(await api.saveOpportunity(row.id,{status:'discovered',reject_reason:null,reject_code:null}));}));

  router.get('/channels',auth.requireSession,wrap(async(_req,res)=>res.json(await api.listChannels())));
  router.post('/channels',...admin,wrap(async(req,res)=>{const p=channelSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Invalid channel',details:p.error.issues});const {data,error}=await db().from('channels').insert(p.data).select('*').single();requireNoError(error,'channel create');res.status(201).json(data);}));
  router.patch('/channels/:id',...admin,wrap(async(req,res)=>{const p=channelSchema.partial().safeParse(req.body);if(!p.success)return res.status(400).json({error:'Invalid channel',details:p.error.issues});const {data,error}=await db().from('channels').update(p.data).eq('id',req.params.id).select('*').maybeSingle();requireNoError(error,'channel update');if(!data)return res.status(404).json({error:'Channel not found'});res.json(data);}));
  router.delete('/channels/:id',...admin,wrap(async(req,res)=>{const {error}=await db().from('channels').delete().eq('id',req.params.id);requireNoError(error,'channel delete');res.status(204).end();}));
  router.post('/channels/:id/verify',...admin,wrap(async(req,res)=>{const {data,error}=await db().from('channels').select('*').eq('id',req.params.id).maybeSingle();requireNoError(error,'channel lookup');if(!data)return res.status(404).json({error:'Channel not found'});const tg=createTelegramClient({...config,channelId:data.telegram_chat_id,channelHandle:data.handle||config.channelHandle});const result=await tg.checkChannelAdmin();res.json({ok:true,chat:{id:result.chat.id,title:result.chat.title},bot:{id:result.bot.id,username:result.bot.username},canPost:result.member.can_post_messages!==false});}));

  router.get('/settings',auth.requireSession,wrap(async(_req,res)=>{const response={};for(const key of settingKeys){const fallback=key==='posting_enabled'?config.postingEnabled:key==='dry_run'?config.dryRun:key==='ai_enabled'?config.geminiEnabled:key==='max_posts_per_run'?config.maxPostsPerRun:undefined;const value=await settings.get(key,fallback);response[key]=secrets.has(key)?{configured:Boolean(value)}:value;}for(const key of secrets)if(settingKeys.has(key)){const value=await settings.get(key,configValue(config,key));response[key]={configured:Boolean(value)};}res.json(response);}));
  router.patch('/settings',...admin,wrap(async(req,res)=>{const p=z.record(z.string(),z.unknown()).safeParse(req.body);if(!p.success)return res.status(400).json({error:'Settings must be an object'});const boolKeys=new Set(['automation_enabled','posting_enabled','dry_run','ai_enabled','alerts_enabled']);for(const [key,value] of Object.entries(p.data)){if(!settingKeys.has(key))return res.status(400).json({error:`Unsupported setting: ${key}`});if(boolKeys.has(key)&&typeof value!=='boolean')return res.status(400).json({error:`${key} must be boolean`});if(secrets.has(key)&&typeof value!=='string')return res.status(400).json({error:`${key} must be a string`});if(key==='max_posts_per_run'&&(!Number.isInteger(value)||value<1||value>50))return res.status(400).json({error:'max_posts_per_run must be an integer from 1 to 50'});if(key==='classification_keywords'&&(!value||typeof value!=='object'||Array.isArray(value)))return res.status(400).json({error:'classification_keywords must be an object'});if(key==='posting_enabled'&&value&&(!config.botToken||config.dryRun))return res.status(400).json({error:'Configure the Telegram bot and disable dry-run before enabling posting'});}for(const [key,value] of Object.entries(p.data)){if(secrets.has(key)&&value==='')continue;await settings.set(key,value);if(key==='posting_enabled')config.postingEnabled=value;if(key==='dry_run'){config.dryRun=value;if(value)config.postingEnabled=false;else if(!Object.hasOwn(p.data,'posting_enabled'))config.postingEnabled=Boolean(await settings.get('posting_enabled',false))&&Boolean(config.botToken);}if(key==='ai_enabled')config.geminiEnabled=value;if(key==='max_posts_per_run')config.maxPostsPerRun=value;if(key==='TELEGRAM_BOT_TOKEN'){config.botToken=value;resetDefaultClient();}if(key==='GEMINI_API_KEY')config.geminiKey=value;if(key==='OPENROUTER_API_KEY')config.openRouterApiKey=value;if(key==='TICK_TOKEN')config.tickToken=value;}res.json({ok:true});}));
  router.get('/runs',auth.requireSession,wrap(async(req,res)=>{const p=pagination(req.query);res.json(await api.listRuns(p.limit,p.offset));}));
  router.get('/runs/:id',auth.requireSession,wrap(async(req,res)=>{const row=await api.run(req.params.id);if(!row)return res.status(404).json({error:'Run not found'});res.json(row);}));
  router.get('/logs',auth.requireSession,wrap(async(req,res)=>{const p=pagination(req.query);let rows=await logs.recent(p.limit);if(req.query.status)rows=rows.filter(r=>r.status===req.query.status);res.json({items:rows,total:rows.length});}));
  router.get('/health',auth.requireSession,wrap(async(_req,res)=>{let dbOk=false,telegram={configured:Boolean(config.botToken),ok:null},heartbeat=null;try{const result=await db().from('settings').select('key').limit(1);requireNoError(result.error,'database health');dbOk=true;heartbeat=await settings.get('scheduler_heartbeat');}catch{}if(config.botToken&&config.channelId){try{const tg=createTelegramClient(config);await tg.getBot();telegram.ok=true;}catch{telegram.ok=false;}}let sourcesList=[],queueCount=0;try{sourcesList=await sources.listAll();const {count,error}=await db().from('publish_queue').select('id',{count:'exact',head:true}).eq('status','queued');requireNoError(error,'queue health');queueCount=count||0;}catch{}res.json({ok:dbOk,db:dbOk,telegram,heartbeat:{at:heartbeat,status:heartbeat&&Date.now()-Date.parse(heartbeat)<180000?'healthy':'stale'},sources:sourcesList.map(({id,name,status,next_run_at})=>({id,name,status,next_run_at})),queue:{queued:queueCount}});}));
  router.post('/automation/run-all',...admin,wrap(async(_req,res)=>{if(!scheduler)return res.status(503).json({error:'Scheduler unavailable'});scheduler.tick('admin-run-all').catch(()=>{});res.status(202).json({accepted:true});}));
  router.post('/automation/pause',...admin,wrap(async(_req,res)=>{await settings.set('automation_enabled',false);res.json({automation_enabled:false});}));
  router.post('/automation/resume',...admin,wrap(async(_req,res)=>{await settings.set('automation_enabled',true);res.json({automation_enabled:true});}));
  router.use((err,_req,res,_next)=>{console.error(`[api] ${err.message}`);res.status(500).json({error:'Internal server error'});});
  return router;
}

function render(row,config){return buildOpportunityPost(row.category,row.data||{},{url:row.source_url,source:'BikatTech'},config.channelHandle);}
module.exports={createApiRouter};
