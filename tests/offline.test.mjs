import test from "node:test";
import assert from "node:assert/strict";
import { enqueueItem,getQueue,mergeQueueIntoState } from "../src/offline/queue.js";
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
