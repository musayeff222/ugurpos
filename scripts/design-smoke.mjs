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
  const policyBranches=[];
  for(const kind of ["sales","franchise"]){
    const email = kind+"@example.com";
    const record = await api("/admin/branches",{name:"Test "+kind,email,password,kind},admin.token);
    policyBranches.push([kind,record.id]);
    accounts[kind] = await api("/auth/branch-login",{email,password});
    await api("/sales",{items:[{qty:1,price:8}],paymentType:"pos",paidAmount:8},accounts[kind].token);
  }
  browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || undefined});
  for(const width of [1440,390,320]){
    const context = await contextFor(admin,width);
    const page = await visit(context,"/admin",".admin-shell","admin-"+width);
    const before = await page.locator(".admin-shell").evaluate(e=>getComputedStyle(e).backgroundColor);
    await page.locator('button[aria-label="Köhnə dizayna qayıt"]:visible').first().click();
    const after = await page.locator(".admin-shell").evaluate(e=>getComputedStyle(e).backgroundColor);
    assert.notEqual(before,after,"classic styles must be different");
    await page.locator('button[aria-label="Yeni dizayna keç"]:visible').first().click();
    await toggle(page,"admin-"+width);
    await page.close();
    for(const [route,name] of [["/admin/branches","branches"],["/admin/products","catalog"],["/admin/staff","staff"],["/admin/qr-menu","qr"]]){
      await (await visit(context,route,".admin-shell",name+"-"+width)).close();
    }
    for (const [kind,id] of policyBranches) {
      const path = kind === "franchise" ? "franchise" : "branches";
      const detail = await visit(context,`/admin/${path}/${id}`, ".branch-stock-policy", kind+"-stock-"+width);
      const policy = detail.getByRole("switch",{name:"Stok olmadan satışa icazə ver"});
      assert.equal(await policy.getAttribute("aria-checked"),"false");
      await policy.click();
      await detail.waitForSelector('.branch-stock-policy[aria-checked="true"]',{timeout:5000});
      await detail.reload();
      await detail.waitForSelector('.branch-stock-policy[aria-checked="true"]',{timeout:5000});
      await policy.click();
      await detail.waitForSelector('.branch-stock-policy[aria-checked="false"]',{timeout:5000});
      if(width===320) {
        await detail.getByRole("button",{name:"Kasa",exact:true}).click();
        await detail.getByRole("button",{name:"Düzəliş et",exact:true}).first().click();
        await detail.getByLabel("Ödəniş üsulu").selectOption("cash");
        await detail.getByLabel("Düzəliş səbəbi").fill("Nağd alınıb");
        assert.ok(await detail.locator(".sale-editor").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await detail.getByRole("button",{name:"Yoxla",exact:true}).click();
        await detail.getByRole("button",{name:"Təsdiqlə və saxla"}).click();
        await detail.getByText("Satış düzəldildi.",{exact:true}).waitFor({timeout:5000});
      }
      await detail.close();
    }
    await context.close();
    const login = await contextFor(null,width);
    const home = await visit(login,"/",".ih-hero","storefront-"+width);
    await home.locator(".ih-lang select").selectOption("tr");
    assert.match(await home.locator(".ih h1").innerText(),/İstanbul lezzeti/);
    await home.locator(".ih-lang select").selectOption("az");
    assert.ok(await home.locator(".ih-bar, .ih-actions, .ih-grid").evaluateAll(
      rows=>rows.every(row=>row.scrollWidth<=row.clientWidth+1)
    ));
    if (width<600) {
      await home.locator(".ih-toggle").click();
      await home.locator('#ih-nav a[href="#subeler"]').click();
      await home.locator(".ih-search input").fill("Xırdalan");
      assert.equal(await home.locator(".ih-toggle").getAttribute("aria-expanded"),"false");
    }
    await home.close();
    const loginPage = await visit(login,"/login/admin",".crm-login","login-"+width);
    await toggle(loginPage,"login-"+width);
    await login.close();
    for (const [account,route,selector,name] of [
      [accounts.sales,"/sales",".dzy-sales","sales"],
    ]) {
      const ctx=await contextFor(account,width);
      await (await visit(ctx,route,selector,name+"-"+width)).close();
      await ctx.close();
    }
  }
  console.log("Design smoke passed: responsive route checks, guest storefront and classic/modern persistence.");
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  await getDb().close();
  await fs.rm(dir,{recursive:true,force:true});
}
