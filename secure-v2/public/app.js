"use strict";
const $=id=>document.getElementById(id);
let token="",role="",viewer="",current=null;
const notify=(message,type="info")=>{const e=$("notice");e.hidden=false;e.textContent=message;e.className=type;};
async function api(route,body) {
  const headers={"accept":"application/json"};
  if(body!==undefined)headers["content-type"]="application/json";
  if(token)headers.authorization="Bearer "+token;
  const response=await fetch("/api/"+route,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});
  let data;try{data=await response.json();}catch{throw Error("Unexpected server response");}
  if(!response.ok)throw Error(data.error||"Request unsuccessful");
  return data;
}
function download(file,text,type="text/plain"){
  const url=URL.createObjectURL(new Blob([text],{type}));
  const link=document.createElement("a");link.href=url;link.download=file;document.body.appendChild(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function make(tag,cls="",text=""){const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;}
async function status(){
  try{const s=await api("status");$("eventSummary").textContent=s.configured?s.name+" · "+s.count+" participants · "+s.claimed+" boxes claimed":"No new event has been created yet. Contact your organizer.";}
  catch(err){$("eventSummary").textContent="Server unavailable: "+err.message;}
}
function showPage(){
  $("loginSection").hidden=!!token;
  $("participantSection").hidden=role!=="participant";
  $("adminSection").hidden=role!=="admin";
  $("sessionActions").hidden=!token;
  $("userLabel").textContent=role==="admin"?"Organizer":viewer;
}
async function signin(route,body){
  $("notice").hidden=true;
  try{const s=await api(route,body);token=s.token;role=s.role;viewer=s.name||"";
    $("participantCode").value="";$("adminPassword").value="";
    showPage();await refresh();await status();
  }catch(err){notify(err.message,"error");}
}
async function refresh(){
  if(!token)return;
  try{const state=await api("view");current=state;
    if(!state.configured){if(role==="admin"){$("adminRows").replaceChildren();$("statTotal").textContent="0";$("statClaimed").textContent="0";$("statRemaining").textContent="0";}
      else notify("This event was reset or deleted. Sign in again.","error");
      await status();return;}
    if(role==="admin")renderAdmin(state);else renderParticipant(state);
  }catch(err){if(/sign in|login|auth/i.test(err.message)){await logout(false);}notify(err.message,"error");}
}
function renderParticipant(state){
  const grid=$("participantBoxes");grid.replaceChildren();
  const mine=state.boxes.find(b=>b.pickedBy===state.viewer);
  $("myAssignment").hidden=!mine;
  if(mine)$("myAssignment").textContent="You picked Box "+mine.number+". Your recipient is "+mine.assigned+". Keep it a surprise!";
  for(const box of state.boxes){
    const btn=make("button","giftBox",box.pickedBy===state.viewer?"Your box":box.claimed?"Claimed":"Box "+box.number);
    btn.type="button";btn.disabled=!!mine||box.claimed||box.available===false;
    if(box.claimed)btn.classList.add("claimed");
    if(box.pickedBy===state.viewer)btn.classList.add("yours");
    btn.setAttribute("aria-label","Box "+box.number+", "+(box.claimed?"claimed":"available"));
    btn.addEventListener("click",()=>selectBox(box.number));grid.appendChild(btn);
  }
}
async function selectBox(number){
  if(!confirm("Claim Box "+number+"? After seeing your recipient, you cannot choose another box."))return;
  try{const s=await api("claim",{number});notify("Box "+number+" claimed. Your recipient is "+s.assigned+".","success");await refresh();await status();}
  catch(err){notify(err.message,"error");await refresh();}
}
function renderAdmin(state){
  const boxes=state.boxes;
  $("statTotal").textContent=String(boxes.length);
  $("statClaimed").textContent=String(boxes.filter(b=>b.claimed).length);
  $("statRemaining").textContent=String(boxes.filter(b=>!b.claimed).length);
  const tbody=$("adminRows");tbody.replaceChildren();
  for(const box of boxes){
    const tr=make("tr");tr.appendChild(make("td","",String(box.number)));
    tr.appendChild(make("td","",box.pickedBy||"Unclaimed"));
    tr.appendChild(make("td","",box.assigned||""));
    const td=make("td");
    if(box.claimed){const btn=make("button","tableButton","Remove claim");btn.type="button";btn.addEventListener("click",async()=>{
      if(!confirm("Remove "+box.pickedBy+"'s claim on Box "+box.number+"?"))return;
      try{await api("admin/unclaim",{number:box.number});await refresh();await status();}
      catch(err){notify(err.message,"error");}
    });td.appendChild(btn);}else td.textContent="—";
    tr.appendChild(td);tbody.appendChild(tr);
  }
}
async function logout(remote=true){
  if(remote&&token){try{await api("logout",{});}catch{}}
  token="";role="";viewer="";current=null;showPage();await status();
}
$("participantForm").addEventListener("submit",e=>{e.preventDefault();signin("participant/login",{name:$("participantName").value,code:$("participantCode").value});});
$("adminForm").addEventListener("submit",e=>{e.preventDefault();signin("admin/login",{password:$("adminPassword").value});});
$("logoutButton").addEventListener("click",()=>logout());
$("refreshParticipant").addEventListener("click",refresh);
$("refreshAdmin").addEventListener("click",refresh);
$("resetForm").addEventListener("submit",async e=>{
  e.preventDefault();const confirmText=$("resetConfirmation").value;
  if(confirmText!=="RESET EVENT"){notify("Type RESET EVENT exactly.","error");return;}
  if(!confirm("Replace all secure event boxes and participant codes?"))return;
  try{const result=await api("admin/reset",{eventName:$("eventName").value,names:$("newNames").value,confirm:confirmText});
    const csv=["Name,Access Code"].concat(result.access.map(x=>'"'+x.name.replaceAll('"','""')+'","'+x.code+'"')).join("\r\n");
    download("secret-santa-participant-codes.csv",csv,"text/csv");
    $("resetConfirmation").value="";
    notify("New event created for "+result.count+" people. Downloaded codes must be saved securely.","success");
    await refresh();await status();
  }catch(err){notify(err.message,"error");}
});
$("downloadBackup").addEventListener("click",async()=>{try{const data=await api("admin/backup");download("secret-santa-private-backup.json",JSON.stringify(data,null,2),"application/json");}catch(err){notify(err.message,"error");}});
$("clearEvent").addEventListener("click",async()=>{
  if(prompt("To delete all secure event data, type DELETE EVENT")!=="DELETE EVENT")return;
  try{await api("admin/clear",{confirm:"DELETE EVENT"});notify("Secure event cleared. You may now add new participants.","success");await refresh();await status();}
  catch(err){notify(err.message,"error");}
});
showPage();status();
setInterval(()=>{if(token)refresh();else status();},12000);
