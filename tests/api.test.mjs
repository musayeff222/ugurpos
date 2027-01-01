import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
const secret = randomBytes(32).toString("hex");
let db, server, base, dir, admin, staff, branch, product, otherStaff, sync;
const password = randomBytes(18).toString("base64url");
const testMysql = process.env.UGURPOS_TEST_MYSQL === "1";
async function configureMysqlTest() {
  // Only a disposable local schema is accepted; refuse preexisting data.
  const cfg = {host:"127.0.0.1",port:3306,user:"ugurpos_ci",password:process.env.UGURPOS_CI_DB_PASSWORD,database:"ugurpos_ci"};
  if (!cfg.password) throw new Error("UGURPOS_CI_DB_PASSWORD required");
  const {default:mysql} = await import("mysql2/promise");
  if (process.env.MYSQL_SERVER_PUBLIC_KEY_FILE) cfg.serverPublicKey = await fs.readFile(process.env.MYSQL_SERVER_PUBLIC_KEY_FILE, "utf8");
  const conn = await mysql.createConnection(cfg);
  try {
    const [rows] = await conn.execute("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?",[cfg.database]);
    assert.equal(Number(rows[0].n),0,"MySQL test schema must be empty");
  } finally { await conn.end(); }
  Object.assign(process.env,{DB_DRIVER:"mysql",MYSQL_HOST:cfg.host,MYSQL_PORT:String(cfg.port),MYSQL_USER:cfg.user,MYSQL_PASSWORD:cfg.password,MYSQL_DATABASE:cfg.database});
}
async function request(route, {token, body, method, headers = {}} = {}) {
  const res = await fetch(base + route, {
    method: method || (body ? "POST" : "GET"),
    headers: { "Content-Type":"application/json", ...(token ? {Authorization: "Bearer " + token} : {}), ...headers },
    ...(body ? {body:JSON.stringify(body)} : {})
  });
  return { status: res.status, data: await res.json(), headers: res.headers };
}
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "ugurpos-test-"));
  Object.assign(process.env, { NODE_ENV:"test", DATA_DIR:dir, UPLOADS_DIR:path.join(dir,"uploads"), DB_DRIVER:"sqlite", DB_AUTO_MIGRATE:"on", JWT_SECRET:secret, BOOTSTRAP_ADMIN_PASSWORD:password });
  for (const key of ["MYSQL_HOST","MYSQL_SOCKET","MYSQL_USER","MYSQL_PASSWORD","MYSQL_DATABASE","MYSQL_PORT","VERCEL","TELEGRAM_BOT_TOKEN","TELEGRAM_CHAT_IDS"]) delete process.env[key];
  if (testMysql) await configureMysqlTest();
  const {default: app} = await import("../server/app.js");
  ({getDb: db} = await import("../server/db/index.js"));
  db = db();
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  base = "http://127.0.0.1:" + server.address().port + "/api";
  const login = await request("/auth/login", {body:{email:"admin@ugurpos.az",password}});
  assert.equal(login.status, 200, JSON.stringify(login.data));
  admin = login.data.token;
  branch = login.data.user.branchId;
  db.prepare("INSERT INTO staff (id, name, login, password_hash, role, active, can_cash_expense, branch_id) VALUES (?,?,?,?,?,1,0,?)").run("test-staff", "Tester", "tester", bcrypt.hashSync(password, 4), "Kasiyer", branch);
  db.prepare("INSERT INTO staff (id, name, login, password_hash, role, active, can_cash_expense, branch_id) VALUES (?,?,?,?,?,1,0,?)").run("test-other", "Other", "other", bcrypt.hashSync(password, 4), "Kasiyer", branch);
  otherStaff = "test-other";
  staff = (await request("/auth/staff-login",{body:{login:"tester",password}})).data.token;
  assert.ok(staff);
  const created = await request("/products",{token:admin,body:{name:"Test stock",stock:8, price1:2, price2:2,unit:"Adet"}});
  assert.equal(created.status, 201);
  product = created.data.id;
  const roster = await request("/auth/offline-staff",{token:staff,headers:{"X-Ugurpos-Desktop":"1"}});
  assert.equal(roster.status,200);
  assert.equal(roster.data.staff.length,1);
  sync=roster.data.syncToken;
});
after(async () => {
  if(server) await new Promise(resolve => server.close(resolve));
  if(db?.close) await db.close();
  if(dir) await fs.rm(dir,{recursive:true, force:true});
});
test("health omits path; authentication rejects query tokens",async()=>{
  const h=await request("/health");
  assert.equal(h.status,200);
  assert.equal(h.data.uploadsDir,undefined);
  assert.equal(h.data.db,testMysql?"mysql":"sqlite");
  assert.equal(h.headers.get("x-content-type-options"),"nosniff");
  assert.equal((await request("/products?token="+admin)).status,401);
  assert.equal((await request("/dashboard/summary",{token:admin})).status,200);
});
test("cashier cannot manage products or staff, or use denied cash expense",async()=>{
  assert.equal((await request("/products",{token:staff,body:{name:"Blocked"}})).status,403);
  assert.equal((await request("/staff/"+otherStaff,{token:staff,method:"PATCH",body:{canCashExpense:true}})).status,403);
  assert.equal((await request("/cash-withdrawals",{token:staff,body:{amount:2,reason:"test"}})).status,403);
});
test("valid sale is atomic and idempotent; invalid prices and stock rejected",async()=>{
  const body={items:[{productId:product,qty:2,price:2}],paymentType:"cash",paidAmount:4,clientSaleId:"test-sale-12345"};
  const sold=await request("/sales",{token:staff,body});
  assert.equal(sold.status,201);
  assert.equal(sold.data.total,4);
  assert.equal((await request("/sales",{token:staff,body})).status,200);
  assert.equal(db.prepare("SELECT stock FROM products WHERE id=?").get(product).stock,6);
  assert.equal((await request("/sales",{token:staff,body:{...body,clientSaleId:"bad-price-123",items:[{productId:product,qty:1,price:.1}],paidAmount:1}})).status,400);
  assert.equal((await request("/sales",{token:staff,body:{...body,clientSaleId:"bad-stock-123",items:[{productId:product,qty:999,price:2}],paidAmount:1998}})).status,409);
  assert.equal(db.prepare("SELECT stock FROM products WHERE id=?").get(product).stock,6);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sales WHERE client_sale_id=?").get("bad-stock-123").n,0);
});
test("invalid cash and split payments leave stock unchanged",async()=>{
  const stock=()=>db.prepare("SELECT stock FROM products WHERE id=?").get(product).stock;
  const before=stock();
  for(const fields of [{paymentType:"cash"},{paymentType:"cash",paidAmount:1},{paymentType:"partial",cashAmount:-1,posAmount:3}]) {
    assert.equal((await request("/sales",{token:staff,body:{items:[{productId:product,qty:1,price:2}],...fields}})).status,400);
  }
  assert.equal(stock(),before);
});
let receipt;
test("refunds only by manager; rollback and balance",async()=>{
  const source=(await request("/sales",{token:admin})).data.find(s=>s.clientSaleId==="test-sale-12345");
  const body=receipt={saleId:source.id,items:[{lineId:source.items[0].id,qty:1}]};
  assert.equal((await request("/refunds",{token:staff,body})).status,403);
  assert.equal((await request("/refunds",{token:admin,body})).status,201);
  assert.equal(db.prepare("SELECT stock FROM products WHERE id=?").get(product).stock,7);
});
test("sync credentials cannot access administrative data or impersonate a coworker",async()=>{
  assert.equal((await request("/state",{token:sync})).status,403);
  assert.equal((await request("/admin/summary",{token:sync})).status,403);
  assert.equal((await request("/staff/shifts/open",{token:sync,body:{staffId:otherStaff}})).status,403);
});
test("public order cannot be viewed without matching device",async()=>{
  const id="test-order";
  db.prepare("INSERT INTO qr_orders (id,branch_id,code,status,customer_name,customer_phone,total,device_id) VALUES (?,?,?,?,?,?,?,?)").run(id,branch,"QTEST","pending","Name","000",5,"dev_testowned");
  assert.equal((await request("/public/orders/"+id)).status,404);
  assert.equal((await request("/public/orders/"+id,{headers:{"X-Ugurpos-Device":"dev_wrong"}})).status,404);
  assert.equal((await request("/public/orders/"+id,{headers:{"X-Ugurpos-Device":"dev_testowned"}})).status,200);
});
test("inactive staff sessions are rejected immediately",async()=>{
  db.prepare("UPDATE staff SET active=0 WHERE id=?").run("test-staff");
  assert.equal((await request("/products",{token:staff})).status,401);
});

let salesBranch;
test("sales branch can log in and load its catalog ingredients", async () => {
    const kind="sales", email="sales-test@example.com";
    const created = await request("/admin/branches",{token:admin,body:{name:"Test "+kind,email,password,kind}});
    assert.equal(created.status,201,JSON.stringify(created.data));
    const auth = await request("/auth/branch-login",{body:{email,password}});
    assert.equal(auth.status,200,JSON.stringify(auth.data));
    salesBranch=created.data.id;
    assert.ok(Array.isArray((await request("/admin/catalog/ingredients",{token:admin})).data.catalog));
});
test("QR menu preserves branch settings and uses server catalog prices",async()=>{
  assert.equal((await request("/admin/qr-menu",{token:admin,method:"PATCH",body:{menuEnabled:true,menuOpenTime:"00:00",menuCloseTime:"00:00"}})).status,200);
  const patch="/admin/qr-menu/branches/"+salesBranch;
  assert.equal((await request(patch,{token:admin,method:"PATCH",body:{menuEnabled:true,menuAcceptOrders:true,menuOpenTime:"00:00",menuCloseTime:"00:00",menuLat:40,menuLng:49}})).status,200);
  assert.equal((await request(patch,{token:admin,method:"PATCH",body:{menuAcceptOrders:true}})).status,200);
  const saved=db.prepare("SELECT menu_lat,menu_open_time FROM branches WHERE id=?").get(salesBranch);
  assert.equal(saved.menu_lat,40); assert.equal(saved.menu_open_time,"00:00");
  const publicMenu=await request("/public/menu");
  assert.equal(publicMenu.status,200);
  const group=await request("/admin/catalog/groups",{token:admin,body:{name:"Test QR group"}});
  assert.equal(group.status,201);
  const catalog=await request("/admin/catalog/products",{token:admin,body:{name:"Test QR product",groupId:group.data.id,price1:3,price2:3,onSalePage:true}});
  assert.equal(catalog.status,201,JSON.stringify(catalog.data));
  const branchMenu=await request("/public/menu/branches/"+salesBranch);
  assert.equal(branchMenu.status,200,JSON.stringify(branchMenu.data));
  const item=branchMenu.data.products.find(p=>p.price1>0);
  assert.ok(item,"seeded menu item needed");
  const body={customerName:"Test Customer",customerPhone:"000000000",deliveryAddress:"Test address",deviceId:"dev_test_qr_module",items:[{productId:item.id,qty:2,price:0.01}]};
  const order=await request("/public/menu/branches/"+salesBranch+"/orders",{body});
  assert.equal(order.status,201,JSON.stringify(order.data));
  assert.equal(order.data.total,item.price1*2);
  const orderUrl="/admin/qr-orders/"+order.data.id;
  const setStatus=status=>request(orderUrl,{token:admin,method:"PATCH",body:{status}});
  const stock=()=>Number(db.prepare("SELECT stock FROM products WHERE id=?").get(item.id).stock);
  db.prepare("UPDATE products SET stock=1 WHERE id=?").run(item.id);
  assert.equal((await setStatus("accepted")).status,400);
  assert.equal(stock(),1);
  db.prepare("UPDATE products SET stock=5 WHERE id=?").run(item.id);
  assert.equal((await setStatus("accepted")).status,200);
  assert.equal(stock(),3);
  assert.equal((await setStatus("accepted")).status,200);
  assert.equal(stock(),3);
  assert.equal((await setStatus("rejected")).status,200);
  assert.equal(stock(),5);
  assert.equal((await setStatus("accepted")).status,400);
  assert.equal((await request("/public/orders/"+order.data.id,{headers:{"X-Ugurpos-Device":body.deviceId}})).status,200);
  assert.equal((await request("/public/orders/"+order.data.id,{headers:{"X-Ugurpos-Device":"dev_test_other"}})).status,404);
  const second=await request("/public/menu/branches/"+salesBranch+"/orders",{body});
  const transition=status=>request("/admin/qr-orders/"+second.data.id,{token:admin,method:"PATCH",body:{status}});
  db.prepare("UPDATE products SET stock=0 WHERE id=?").run(item.id);
  await policy(salesBranch,true);
  assert.equal((await transition("accepted")).status,200);
  assert.equal(stock(),-2);
  await policy(salesBranch,false);
  assert.equal((await transition("rejected")).status,200);
  assert.equal(stock(),0);
  db.prepare("UPDATE products SET stock=500,unit='qram',price1=12 WHERE id=?").run(item.id);
  const gram=await request("/public/menu/branches/"+salesBranch+"/orders",{body:{...body,items:[{productId:item.id,qty:250}]}});
  assert.equal(gram.data.total,3);
  const status=(status,paymentType)=>request("/admin/qr-orders/"+gram.data.id,{method:"PATCH",body:{status,paymentType},token:admin});
  assert.equal((await status("accepted")).status,200);
  assert.equal(stock(),250);
  assert.equal((await status("completed")).status,400);
  for(let i=0;i<2;i++)assert.equal((await status("completed","pos")).status,200);
  assert.equal(stock(),250);
  const ledger=db.prepare("SELECT * FROM sales WHERE branch_id=? AND note=?").all(salesBranch,"QR "+gram.data.id);
  assert.equal(ledger.length,1);
  assert.equal(ledger[0].pos_amount,3);
  assert.equal((await request(patch,{token:admin,method:"PATCH",body:{menuEnabled:false}})).status,200);
  assert.equal((await request("/admin/qr-menu",{token:admin,method:"PATCH",body:{menuEnabled:true,menuTitle:"Test menu"}})).status,200);
  assert.equal((await request("/public/menu/branches/"+salesBranch)).status,404);
});
test("franchise application writes a database-compatible timestamp", async () => {
  const res=await request("/public/franchise-apply",{body:{name:"Test applicant",phone:"000000000",city:"Test city",budget:"40-60"}});
  assert.equal(res.status,200,JSON.stringify(res.data));
  assert.ok(db.prepare("SELECT created_at FROM franchise_applications WHERE id=?").get(res.data.id)?.created_at);
});

test("dashboard, dated sales and historical report load",async()=>{
  for (const route of ["/dashboard/summary","/sales?date=2026-12-28","/reports/historical?from=2026-01-01&to=2026-12-31"]) {
    assert.equal((await request(route,{token:admin})).status,200,route);
  }
});
test("customer repayments reject invalid amounts and cannot overdraw debt",async()=>{
  const c=await request("/customers",{token:admin,body:{name:"Debt test",debt:10}});
  assert.equal(c.status,201);
  const pay=amount=>request("/customers/"+c.data.id+"/payments",{token:admin,body:{amount}});
  for(const amount of [-1,0,0.001,"NaN",true]) assert.equal((await pay(amount)).status,400);
  assert.equal((await pay(11)).status,409);
  assert.equal(Number((await pay(3.25)).data.debt),6.75);
  assert.equal((await pay(7)).status,409);
  assert.equal(Number((await pay(6.75)).data.debt),0);
});
test("overnight closure selects the day that opened before midnight",async()=>{
  const {dueBusinessWindow}=await import("../server/utils/businessDayScheduler.js");
  const branch={business_open_time:"09:00",business_close_time:"02:00"};
  assert.equal(dueBusinessWindow(branch,new Date("2027-01-01T01:59:00")),null);
  for(const hour of ["02:00","10:00","23:59"]) {
    const w=dueBusinessWindow(branch,new Date("2027-01-01T"+hour+":00"));
    assert.equal(w.businessDate,"2026-12-31");
    assert.equal(w.end,"2027-01-01T02:00:00");
  }
  branch.business_close_time="17:00";
  assert.equal(dueBusinessWindow(branch,new Date("2027-01-01T17:00:00")).businessDate,"2027-01-01");
});
test("250 grams at 12 per kg returns exactly 3 and restores 250 grams",async()=>{
  const created=await request("/products",{token:admin,body:{name:"Fresh grams",stock:500,price1:12,price2:12,unit:"qram"}});
  assert.equal(created.status,201);
  const id=created.data.id;
  const body={items:[{productId:id,qty:250,price:0.012}]};
  const sale=await request("/sales",{token:admin,body:{...body,paymentType:"cash",paidAmount:3}});
  assert.equal(sale.status,201,JSON.stringify(sale.data));
  assert.equal(Number(sale.data.total),3);
  const refund=await request("/refunds",{token:admin,body:{saleId:sale.data.id,items:[{lineId:sale.data.items[0].id,qty:250}]}});
  assert.equal(refund.status,201);
  assert.equal(Number(refund.data.total),-3);
  assert.equal(Number(db.prepare("SELECT stock FROM products WHERE id=?").get(id).stock),500);
});
test("failed refund line rolls back the sale and restored stock",async()=>{
  const stock=()=>Number(db.prepare("SELECT stock FROM products WHERE id=?").get(product).stock);
  const count=()=>Number(db.prepare("SELECT COUNT(*) AS n FROM sales").get().n);
  const before=[stock(),count()];
  const original=db.prepare;
  db.prepare=function(sql){
    if (/INSERT INTO sale_items/i.test(sql)) return {run(){throw new Error("fixture rollback");}};
    return original.call(this,sql);
  };
  try {
    const result=await request("/refunds",{token:admin,body:receipt});
    assert.equal(result.status,500);
    assert.deepEqual([stock(),count()],before);
  } finally { db.prepare=original; }
});

test("removed modules leave no tables in a fresh database and no working routes", async () => {
  const tables=db.prepare(testMysql
    ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=DATABASE()"
    : "SELECT name FROM sqlite_master WHERE type='table'").all();
  assert.deepEqual(tables.filter(t=>/^(eleman_|account_|production_|raw_material|branch_notifications)/.test(t.name)),[]);
  for (const route of ["/admin/accounting","/admin/eleman/people","/production/summary","/eleman/overview","/admin/catalog/production-ingredients"]) {
    const res=await fetch(base+route,{headers:{Authorization:"Bearer "+admin}});
    assert.equal(res.status,404,route);
  }
});

test("retired branch kinds cannot be created or used as sales branches",async()=>{
  const email="retired@example.com";
  const body={name:"Archived",kind:"production",email,password};
  assert.equal((await request("/admin/branches",{token:admin,body})).status,400);
  const created=await request("/admin/branches",{token:admin,body:{...body,kind:"sales"}});
  assert.equal(created.status,201);
  const id=created.data.id;
  const auth=await request("/auth/branch-login",{body:{email,password}});
  assert.equal(auth.status,200);
  db.prepare("UPDATE branches SET kind=? WHERE id=?").run("production",id);
  assert.equal((await request("/auth/branch-login",{body:{email,password}})).status,401);
  assert.equal((await request("/state",{token:auth.data.token})).status,401);
  assert.ok(!(await request("/admin/branches",{token:admin})).data.some(b=>b.id===id));
  assert.equal(db.prepare("SELECT kind FROM branches WHERE id=?").get(id).kind,"production");
});

const post=(path,body)=>request(path,{token:admin,body});
const createItem=async()=> (await post("/products",{name:"Ledger",stock:20,price1:10,price2:10,buyPrice:3,unit:"Adet"})).data.id;
const saleBody=id=>({items:[{productId:id,qty:1,price:10}],paymentType:"cash",paidAmount:10});
const returnLine=(sale,qty)=>post("/refunds",{saleId:sale.id,items:[{lineId:sale.items[0].id,qty,price:123}]});
async function balanceReader(){
  const {computeCashRegisterBalance}=await import("../server/utils/cashRegister.js");
  const {getBusinessWindowForDate,localDateISO}=await import("../server/utils/businessHours.js");
  return ()=>computeCashRegisterBalance(db,branch,getBusinessWindowForDate(localDateISO(),"00:00","23:59")).balance;
}
test("receipt prices, repeat returns, stock, cash and card reconcile",async()=>{
  const id=await createItem(),balance=await balanceReader();
  const initial=balance();
  const sale=(await post("/sales",{...saleBody(id),discount:20,discountType:"Yüzde"})).data;
  assert.equal(balance(),initial+8);
  assert.equal(sale.items[0].unitCost,3);
  db.prepare("UPDATE products SET price1=15 WHERE id=?").run(id);
  assert.equal((await returnLine(sale,1)).data.total,-8);
  assert.equal((await returnLine(sale,1)).status,409);
  assert.equal((await post("/refunds",{items:sale.items})).status,409);
  assert.equal((await request("/sales/"+sale.id,{token:admin,method:"DELETE"})).status,409);
  assert.equal(balance(),initial);
  assert.equal(db.prepare("SELECT stock FROM products WHERE id=?").get(id).stock,20);
  const split=(await post("/sales",{...saleBody(id),paymentType:"partial",cashAmount:3,posAmount:7})).data;
  const part=(await returnLine(split,0.5)).data;
  assert.equal(part.cashAmount,-1.5);
  assert.equal(part.posAmount,-3.5);
  assert.equal((await returnLine(split,0.6)).status,409);
  assert.equal((await returnLine(split,0.5)).status,201);
  assert.equal(balance(),initial);
});
test("debt ceiling, settled sale protection, cash collection and payment edit",async()=>{
  const id=await createItem(),balance=await balanceReader();
  const customer=(await post("/customers",{name:"Credit",creditLimit:10})).data;
  const body={...saleBody(id),paymentType:"open",customerId:customer.id};
  const sale=(await post("/sales",body)).data;
  assert.equal((await post("/sales",body)).status,409);
  assert.equal((await request("/customers/"+customer.id,{token:admin,method:"DELETE"})).status,409);
  const initial=balance();
  assert.equal((await post("/customers/"+customer.id+"/payments",{amount:4})).data.debt,6);
  assert.equal(balance(),initial+4);
  assert.equal((await request("/sales/"+sale.id,{token:admin,method:"DELETE"})).status,409);
  const second=(await post("/customers",{name:"Edit",creditLimit:15})).data;
  const open=(await post("/sales",{...body,customerId:second.id})).data;
  const edited=await request("/sales/"+open.id,{token:admin,method:"PATCH",body:{paymentType:"cash"}});
  assert.equal(edited.data.paidAmount,10);
  assert.equal(edited.data.cashAmount,10);
});
test("invalid stock, income and invoice are refused before writing",async()=>{
  const id=await createItem();
  for(const n of [-1,"bad",null]){
    assert.equal((await post("/stock-counts",{productId:id,counted:n})).status,400);
    assert.equal((await post("/income",{title:"invalid",amount:n})).status,400);
    assert.equal((await post("/purchase-invoices",{invoiceNo:"x",total:n,firmId:"missing"})).status,400);
  }
  assert.equal(db.prepare("SELECT stock FROM products WHERE id=?").get(id).stock,20);
});
test("Baku calendar and late offline sale update original closing report once",async()=>{
  const {closeBusinessDayForBranch}=await import("../server/utils/businessDayClose.js");
  const {getBusinessWindowForDate,isTimestampInWindow}=await import("../server/utils/businessHours.js");
  const day="2022-04-19",yesterday="2022-04-18",boundary=day+"T05:00:35.000Z";
  assert.equal(isTimestampInWindow(boundary,getBusinessWindowForDate(yesterday,"09:00","09:00")),false);
  assert.equal(isTimestampInWindow(boundary,getBusinessWindowForDate(day,"09:00","09:00")),true);
  const id=await createItem();
  const night=(await post("/sales",{...saleBody(id),createdAt:yesterday+"T21:30:00Z"})).data;
  assert.ok((await request("/sales?date="+day,{token:admin})).data.some(s=>s.id===night.id));
  db.prepare("UPDATE branches SET business_open_time='09:00',business_close_time='17:00' WHERE id=?").run(branch);
  const close=closeBusinessDayForBranch(db,branch,day);
  const late={...saleBody(id),createdAt:day+"T08:00:00Z",clientSaleId:"test-late-12345"};
  assert.equal((await post("/sales",late)).status,201);
  assert.equal((await post("/sales",late)).status,200);
  assert.equal(Number(db.prepare("SELECT closing_cash FROM business_day_reports WHERE id=?").get(close.id).closing_cash),10);
});

test("terminal omits archived receipts but reports and old shifts retain them",async()=>{
  const read=async path=>(await request(path,{token:admin})).data.sales.some(s=>s.clientSaleId==="test-late-12345");
  assert.equal(await read("/state?terminal=1"),false);
  assert.equal(await read("/state"),true);
  assert.equal(await read("/state?terminal=1&shift=2022-04-18"),true);
  const id=await createItem();
  const path="/admin/branches/"+branch+"/products/"+id;
  const result=await request(path,{token:admin,method:"PATCH",body:{addStock:-21}});
  assert.equal(result.status,400);
  assert.equal(db.prepare("SELECT stock FROM products WHERE id=?").get(id).stock,20);
});

const policy=(id,allowNegativeStock,token=admin)=>request("/admin/branches/"+id+"/stock-policy",{
  method:"PATCH",token,body:{allowNegativeStock}
});

for(const kind of ["sales","franchise"]) test(kind+" can independently enable negative stock, resupply and switch back",async()=>{
  const email=kind+"-policy@example.com";
  const added=await post("/admin/branches",{kind,email,password,name:kind+" policy"});
  const id=added.data.id;
  assert.equal(added.data.allowNegativeStock,false);
  const token=(await request("/auth/branch-login",{body:{email,password}})).data.token;
  const state=async()=> (await request("/state?terminal=1",{token})).data.branchSettings;
  assert.equal((await state()).allowNegativeStock,false);
  assert.equal((await policy(id,true,token)).status,403);
  assert.equal((await policy(id,"false")).status,400);
  assert.equal((await policy("missing",true)).status,404);
  const group=await post("/admin/catalog/groups",{name:"Stock control "+kind});
  const catalog=await post("/admin/catalog/products",{name:"Test stock "+kind,groupId:group.data.id,price1:2,price2:2,unit:"Adet",onSalePage:true});
  const p=db.prepare("SELECT id FROM products WHERE branch_id=? AND firm_product_id=?").get(id,catalog.data.id);
  db.prepare("UPDATE products SET stock=0 WHERE id=?").run(p.id);
  const body={items:[{productId:p.id,qty:5,price:2}],paymentType:"cash",paidAmount:10,allowNegativeStock:true};
  const sell=()=>request("/sales",{token,body});
  assert.equal((await sell()).status,409);
  assert.equal((await policy(id,true)).status,200);
  assert.equal((await state()).allowNegativeStock,true);
  assert.equal((await state()).branchId,id);
  assert.equal((await request("/admin/branches/"+id,{token:admin})).data.allowNegativeStock,true);
  assert.equal((await request("/state",{token:admin})).data.branchSettings.allowNegativeStock,false);
  const sale=await sell();
  assert.equal(sale.status,201,JSON.stringify(sale.data));
  const stock=()=>Number(db.prepare("SELECT stock FROM products WHERE id=?").get(p.id).stock);
  assert.equal(stock(),-5);
  await policy(id,false);
  assert.equal((await sell()).status,409);
  const add=addStock=>request("/admin/branches/"+id+"/products/"+p.id,{token:admin,method:"PATCH",body:{addStock}});
  assert.equal((await add(-1)).status,400);
  assert.equal((await add(2)).status,200);
  assert.equal(stock(),-3);
  assert.equal((await add(8)).status,200);
  assert.equal(stock(),5);
  assert.equal((await sell()).status,201);
  assert.equal(stock(),0);
});

test("recipe ingredients may run negative only on opt-in and refunds restore grams", async()=>{
  const group=await post("/admin/catalog/groups",{name:"Ingredient policy"});
  const product=async(name,unit,ingredients=[])=>{
    const r=await post("/admin/catalog/products",{groupId:group.data.id,name,unit,price1:10,ingredients});
    return db.prepare("SELECT id FROM products WHERE firm_product_id=? AND branch_id=?").get(r.data.id,branch).id;
  };
  const ingredient=await product("Stock flour","qram");
  const meal=await product("Stock bread","Adet",[{name:"Stock flour",grams:100}]);
  const stock=()=>Number(db.prepare("SELECT stock FROM products WHERE id=?").get(ingredient).stock);
  assert.equal(stock(),0);
  assert.equal((await post("/sales",saleBody(meal))).status,409);
  await policy(branch,true);
  const sale=await post("/sales",saleBody(meal));
  assert.equal(sale.status,201,JSON.stringify(sale.data));
  assert.equal(stock(),-100);
  await policy(branch,false);
  assert.equal((await returnLine(sale.data,1)).status,201);
  assert.equal(stock(),0);
});

test("admin edits a receipt from branch workspace with atomic stock and payment updates",async()=>{
  const group=await post("/admin/catalog/groups",{name:"Correction"});
  const catalog=await post("/admin/catalog/products",{name:"Replacement",groupId:group.data.id,price1:10,price2:10,unit:"Adet",onSalePage:true});
  const second=db.prepare("SELECT id FROM products WHERE branch_id=? AND firm_product_id=?").get(branch,catalog.data.id).id;
  db.prepare("UPDATE products SET stock=20 WHERE id=?").run(second);
  const first=await createItem();
  const stock=id=>db.prepare("SELECT stock FROM products WHERE id=?").get(id).stock;
  const sale=(await post("/sales",saleBody(first))).data;
  const path="/admin/branches/"+branch;
  const read=async()=> (await request(path+"/workspace",{token:admin})).data.sales.find(x=>x.id===sale.id);
  const patch=(body,token=admin)=>request(path+"/sales/"+sale.id,{method:"PATCH",token,body});
  const body={...await read(),paymentType:"pos",reason:"Yanlış ödəniş"};
  assert.ok([401,403].includes((await patch(body,staff)).status));
  assert.equal((await patch({...body,reason:" "})).status,409);
  const saved=await patch(body);
  assert.equal(saved.status,200,JSON.stringify(saved.data));
  assert.equal(saved.data.posAmount,10);
  assert.equal(saved.data.code,sale.code);
  assert.equal(stock(first),19);
  assert.equal((await patch(body)).status,409);
  const split={...await read(),reason:"Məhsul",paymentType:"partial",cashAmount:6,posAmount:14,
    items:[{productId:second,qty:2,price:10}]};
  assert.equal((await patch({...split,paymentType:"cash",items:[{productId:second,qty:21,price:10}]})).status,409);
  assert.equal(stock(first),19);
  const changed=await patch(split);
  assert.equal(changed.status,200,JSON.stringify(changed.data));
  assert.equal(changed.data.total,20);
  assert.equal(changed.data.cashAmount,6);
  assert.equal(stock(first),20);
  assert.equal(stock(second),18);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE ref_id=? AND type='sale_edit'").get(sale.id).n,2);
  await returnLine(changed.data,1);
  assert.equal((await patch({...await read(),paymentType:"cash",reason:"Test"})).status,409);
});

for(const kind of ["sales","franchise"]) test(kind+" checkout tracks missing recipe stock only with branch permission",async()=>{
  const email=kind+"-missing@example.com";
  const id=(await post("/admin/branches",{kind,email,password,name:kind+" missing"})).data.id;
  const token=(await request("/auth/branch-login",{body:{email,password}})).data.token;
  const groupId=(await post("/admin/catalog/groups",{name:"Missing "+kind})).data.id;
  const name="Missing ingredient "+kind;
  const meal=await post("/admin/catalog/products",{groupId,name:"Dish "+kind,unit:"Adet",price1:10,ingredients:[{name,grams:75}]});
  const product=db.prepare("SELECT id FROM products WHERE branch_id=? AND firm_product_id=?").get(id,meal.data.id);
  const stocks=()=>db.prepare("SELECT * FROM products WHERE branch_id=? AND name=?").all(id,name);
  const sell=paymentType=>request("/sales",{token,body:{...saleBody(product.id),paymentType}});
  assert.equal((await sell("cash")).status,409);
  assert.equal(stocks().length,0);
  await policy(id,true);
  const sale=await sell("pos");
  assert.equal(sale.status,201,JSON.stringify(sale.data));
  assert.equal(stocks()[0].stock,-75);
  assert.equal(stocks()[0].on_sale_page,0);
  assert.equal((await sell("cash")).status,201);
  assert.equal(stocks()[0].stock,-150);
  await policy(id,false);
  assert.equal((await sell("pos")).status,409);
  assert.equal((await request("/refunds",{token,body:{saleId:sale.data.id,items:[{lineId:sale.data.items[0].id,qty:1}]}})).status,201);
  assert.equal(stocks()[0].stock,-75);
  await post("/admin/catalog/products",{groupId,name,unit:"qram",price1:12});
  assert.equal(stocks().length,1);
  assert.equal(stocks()[0].stock,-75);
  assert.ok(stocks()[0].firm_product_id);
});

test("overnight branch ledgers close exactly once at 02:00 Baku across New Year",async()=>{
  const {runBusinessDaySchedulerTick}=await import("../server/utils/businessDayScheduler.js");
  for(const kind of ["sales","franchise"]){
    const email=kind+"-clock@example.com";
    const id=(await post("/admin/branches",{kind,email,password,name:kind+" clock"})).data.id;
    const token=(await request("/auth/branch-login",{body:{email,password}})).data.token;
    assert.ok(token);
    db.prepare("UPDATE branches SET business_open_time=?,business_close_time=? WHERE id=?").run("09:00","02:00",id);
    const day="2023-12-31";
    for(const [time,paymentType] of [["19:59:59","cash"],["20:00:00","pos"],["21:59:59","cash"],["22:00:00","cash"]]){
      const res=await request("/sales",{token,body:{items:[{qty:1,price:8}],paymentType,paidAmount:8,createdAt:day+"T"+time+".000Z"}});
      assert.equal(res.status,201,JSON.stringify(res.data));
    }
    const withdrawal=await request("/cash-withdrawals",{token,body:{amount:3,reason:"test",createdAt:day+"T20:30:00.000Z"}});
    assert.equal(withdrawal.status,201,JSON.stringify(withdrawal.data));
    const {report,sales}=(await request("/admin/branches/"+id+"/workspace?date="+day,{token:admin})).data;
    assert.equal(sales.length,3);
    assert.deepEqual([report.cash.total,report.pos.total,report.withdrawalTotal],[16,8,3]);
    assert.equal((await request("/reports/daily?date="+day,{token})).data.length,3);
    const history=(await request("/reports/historical?from="+day+"&to="+day,{token})).data;
    assert.equal(Number(history[0].total),24);
    const closed=()=>db.prepare("SELECT * FROM business_day_reports WHERE branch_id=? AND business_date=?").all(id,day);
    runBusinessDaySchedulerTick(new Date(day+"T21:59:59Z"));
    assert.equal(closed().length,0);
    for(let i=0;i<2;i++)runBusinessDaySchedulerTick(new Date(day+"T22:00:00Z"));
    assert.equal(closed().length,1);
    assert.equal(Number(closed()[0].closing_cash),13);
    assert.equal(JSON.parse(closed()[0].stats_json).posTotal,8);
  }
});

test("admin reset needs independent approval, correct device, account and single unexpired use",async()=>{
  const url="/auth/admin-recovery/";
  const headers={"X-Ugur-Recovery":"1"};
  const start=()=>request(url+"request",{body:{},headers});
  const a=await start(),b=await start();
  assert.equal(a.status,200);
  const email="admin@ugurpos.az";
  const body={email,password:randomBytes(20).toString("hex")};
  const finish=(session,data=body)=>request(url+"finish",{body:data,headers:{...headers,Cookie:session.headers.get("set-cookie").split(";")[0]}});
  assert.equal((await finish(a)).status,403);
  const id=db.prepare("SELECT id FROM users WHERE email=?").get(email).id;
  db.prepare("INSERT INTO admin_recovery(user_id,request_ref,expires_at) VALUES(?,?,?)").run(id,a.data.reference,Date.now()-1);
  assert.equal((await finish(a)).status,403);
  db.prepare("UPDATE admin_recovery SET expires_at=? WHERE user_id=?").run(Date.now()+900000,id);
  assert.equal((await finish(b)).status,403);
  assert.equal((await finish(a,{...body,email:"other@example.com"})).status,403);
  assert.equal((await finish(a,{email,password:"short"})).status,400);
  assert.equal((await finish(a)).status,200);
  assert.equal((await finish(a)).status,403);
  assert.equal((await request("/admin/summary",{token:admin})).status,401);
  assert.equal((await request("/auth/login",{body:{email,password}})).status,401);
  const logged=await request("/auth/login",{body});
  assert.equal(logged.status,200);
  assert.equal((await request("/admin/summary",{token:logged.data.token})).status,200);
});
