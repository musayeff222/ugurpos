import { useState } from "react";
import { Link } from "react-router-dom";

async function send(action,body) {
  const res=await fetch("/api/auth/admin-recovery/"+action,{
    method:"POST",headers:{"Content-Type":"application/json","X-Ugur-Recovery":"1"},
    credentials:"same-origin",cache:"no-store",body:JSON.stringify(body)
  });
  const data=await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error || "Sorğu alınmadı. Yenidən cəhd edin.");
  return data;
}
export default function AdminRecovery(){
  const [ref,setRef]=useState("");
  const [done,setDone]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [copied,setCopied]=useState(false);
  async function submit(e){
    e.preventDefault();
    if(busy || done) return;
    const form=e.currentTarget;
    setBusy(true);setError("");
    try{
      if(!ref){
        setRef((await send("request",{})).reference);
        return;
      }
      const values=new FormData(form);
      const password=values.get("password");
      if(password!==values.get("repeat")) throw new Error("Şifrələr uyğun gəlmir.");
      await send("finish",{email:values.get("email"),password});
      form.reset();setDone(true);
    }catch(err){setError(err.message)}finally{setBusy(false)}
  }
  return <div className="crm-login" style={{padding:"20px 12px",minHeight:"100dvh",height:"auto"}}>
    <form onSubmit={submit} style={{maxWidth:"440px",width:"100%",minWidth:0}}>
      <div className="erp-brand crm-login__brand"><img className="erp-brand__mark" src="/icons/cigkofte-192.png" alt=""/><strong>UgurPOS</strong></div>
      <h1>{done?"Şifrə yeniləndi":"Admin şifrəsinin bərpası"}</h1>
      {done?<p>İndi yeni şifrə ilə daxil ola bilərsiniz.</p>:!ref?
        <p>Bu brauzerdə bərpa sorğusu yaradın. Hesab yalnız sayt sahibinin təsdiqindən sonra yenilənə bilər.</p>:
        <>
          <p>Yalnız sorğu nömrəsini dəstəyə bildirin. Şifrənizi paylaşmayın. Təsdiqdən sonra bu brauzerdə davam edin.</p>
          <div style={{background:"#eef7f2",color:"#164935",padding:12,borderRadius:10,margin:"12px 0",textAlign:"center"}}>
            <strong style={{display:"block",overflowWrap:"anywhere",fontFamily:"monospace",userSelect:"all",fontSize:14}}>{ref}</strong>
            <button type="button" style={{padding:10,color:"#165338",textDecoration:"underline",background:"transparent",border:0}} onClick={async()=>{
              try{await navigator.clipboard.writeText(ref);setCopied(true)}catch{setError("Nömrənin üzərinə basıb kopyalayın.")}
            }}>{copied?"Kopyalandı":"Sorğu nömrəsini kopyala"}</button>
          </div>
          <label className="erp-field">Admin e-poçtu<input type="email" name="email" autoComplete="username" required/></label>
          <label className="erp-field">Yeni şifrə (ən azı 12 simvol)<input type="password" name="password" autoComplete="new-password" minLength={12} required/></label>
          <label className="erp-field">Şifrəni təkrarla<input type="password" name="repeat" autoComplete="new-password" minLength={12} required/></label>
        </>}
      {error&&<p role="alert" className="login-error">{error}</p>}
      {!done&&<button className="btn-login admin-login-btn" disabled={busy} type="submit">{busy?"Gözləyin…":ref?"Şifrəni yenilə":"Sorğu yarat"}</button>}
      <Link className="crm-login__pos" to="/login/admin">Admin girişinə keç</Link>
    </form>
  </div>;
}
