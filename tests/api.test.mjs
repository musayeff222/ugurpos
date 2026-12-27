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
test("refunds only by manager; rollback and balance",async()=>{
  const body={items:[{productId:product,qty:1,price:2}]};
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

let productionBranch, productionToken, salesBranch;
test("admin creates isolated sales and production branches", async () => {
  for (const [kind,email] of [["production","prod-test@example.com"],["sales","sales-test@example.com"]]) {
    const created = await request("/admin/branches",{token:admin,body:{name:"Test "+kind,email,password,kind}});
    assert.equal(created.status,201,JSON.stringify(created.data));
    const auth = await request("/auth/branch-login",{body:{email,password}});
    assert.equal(auth.status,200,JSON.stringify(auth.data));
    if (kind === "production") {
      productionBranch=created.data.id;
      productionToken=auth.data.token;
    } else {
      salesBranch=created.data.id;
      assert.equal((await request("/production/summary",{token:auth.data.token})).status,403);
    }
  }
  assert.equal((await request("/production/summary",{token:productionToken})).status,200);
});
test("production duplicate ingredients are aggregated; excessive usage rolls back",async()=>{
  const token=productionToken;
  const material=(await request("/production/raw-materials",{token,body:{name:"Test flour",unit:"kq"}})).data.id;
  const ready=(await request("/production/products",{token,body:{name:"Test prepared"}})).data.id;
  assert.ok(material && ready);
  assert.equal((await request("/production/raw-materials/"+material+"/stock",{token,body:{qty:10}})).status,200);
  const batch=await request("/production/batches",{token,body:{productId:ready,items:[{rawMaterialId:material,qty:3},{rawMaterialId:material,qty:4}]}});
  assert.equal(batch.status,201,JSON.stringify(batch.data));
  assert.equal(batch.data.items[0].qty,7);
  const remaining=()=>Number(db.prepare("SELECT stock FROM raw_materials WHERE id=?").get(material).stock);
  assert.equal(remaining(),3);
  for(const items of [[{rawMaterialId:material,qty:2},{rawMaterialId:material,qty:2}],[{rawMaterialId:material,qty:1},{rawMaterialId:material,qty:-1}]]) {
    assert.equal((await request("/production/batches",{token,body:{productId:ready,items}})).status,400);
    assert.equal(remaining(),3);
  }
  assert.equal((await request("/production/products/"+ready+"/ready",{token,body:{qtyGrams:1000}})).status,200);
  const sent=await request("/production/transfer",{token,body:{productId:ready,targetBranchId:salesBranch,qtyGrams:600}});
  assert.equal(sent.status,201,JSON.stringify(sent.data));
  assert.equal(sent.data.readyStock,400);
  assert.equal(sent.data.targetStockAfter,600);
  assert.equal((await request("/production/transfer",{token,body:{productId:ready,targetBranchId:salesBranch,qtyGrams:401}})).status,400);
});
test("warehouse transfer preserves stock and rejects inactive destination",async()=>{
  const token=productionToken;
  const item=(await request("/production/warehouse",{token,body:{name:"Test boxes",unit:"Adet",stock:10}})).data.id;
  assert.ok(item);
  const body={itemId:item,targetBranchId:salesBranch,qty:4};
  const transferred=await request("/production/warehouse/transfer",{token,body});
  assert.equal(transferred.status,201,JSON.stringify(transferred.data));
  assert.equal(transferred.data.warehouseStock,6);
  assert.equal(transferred.data.targetStockAfter,4);
  assert.equal((await request("/production/warehouse/transfer",{token,body:{...body,qty:7}})).status,400);
  db.prepare("UPDATE branches SET active=0 WHERE id=?").run(salesBranch);
  try {
    assert.equal((await request("/production/warehouse/transfer",{token,body})).status,404);
  } finally { db.prepare("UPDATE branches SET active=1 WHERE id=?").run(salesBranch); }
  assert.equal(Number(db.prepare("SELECT stock FROM production_warehouse WHERE id=?").get(item).stock),6);
});
test("accounting balances and supplier debt are accurate; invalid purchases rejected",async()=>{
  const token=admin, root="/admin/accounting";
  const a=await request(root+"/kassas",{token,body:{name:"Test A",kind:"nakit",amount:100}});
  const b=await request(root+"/kassas",{token,body:{name:"Test B",kind:"nakit",amount:0}});
  assert.equal(a.status,201,JSON.stringify(a.data)); assert.equal(b.status,201);
  const fromId=a.data.id,toId=b.data.id;
  assert.equal((await request(root+"/kassas/transfer",{token,body:{fromId,toId,amount:30}})).status,200);
  assert.equal((await request(root+"/kassas/transfer",{token,body:{fromId,toId,amount:71}})).status,400);
  const seller=await request(root+"/wholesalers",{token,body:{name:"Test supplier"}});
  assert.equal(seller.status,201);
  const wholesalerId=seller.data.id;
  const body={wholesalerId,paymentType:"borc",lines:[{name:"Test flour",qty:2,buyPrice:10}]};
  const purchase=await request(root+"/purchases",{token,body});
  assert.equal(purchase.status,201,JSON.stringify(purchase.data));
  assert.equal(purchase.data.total,20);
  assert.equal((await request(root+"/purchases",{token,body:{...body,lines:[{name:"Test flour",qty:1,buyPrice:-10}]}})).status,400);
  assert.equal((await request(root+"/debts/pay",{token,body:{wholesalerId,kassaId:fromId,amount:21}})).status,400);
  assert.equal((await request(root+"/debts/pay",{token,body:{wholesalerId,kassaId:fromId,amount:10}})).status,200);
  const overview=await request(root,{token}); assert.equal(overview.status,200,JSON.stringify(overview.data));
  assert.equal(overview.data.kassas.find(x=>x.id===fromId).balance,60);
  assert.equal(overview.data.kassas.find(x=>x.id===toId).balance,30);
  assert.equal(overview.data.wholesalers.find(x=>x.id===wholesalerId).debt,10);
});
test("QR menu hides production, preserves branch settings and uses server catalog prices",async()=>{
  assert.equal((await request("/admin/qr-menu",{token:admin,method:"PATCH",body:{menuEnabled:true,menuOpenTime:"00:00",menuCloseTime:"00:00"}})).status,200);
  const patch="/admin/qr-menu/branches/"+salesBranch;
  assert.equal((await request(patch,{token:admin,method:"PATCH",body:{menuEnabled:true,menuAcceptOrders:true,menuOpenTime:"00:00",menuCloseTime:"00:00",menuLat:40,menuLng:49}})).status,200);
  assert.equal((await request(patch,{token:admin,method:"PATCH",body:{menuAcceptOrders:true}})).status,200);
  const saved=db.prepare("SELECT menu_lat,menu_open_time FROM branches WHERE id=?").get(salesBranch);
  assert.equal(saved.menu_lat,40); assert.equal(saved.menu_open_time,"00:00");
  const publicMenu=await request("/public/menu");
  assert.equal(publicMenu.status,200);
  assert.ok(!publicMenu.data.branches.some(b=>b.id===productionBranch));
  assert.equal((await request("/public/menu/branches/"+productionBranch)).status,404);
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
  assert.equal((await request(patch,{token:admin,method:"PATCH",body:{menuEnabled:false}})).status,200);
  assert.equal((await request("/admin/qr-menu",{token:admin,method:"PATCH",body:{menuEnabled:true,menuTitle:"Test menu"}})).status,200);
  assert.equal((await request("/public/menu/branches/"+salesBranch)).status,404);
});
test("employee account can enter own panel but is blocked immediately by admin",async()=>{
  const person=await request("/admin/eleman/people",{token:admin,body:{firstName:"Test",lastName:"Employee",login:"employee_test",password}});
  assert.equal(person.status,201,JSON.stringify(person.data));
  const login=await request("/auth/eleman-login",{body:{login:"employee_test",password}});
  assert.equal(login.status,200,JSON.stringify(login.data));
  const token=login.data.token;
  const overview=await request("/eleman/overview",{token});
  assert.equal(overview.status,200);
  const product=overview.data.products[0];
  assert.ok(product);
  assert.equal((await request("/admin/eleman/people/"+person.data.id+"/cash",{token:admin,body:{amount:100}})).status,200);
  const purchase=await request("/eleman/purchases",{token,body:{invoiceUrl:"test-fixture",lines:[{productId:product.id,unit:product.unit,qty:5,price:2}]}});
  assert.equal(purchase.status,201,JSON.stringify(purchase.data));
  const franchise=await request("/admin/branches",{token:admin,body:{name:"Test franchise",kind:"franchise",email:"franchise-test@example.com",password}});
  assert.equal(franchise.status,201,JSON.stringify(franchise.data));
  const line={productId:product.id,unit:product.unit,qty:3,price:3};
  const delivery=await request("/eleman/deliveries",{token,body:{branchId:franchise.data.id,payType:"debt",lines:[line,line]}});
  assert.equal(delivery.status,400);
  const after=await request("/eleman/overview",{token});
  assert.equal(after.data.products.find(p=>p.id===product.id).stock,5);
  const valid=await request("/eleman/deliveries",{token,body:{branchId:franchise.data.id,payType:"debt",lines:[line]}});
  assert.equal(valid.status,201,JSON.stringify(valid.data));
  const final=await request("/eleman/overview",{token});
  assert.equal(final.data.products.find(p=>p.id===product.id).stock,2);
  assert.equal((await request("/admin/accounting",{token})).status,403);
  assert.equal((await request("/admin/eleman/people/"+person.data.id+"/block",{token:admin,body:{}})).status,200);
  assert.equal((await request("/eleman/overview",{token})).status,401);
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
  const refund=await request("/refunds",{token:admin,body});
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
    const result=await request("/refunds",{token:admin,body:{items:[{productId:product,qty:1,price:2}]}});
    assert.equal(result.status,500);
    assert.deepEqual([stock(),count()],before);
  } finally { db.prepare=original; }
});
