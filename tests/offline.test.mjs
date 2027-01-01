import test from "node:test";
import assert from "node:assert/strict";
import { enqueueItem,getQueue,getQueueCount,mergeQueueIntoState } from "../src/offline/queue.js";
import { offlineGet,offlineSet } from "../src/offline/storage.js";
const data=new Map();
globalThis.localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
test("offline queue never merges another branch's sales and rejects unscoped writes",()=>{
  assert.throws(()=>enqueueItem({id:"unscoped"}));
  const sale={id:"s1",clientSaleId:"s1",items:[{productId:"p",qty:2}]};
  enqueueItem({id:"s1",branchId:"a",type:"sale",local:sale});
  enqueueItem({id:"s1",branchId:"a",type:"sale",local:sale});
  enqueueItem({id:"s2",branchId:"b",type:"sale",local:{...sale,id:"s2",clientSaleId:"s2"}});
  const state={sales:[],products:[{id:"p",stock:5}]};
  assert.equal(getQueue().length,2);
  assert.equal(getQueueCount("a"),1);
  assert.equal(getQueueCount("b"),1);
  assert.equal(getQueueCount(null),0);
  assert.equal(mergeQueueIntoState(state,"a").products[0].stock,3);
  assert.equal(mergeQueueIntoState(state,"a").sales.length,1);
  assert.deepEqual(mergeQueueIntoState(state,"c"),state);
  assert.deepEqual(mergeQueueIntoState(state),state);
});
test("desktop vault migrates plaintext only after encrypted write succeeds",()=>{
  const vault=new Map();
  globalThis.window={ugurpos:{isDesktop:true,vault:(op,key,value)=>{
    if(op==="get")return {ok:true,value:vault.get(key)??null};
    if(op==="set"){vault.set(key,value);return {ok:true};}
    return {ok:false};
  }}};
  localStorage.setItem("migration","legacy");
  assert.equal(offlineGet("migration"),"legacy");
  assert.equal(localStorage.getItem("migration"),null);
  assert.equal(vault.get("migration"),"legacy");
  window.ugurpos.vault=()=>({ok:false});
  assert.throws(()=>offlineSet("failed","sensitive"));
  assert.equal(localStorage.getItem("failed"),null);
  delete globalThis.window;
});
test("offline stock checks aggregate repeated lines and recipe consumption",async()=>{
  const {stockRequirements}=await import("../src/offline/stock.js");
  const products=[{id:"p",name:"Bread",stock:2},{id:"g",name:"Flour",unit:"qram",stock:250},{id:"r",name:"Meal",ingredients:[{name:"Flour",grams:100}]}];
  assert.throws(()=>stockRequirements(products,[{productId:"p",qty:2},{productId:"p",qty:1}]));
  assert.throws(()=>stockRequirements(products,[{productId:"r",qty:3}]));
  assert.equal(stockRequirements(products,[{productId:"r",qty:2}]).get(products[1]),200);
});
test("250 gram refund and cash validations match online",async()=>{
  const {unitPriceForCart}=await import("../src/utils/grams.js");
  const {buildLocalSale}=await import("../src/offline/localRecords.js");
  const price=unitPriceForCart({unit:"qram",price1:12});
  const sale={items:[{qty:250,price}],paymentType:"cash",paidAmount:3};
  assert.equal(buildLocalSale(sale,"sample").total,3);
  assert.throws(()=>buildLocalSale({...sale,paidAmount:2},"sample"));
  assert.throws(()=>buildLocalSale({...sale,paymentType:"partial",cashAmount:-1,posAmount:4},"sample"));
});

test("unreadable queue cannot be overwritten and customer balance changes once",()=>{
  const local={id:"offline-1",clientSaleId:"offline-1",items:[],paymentType:"open",customerId:"c",total:10};
  enqueueItem({id:local.id,branchId:"audit",type:"sale",local});
  const read=localStorage.getItem;
  try {
    localStorage.getItem=()=>{throw Error("temporary fault")};
    assert.throws(()=>enqueueItem({id:"other",branchId:"audit"}));
  } finally {localStorage.getItem=read;}
  const state=mergeQueueIntoState({customers:[{id:"c",debt:5}]},"audit");
  assert.equal(mergeQueueIntoState(state,"audit").customers[0].debt,15);
});
test("offline balance excludes previous day, includes cash repayments, refunds and expenses",async()=>{
  const {estimateLocalBalance}=await import("../src/offline/balance.js");
  const createdAt="2025-01-02T10:00:00";
  const result=estimateLocalBalance({
    sales:[{paymentType:"cash",total:90,createdAt:"2025-01-01T10:00:00"},{paymentType:"cash",total:30,createdAt},{paymentType:"refund",cashAmount:-4,createdAt}],
    customerPayments:[{amount:6,createdAt}],expense:[{amount:3,date:"2025-01-02"}],cashWithdrawals:[{amount:5,createdAt}]
  },new Date(createdAt));
  assert.equal(result.balance,24);
});
test("discount cents are shared across products without rounding loss",async()=>{
  const {allocatedLines,refundCents}=await import("../shared/ledger.js");
  const lines=allocatedLines({total:7.01,items:[{id:"a",price:5,qty:1},{id:"b",price:5,qty:1}]});
  assert.equal(lines.reduce((sum,line)=>sum+refundCents(line,0,0.5)+refundCents(line,0.5,0.5),0),701);
});

test("offline permission keeps negative balances without skipping product checks",async()=>{
  const {stockRequirements}=await import("../src/offline/stock.js");
  const {formatStockLabel}=await import("../src/utils/grams.js");
  const products=[{id:"g",name:"Flour",unit:"qram",stock:0},{id:"r",name:"Meal",ingredients:[{name:"Flour",grams:50}]}];
  const items=[{productId:"r",qty:3}];
  assert.throws(()=>stockRequirements(products,items));
  assert.equal(stockRequirements(products,items,true,true).get(products[0]),150);
  assert.throws(()=>stockRequirements(products,[{productId:"bad",qty:1}],true,true));
  assert.throws(()=>stockRequirements(products,[{productId:"g",qty:-1}],true,true));
  const local={id:"recipe",clientSaleId:"recipe",items};
  enqueueItem({id:local.id,branchId:"recipe-only",type:"sale",local});
  const state=mergeQueueIntoState({products},"recipe-only");
  assert.equal(formatStockLabel(state.products[0].stock,"qram"),"-150 qram");
  assert.equal(mergeQueueIntoState(state,"recipe-only").products[0].stock,-150);
});

test("offline missing recipe ingredients keep a single negative balance",async()=>{
  const {stockRequirements}=await import("../src/offline/stock.js");
  const products=[{id:"r",name:"Meal",ingredients:[{name:"Spice",grams:25}]}];
  const items=[{productId:"r",qty:2},{productId:"r",qty:1}];
  assert.throws(()=>stockRequirements(products,items));
  assert.doesNotThrow(()=>stockRequirements(products,items,true,true));
  assert.equal(products.length,1);
  const local={id:"missing",clientSaleId:"missing",items};
  enqueueItem({id:local.id,branchId:"missing",type:"sale",local});
  const state=mergeQueueIntoState({products},"missing");
  assert.equal(state.products.length,2);
  assert.equal(state.products[1].stock,-75);
  assert.equal(mergeQueueIntoState(state,"missing").products[1].stock,-75);
});

test("offline balance follows the Baku closing minute independent of device time zone",async()=>{
  const {estimateLocalBalance}=await import("../src/offline/balance.js");
  const state={branchSettings:{businessOpenTime:"09:00",businessCloseTime:"02:30"},
    sales:[{paymentType:"cash",total:12,createdAt:"2026-12-31T20:01:00Z"}],
    cashWithdrawals:[{amount:2,createdAt:"2027-01-01 01:30:00"}]};
  const before=estimateLocalBalance(state,new Date("2026-12-31T22:29:59Z"));
  assert.equal(before.window.businessDate,"2026-12-31");
  assert.equal(before.balance,10);
  const after=estimateLocalBalance(state,new Date("2026-12-31T22:30:00Z"));
  assert.equal(after.window.businessDate,"2027-01-01");
  assert.equal(after.balance,0);
});

test("multi-day shifts skip the closed gap and support a midnight closing or 24 hours",async()=>{
  const {isTimestampInReportRange,businessDateAt}=await import("../shared/businessClock.js");
  const included=t=>isTimestampInReportRange("2027-01-02 "+t,"2027-01-01","2027-01-03","09:00","02:00");
  assert.equal(included("01:59"),true);
  assert.equal(included("02:00"),false);
  assert.equal(included("09:00"),true);
  assert.equal(businessDateAt("2027-01-02 00:00","09:00","00:00"),"2027-01-02");
  assert.equal(businessDateAt("2027-01-02 08:59","09:00","09:00"),"2027-01-01");
  assert.equal(businessDateAt("2027-01-02 09:00","09:00","09:00"),"2027-01-02");
});
