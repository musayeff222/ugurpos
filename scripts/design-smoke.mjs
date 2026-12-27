import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import express from "express";
import bcrypt from "bcryptjs";
import { chromium } from "playwright";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ugur-design-"));
const password = randomBytes(18).toString("base64url");
Object.assign(process.env, { NODE_ENV:"test", DATA_DIR:dir, UPLOADS_DIR:path.join(dir,"uploads"), DB_DRIVER:"sqlite", DB_AUTO_MIGRATE:"on", JWT_SECRET:randomBytes(32).toString("hex"), BOOTSTRAP_ADMIN_PASSWORD:password });
for (const key of ["MYSQL_HOST","MYSQL_SOCKET","MYSQL_USER","MYSQL_PASSWORD","MYSQL_DATABASE","MYSQL_PORT","VERCEL","TELEGRAM_BOT_TOKEN","TELEGRAM_CHAT_IDS"]) delete process.env[key];
const { default: app } = await import("../server/app.js");
const { getDb } = await import("../server/db/index.js");
// The current production backend seeds an isolated demo admin; replace its password only in this disposable DB.
getDb().prepare("UPDATE users SET password_hash=? WHERE email=?").run(bcrypt.hashSync(password, 12), "admin@ugurpos.az");
const dist = path.resolve("dist");
app.use(express.static(dist));
app.get(/.*/, (_,res) => res.sendFile(path.join(dist,"index.html")));
const server = app.listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening",resolve));
const base = "http://127.0.0.1:" + server.address().port;
let browser;
const screenshots = path.resolve("artifacts/design");
await fs.mkdir(screenshots,{recursive:true});
async function api(route, body, token) {
  const res = await fetch(base+"/api"+route,{method:"POST",headers:{"Content-Type":"application/json",...(token ? {Authorization:"Bearer "+token} : {})},body:JSON.stringify(body)});
  assert.ok(res.ok, route+" HTTP "+res.status);
  return res.json();
}
async function visit(context, route, selector, name) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  await page.goto(base+route);
  await page.locator(selector).first().waitFor({state:"visible",timeout:15000});
  await page.screenshot({path:path.join(screenshots,name+".png"),animations:"disabled"});
  assert.equal(await page.locator("html").getAttribute("data-ugur-design"),"modern");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1), name+" horizontal document overflow");
  assert.deepEqual(errors,[],name+" page errors");
  return page;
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
async function toggle(page, name) {
  const classic = page.locator('button[aria-label="Köhnə dizayna qayıt"]:visible').first();
  await classic.click();
  assert.equal(await page.locator("html").getAttribute("data-ugur-design"),"classic");
  await page.screenshot({path:path.join(screenshots,name+"-classic.png"),animations:"disabled"});
  await page.reload();
  await page.locator('html[data-ugur-design="classic"]').waitFor({state:"attached"});
  await page.locator('button[aria-label="Yeni dizayna keç"]:visible').first().click();
  assert.equal(await page.locator("html").getAttribute("data-ugur-design"),"modern");
}
try {
  const admin = await api("/auth/login",{email:"admin@ugurpos.az",password});
  const accounts = {};
  for(const kind of ["production","sales"]){
    const email = kind+"@example.com";
    await api("/admin/branches",{name:"Test "+kind,email,password,kind},admin.token);
    accounts[kind] = await api("/auth/branch-login",{email,password});
  }
  await api("/admin/eleman/people",{firstName:"Test",lastName:"Employee",login:"employee_test",password},admin.token);
  const employee = await api("/auth/eleman-login",{login:"employee_test",password});
  browser = await chromium.launch({headless:true});
  for(const width of [1440,390,320]){
    const context = await contextFor(admin,width);
    const page = await visit(context,"/admin",".admin-shell","admin-"+width);
    if (width <= 991) assert.equal(await page.locator(".admin-topbar--desktop").isVisible(),false,"desktop header must be hidden on mobile");
    const before = await page.locator(".admin-shell").evaluate(e=>getComputedStyle(e).backgroundColor);
    await page.locator('button[aria-label="Köhnə dizayna qayıt"]:visible').first().click();
    const after = await page.locator(".admin-shell").evaluate(e=>getComputedStyle(e).backgroundColor);
    assert.notEqual(before,after,"classic styles must be different");
    await page.locator('button[aria-label="Yeni dizayna keç"]:visible').first().click();
    await toggle(page,"admin-"+width);
    await page.close();
    for(const [route,name] of [["/admin/branches","branches"],["/admin/products","catalog"],["/admin/muhasib","accounting"],["/admin/qr-menu","qr"]]){
      await (await visit(context,route,".admin-shell",name+"-"+width)).close();
    }
    await context.close();
    const login = await contextFor(null,width);
    const loginPage = await visit(login,"/login/admin",".crm-login","login-"+width);
    await toggle(loginPage,"login-"+width);
    await login.close();
    for (const [account,route,selector,name] of [
      [accounts.production,"/istehsalat/anbar",".production-shell","production"],
      [accounts.sales,"/sales",".dzy-sales","sales"],
      [employee,"/eleman/ana-ekran",".el-shell","employee"]
    ]) {
      const ctx=await contextFor(account,width);
      await (await visit(ctx,route,selector,name+"-"+width)).close();
      await ctx.close();
    }
  }
  console.log("Design smoke passed: 27 responsive route checks and classic/modern persistence.");
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  await getDb().close();
  await fs.rm(dir,{recursive:true,force:true});
}

// The old backend starts a permanent scheduler. Fixtures are closed above.
process.exit(0);
