import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import express from "express";
import { chromium } from "playwright";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ugur-design-"));
const password = randomBytes(18).toString("base64url");
Object.assign(process.env, { NODE_ENV:"test", DATA_DIR:dir, UPLOADS_DIR:path.join(dir,"uploads"), DB_DRIVER:"sqlite", DB_AUTO_MIGRATE:"on", JWT_SECRET:randomBytes(32).toString("hex"), BOOTSTRAP_ADMIN_PASSWORD:password });
for (const key of ["MYSQL_HOST","MYSQL_SOCKET","MYSQL_USER","MYSQL_PASSWORD","MYSQL_DATABASE","MYSQL_PORT","VERCEL","TELEGRAM_BOT_TOKEN","TELEGRAM_CHAT_IDS"]) delete process.env[key];
const { default: app } = await import("../server/app.js");
const { getDb } = await import("../server/db/index.js");
const dist = path.resolve("dist");
app.use(express.static(dist));
app.get(/.*/, (_,res) => res.sendFile(path.join(dist,"index.html")));
const server = app.listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening",resolve));
const base = "http://127.0.0.1:" + server.address().port;
let browser;
async function api(route, body, token) {
  const res = await fetch(base+"/api"+route,{method:"POST",headers:{"Content-Type":"application/json",...(token ? {Authorization:"Bearer "+token} : {})},body:JSON.stringify(body)});
  assert.ok(res.ok, route+" HTTP "+res.status);
  return res.json();
}
async function contextFor(auth, width) {
  const context = await browser.newContext({viewport:{width,height:width<600?844:900},serviceWorkers:"block"});
  await context.route("**/*",route=>route.request().url().startsWith(base+"/") ? route.continue() : route.abort());
  if(auth) {
    await context.addInitScript(({token,user}) => {
      localStorage.setItem("benimpos_token",token);
      localStorage.setItem("benimpos_user",JSON.stringify(user));
    }, auth);
  }
  return context;
}
try {
  const admin = await api("/auth/login",{email:"admin@ugurpos.az",password});
  const accounts = {};
  for(const kind of ["sales"]){
    const email = kind+"@example.com";
    await api("/admin/branches",{name:"Test "+kind,email,password,kind},admin.token);
    accounts[kind] = await api("/auth/branch-login",{email,password});
  }
  browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || undefined});
  const id=accounts.sales.user.branchId;
  const franchise = await api("/admin/branches", {name:"Franchise",kind:"franchise",email:"franchise@example.com",password},admin.token);
  let count=0, failures=0;
  const src=await fs.readFile('src/App.jsx','utf8');
  const paths=x=>Array.from(x.matchAll(/<Route path="([^"]+)"/g),m=>m[1]).filter(x=>x!=="*");
  const a=paths(src.split('<Route path="/admin"')[1].split('</Route>')[0]).map(x=>'/admin/'+x.replace(':id',x.startsWith('franchise/') ? franchise.id : id));
  const b=paths(src.split('<Route path="/"')[1].split('</Route>')[0]).map(x=>'/'+x);
  for(const width of [1440,320,390])for(const [user,list] of [[admin,['/admin',...a]],[accounts.sales,b],[null,['/login/admin','/login/sube','/login/kasiyer','/login/persenol','/m','/m/franchise','/m/branch/'+id,'/m/branch/'+id+'/cart']]]){
    const ctx=await contextFor(user,width);
    for(let i=0;i<list.length;i+=4)await Promise.all(list.slice(i,i+4).map(async route=>{
      const p=await ctx.newPage(),errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      p.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url().replace(base,''))});
      try{
        await p.goto(base+route,{timeout:15000});
        await p.waitForFunction(() => {
          const text = document.body.innerText.trim();
          return text && text !== "Yüklənir…";
        }, null, {timeout:8000});
        await p.waitForTimeout(550);
        const [path, overflow, length] = await p.evaluate(() => [
          location.pathname, document.documentElement.scrollWidth - innerWidth,
          document.body.innerText.trim().length
        ]);
        count++;
        const expected = route === "/qorders" ? "/web-orders" : route;
        if (errors.length || overflow > 1 || !length || path !== expected) {
          failures++;
          console.log(JSON.stringify({width, route, path, overflow, length, errors}));
        }
      }catch(e){failures++;console.log('ERR',route,e.message)}finally{await p.close()}
    }));
    await ctx.close();
  }
  console.log({ count, failures });
  assert.equal(failures,0);
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  await getDb().close();
  await fs.rm(dir,{recursive:true,force:true});
}
