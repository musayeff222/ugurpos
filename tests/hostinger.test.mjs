import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostingerKey } from "../server/utils/hostingerKey.js";

test("Hostinger workers share a private key across releases, isolated by domain", {skip:process.platform==="win32"}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-"));
  const release = (site,id) => path.join(root,"domains",site,"hbuilds","versions",id,"nodejs");
  try {
    assert.equal(hostingerKey(root), null);
    const first = hostingerKey(release("a","one"));
    assert.equal(first.length,96);
    assert.equal(first,hostingerKey(release("a","two")));
    assert.notEqual(first,hostingerKey(release("b","one")));
    const file=path.join(root,"domains","a",".ugurpos-private","jwt.key");
    assert.equal(fs.statSync(file).mode & 0o777,0o600);
    fs.writeFileSync(file,"invalid");
    assert.throws(()=>hostingerKey(release("a","one")),/Invalid private/);
    fs.chmodSync(file,0o644);
    assert.throws(()=>hostingerKey(release("a","two")),/Unsafe permissions/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
