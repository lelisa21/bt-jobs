import { test, expect } from '@playwright/test';

test('admin can add and test a source, review a rejected listing, edit it and queue it through a fake Telegram client', async ({ page }) => {
  let signedIn = false;
  let source: any = null;
  let fakeTelegramDeliveries = 0;
  const fakeTelegramClient = { async sendMessage() { fakeTelegramDeliveries++; return { message_id: 42, chat: { id: '@fake-channel' } }; } };
  const channel = { id:'channel-1', name:'BikatTech Test', telegram_chat_id:'@fake-channel', handle:'@fake', categories:['job'], enabled:true, max_posts_per_hour:6 };
  const rejected = { id:'opp-1', category:'job', status:'rejected', reject_code:'MISSING_REQUIREMENTS', reject_reason:'Required application details were missing.', source_url:'https://example.test/jobs/frontend', first_seen_at:'2026-12-01T09:00:00.000Z', data:{title:'Frontend Developer',company:'Example Labs',location:'Addis Ababa',overview:'Build web products.',requirements:['React experience']}, apply:{instructions:'Apply on the original listing.'} };
  await page.route('**/api/**', async route => {
    const req=route.request(); const url=new URL(req.url()); const path=url.pathname.replace(/^\/api/,''); const method=req.method();
    const json=(data:any,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
    if(path==='/auth/me') return signedIn?json({user:{id:'admin-1',email:'owner@example.com',role:'admin'},csrfToken:'test-csrf'}):json({error:'Authentication required'},401);
    if(path==='/auth/login'&&method==='POST'){signedIn=true;return json({user:{id:'admin-1',email:'owner@example.com',role:'admin'},csrfToken:'test-csrf',expiresAt:'later'});}
    if(path==='/auth/logout'){signedIn=false;return json({ok:true});}
    if(!signedIn)return json({error:'Authentication required'},401);
    if(path==='/dashboard')return json({counts:{opportunities:1,sources:source?1:0,queued:0},last24h:1,last7d:0,lastRun:null});
    if(path==='/settings')return json({automation_enabled:true,posting_enabled:false,dry_run:false,ai_enabled:false,max_posts_per_run:5,classification_keywords:{},TELEGRAM_BOT_TOKEN:{configured:true}});
    if(path==='/health')return json({db:true,telegram:{configured:true,ok:true},heartbeat:{status:'healthy',at:new Date().toISOString()},sources:source?[{id:source.id,name:source.name,status:'healthy',next_run_at:null}]:[]});
    if(path==='/sources'&&method==='GET')return json(source?[source]:[]);
    if(path==='/sources'&&method==='POST'){source={id:'source-1',...req.postDataJSON(),enabled:false,status:'unknown',categories:['job']};return json(source,201);}
    if(path==='/sources/source-1'&&method==='PATCH'){source={...source,...req.postDataJSON()};return json(source);}
    if(path==='/sources/source-1/test')return json({listed:1,previews:[{url:'https://example.test/jobs/frontend',title:'Frontend Developer',extracted:true,preview:{title:'Frontend Developer',company:'Example Labs'}}]});
    if(path==='/opportunities'&&method==='GET')return json({items:[rejected],total:1});
    if(path==='/opportunities/opp-1'&&method==='GET')return json({...rejected,preview:{messages:[{text:'<b>Frontend Developer</b>\nBuild web products.'}]},events:[]});
    if(path==='/opportunities/preview'&&method==='POST')return json({messages:[{text:`<b>${req.postDataJSON().data.title}</b>\nBuild web products.`}]});
    if(path==='/opportunities/opp-1'&&method==='PATCH')return json({...rejected,...req.postDataJSON(),status:'discovered'});
    if(path==='/channels')return json([channel]);
    if(path==='/opportunities/opp-1/publish'&&method==='POST'){const delivered=await fakeTelegramClient.sendMessage();return json({queued:[{enqueued:1}],fakeTelegram:delivered},202);}
    return json({error:`Unmocked API route: ${method} ${path}`},500);
  });

  await page.goto('/admin/login');
  await page.getByLabel('Email').fill('owner@example.com');
  await page.getByLabel('Password').fill('test-password');
  await page.getByRole('button',{name:'Sign in'}).click();
  await expect(page.getByRole('heading',{name:'Overview'})).toBeVisible();

  await page.getByRole('link',{name:'Sources',exact:true}).click();
  await page.getByRole('link',{name:'Add source'}).click();
  await page.getByLabel('Name').fill('Example test feed');
  await page.getByLabel('URL').fill('https://example.test/jobs');
  await page.getByRole('button',{name:'Test source'}).click();
  await expect(page.getByText('1 item(s) listed')).toBeVisible();
  await expect(page.getByText('Frontend Developer',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Save source'}).click();
  await expect(page.getByText('Example test feed')).toBeVisible();

  await page.getByRole('link',{name:'Opportunities',exact:true}).click();
  await page.getByRole('tab',{name:'Rejected'}).click();
  await expect(page.getByText('MISSING_REQUIREMENTS')).toBeVisible();
  await page.getByRole('link',{name:'Review & edit'}).click();
  await expect(page.getByRole('heading',{name:'Frontend Developer'})).toBeVisible();
  await page.getByLabel('Title').fill('Senior Frontend Developer');
  await expect(page.getByText('Senior Frontend Developer',{exact:true}).first()).toBeVisible();
  await page.getByRole('button',{name:'Publish now'}).click();
  await expect(page.getByText('Added to the publish queue.')).toBeVisible();
  expect(fakeTelegramDeliveries).toBe(1);
});
