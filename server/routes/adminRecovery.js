import { Router } from "express";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { getDb } from "../db/index.js";
import { isRetiredPassword } from "../utils/securityConfig.js";

// A support reference is public. Only the original HTTPS browser holds the
// proof. No HTTP route can approve a request or choose the target account.
const router = Router();
const name = "__Host-ugur-recovery";
const cookie = { httpOnly:true, secure:true, sameSite:"strict", path:"/" };
const reference = key => createHash("sha256").update(key).digest("hex").slice(0,32);
function proof(req) {
  const raw = (req.headers.cookie || "").split(";").map(v=>v.trim()).find(v=>v.startsWith(name+"="));
  const key = raw?.slice(name.length+1);
  return key && /^[a-f0-9]{64}$/.test(key) ? key : null;
}
router.use((req,res,next)=>{
  res.set("Cache-Control","no-store");
  if (!req.is("application/json") || req.get("X-Ugur-Recovery") !== "1" ||
      (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin")) return res.sendStatus(403);
  next();
});

router.post("/request",(req,res)=>{
  const key = proof(req) || randomBytes(32).toString("hex");
  res.cookie(name,key,{...cookie,maxAge:3600000});
  res.json({reference:reference(key)});
});

router.post("/finish",async(req,res)=>{
  const key=proof(req);
  const {password,email}=req.body || {};
  if (!key || typeof email!=="string" || email.length>255) return res.sendStatus(403);
  if (typeof password!=="string" || password.trim().length<12 || Buffer.byteLength(password)>72 || isRetiredPassword(password)) {
    return res.status(400).json({error:"Ən azı 12 simvoldan ibarət yeni şifrə seçin. Hədd 72 baytdır."});
  }
  const db=getDb();
  const ref=reference(key);
  const account=db.prepare(`SELECT u.id,u.password_hash FROM admin_recovery r JOIN users u ON u.id=r.user_id
    WHERE r.request_ref=? AND r.expires_at>? AND u.email=? AND u.role='admin'`)
    .get(ref,Date.now(),email.trim().toLowerCase());
  const denied=()=>res.status(403).json({error:"Sorğu təsdiqlənməyib, vaxtı bitib və ya e-poçt uyğun deyil."});
  if(!account) return denied();
  if(await bcrypt.compare(password,account.password_hash)) return res.status(400).json({error:"Fərqli şifrə seçin."});
  const hash=await bcrypt.hash(password,12);
  const changed=db.transaction(()=>{
    const used=db.prepare(`UPDATE admin_recovery SET request_ref=NULL, expires_at=0, session_version=COALESCE(session_version,0)+1
      WHERE user_id=? AND request_ref=? AND expires_at>?`).run(account.id,ref,Date.now());
    if(used.changes!==1) return false;
    const saved=db.prepare("UPDATE users SET password_hash=? WHERE id=? AND role='admin' AND email=? AND password_hash=?")
      .run(hash,account.id,email.trim().toLowerCase(),account.password_hash);
    if(saved.changes!==1) throw new Error("Account changed during recovery");
    return true;
  })();
  if(!changed) return denied();
  res.clearCookie(name,cookie);
  res.json({ok:true});
});
export default router;
