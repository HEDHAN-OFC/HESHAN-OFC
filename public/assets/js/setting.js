const $=id=>document.getElementById(id),urlSid=new URLSearchParams(location.search).get('session')||'';
const SKIP_KEYS=new Set(['antiCall','antiCallVoiceUrl','timeMsgEnabled','timeMessages','cttChannels']);
let token=sessionStorage.getItem('bot_tok')||'',activeSchemas=[];
let timeMessages=[],editingTmIdx=-1,showAllTm=false,expandedTexts=new Set();

if(urlSid)$('phoneWrap').classList.add('hide');

function say(t,err=false){$('msg').textContent=t||'';$('msg').style.color=err?'#ef4444':'#10b981'}
function fmtUp(s){const h=Math.floor(s/3600),m=Math.floor((s%3600)/60);return h>0?`${h}h ${m}m`:`${m}m`}
function escHtml(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}
function fmt12(t){
  const m=String(t||'').match(/^(\d{2}):(\d{2})$/);
  if(!m)return t;
  let h=Number(m[1]);
  const ap=h>=12?'PM':'AM';
  h=h%12||12;
  return `${h}:${m[2]} ${ap}`;
}

async function api(url,body){
  const r=await fetch(url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','x-token':token},body:body?JSON.stringify(body):undefined});
  const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Request failed');return j;
}

function normPhone(v){
  let n=String(v||'').replace(/\D/g,'');
  if(n.startsWith('0')&&n.length===10)n='94'+n.slice(1);
  return n.length>=9&&n.length<=15?n:'';
}

function renderTimeMessages(){
  const wrap=$('tmList'),moreBtn=$('tmMoreBtn');
  if(!timeMessages.length){
    wrap.innerHTML='<div style="font-size:12px;color:var(--mut);text-align:center;padding:8px 0">No daily scheduled messages added yet.</div>';
    moreBtn.classList.add('hide');
    return;
  }

  const limit=showAllTm?timeMessages.length:2;
  const visible=timeMessages.slice(0,limit);

  wrap.innerHTML=visible.map((item,idx)=>{
    const full=String(item.message||'');
    const isLong=full.length>85;
    const isExpanded=expandedTexts.has(item.id);
    const shownText=isLong&&!isExpanded?full.slice(0,85)+'...':full;

    return `<div class="tm-item">
      <div class="tm-top">
        <span class="tm-meta">+${escHtml(item.number)} • ${escHtml(fmt12(item.time))}</span>
        <label class="sw sm" style="margin:0"><input type="checkbox" ${item.enabled!==false?'checked':''} onchange="toggleTmItem(${idx},this.checked)"><span class="sl"></span></label>
      </div>
      <div class="tm-body">${escHtml(shownText)}${isLong?` <span style="color:#fb7185;font-size:11.5px;font-weight:600;cursor:pointer" onclick="toggleTextExpand('${escHtml(item.id)}')">${isExpanded?'[Show less]':'[Read more]'}</span>`:''}</div>
      <div class="tm-actions">
        <button type="button" class="chip-btn" onclick="editTmItem(${idx})">Edit</button>
        <button type="button" class="chip-btn del" onclick="deleteTmItem(${idx})">Delete</button>
      </div>
    </div>`;
  }).join('');

  if(timeMessages.length>2){
    moreBtn.classList.remove('hide');
    moreBtn.textContent=showAllTm?'Show Less':`Read More (${timeMessages.length-2} more)`;
  }else{
    moreBtn.classList.add('hide');
  }
}

function toggleShowAllTm(){showAllTm=!showAllTm;renderTimeMessages()}
function toggleTextExpand(id){if(expandedTexts.has(id))expandedTexts.delete(id);else expandedTexts.add(id);renderTimeMessages()}
async function toggleTmItem(idx,val){if(timeMessages[idx]){timeMessages[idx].enabled=val;await save(true)}}

async function addOrUpdateTimeMsg(){
  const num=normPhone($('tmNumber').value);
  const time=($('tmTime').value||'').trim();
  const text=($('tmText').value||'').trim();

  if(!num)return say('Please enter a valid phone number (e.g. 94701234567).',true);
  if(!/^\d{2}:\d{2}$/.test(time))return say('Please select a valid daily time.',true);
  if(!text)return say('Please enter the message text.',true);

  if(editingTmIdx>=0&&timeMessages[editingTmIdx]){
    timeMessages[editingTmIdx]={...timeMessages[editingTmIdx],number:num,time,message:text};
    cancelEditTimeMsg();
  }else{
    timeMessages.push({id:'tm_'+Date.now()+'_'+Math.random().toString(36).slice(2,6),number:num,time,message:text,enabled:true});
    $('tmNumber').value='';$('tmText').value='';
  }
  renderTimeMessages();
  await save(true);
}

function editTmItem(idx){
  const item=timeMessages[idx];
  if(!item)return;
  editingTmIdx=idx;
  $('tmNumber').value=item.number;
  $('tmTime').value=item.time;
  $('tmText').value=item.message;
  $('tmAddBtn').textContent='Update Schedule';
  $('tmCancelBtn').classList.remove('hide');
  $('tmNumber').focus();
}

function cancelEditTimeMsg(){
  editingTmIdx=-1;
  $('tmNumber').value='';
  $('tmText').value='';
  $('tmAddBtn').textContent='+ Add Schedule';
  $('tmCancelBtn').classList.add('hide');
}

async function deleteTmItem(idx){
  if(editingTmIdx===idx)cancelEditTimeMsg();
  timeMessages.splice(idx,1);
  renderTimeMessages();
  await save(true);
}

function renderDynamic(schemas,settings){
  activeSchemas=Array.isArray(schemas)?schemas:[];
  const wrap=$('dynSections');
  wrap.innerHTML=activeSchemas.map(s=>{
    const list=(s.fields||[]).filter(f=>!SKIP_KEYS.has(f.key));
    if(!list.length)return '';
    const fields=list.map(f=>{
      const val=settings[f.key]!==undefined?settings[f.key]:f.default;
      const id='dyn_'+f.key;
      if(f.type==='toggle'){
        return `<div class="toggle"><span>${f.label}</span><label class="sw" style="margin:0"><input type="checkbox" id="${id}" ${val?'checked':''}><span class="sl"></span></label></div>`;
      }
      if(f.type==='select'){
        const opts=(f.options||[]).map(o=>`<option value="${o.value}" ${val===o.value?'selected':''}>${o.label}</option>`).join('');
        return `<label>${f.label}</label><select id="${id}">${opts}</select>`;
      }
      return `<label>${f.label}</label><input type="text" id="${id}" maxlength="${f.max||80}" placeholder="${f.placeholder||''}" value="${String(val||'').replace(/"/g,'&quot;')}">`;
    }).join('');
    return `<div class="sec">${s.section}</div>${fields}`;
  }).join('');
}

async function login(){
  const phone=($('phoneInput').value||'').trim();
  if(!urlSid&&!phone)return say('Please enter your bot phone number.',true);
  try{
    const j=await api('/api/login',{phoneNumber:phone,sessionId:urlSid,password:$('pw').value});
    token=j.token;sessionStorage.setItem('bot_tok',token);say('');load();
  }catch(e){say(e.message,true)}
}

async function load(){
  try{
    const j=await api('/api/settings');
    $('login').classList.add('hide');$('panel').classList.remove('hide');
    $('botName').value=j.settings.botName;$('prefix').value=j.settings.prefix;$('mode').value=j.settings.mode;
    $('autoRead').checked=Boolean(j.settings.autoRead);
    $('antiCall').checked=j.settings.antiCall!==false;
    $('timeMsgEnabled').checked=j.settings.timeMsgEnabled!==false;
    timeMessages=Array.isArray(j.settings.timeMessages)?j.settings.timeMessages:[];
    renderTimeMessages();
    $('botNum').textContent=j.botNumber||'Linked';$('uptime').textContent=fmtUp(j.uptime||0);
    renderDynamic(j.schemas||[],j.settings||{});
  }catch{logout()}
}

async function save(isQuick=false){
  try{
    const payload={
      botName:$('botName').value,
      prefix:$('prefix').value,
      mode:$('mode').value,
      autoRead:$('autoRead').checked,
      antiCall:$('antiCall').checked,
      timeMsgEnabled:$('timeMsgEnabled').checked,
      timeMessages
    };
    for(const s of activeSchemas){
      for(const f of s.fields||[]){
        if(SKIP_KEYS.has(f.key))continue;
        const el=$('dyn_'+f.key);
        if(!el)continue;
        payload[f.key]=f.type==='toggle'?el.checked:el.value;
      }
    }
    await api('/api/settings',payload);
    say(isQuick?'Schedule saved!':'Saved to database! Settings will persist across restarts.');
  }catch(e){say(e.message,true)}
}

async function newPw(){
  if(!confirm('Generate a new password? It will be sent to your WhatsApp.'))return;
  try{await api('/api/password',{});say('New password sent to your WhatsApp.');setTimeout(logout,1500)}
  catch(e){say(e.message,true)}
}

function logout(){token='';sessionStorage.removeItem('bot_tok');$('panel').classList.add('hide');$('login').classList.remove('hide')}

if(token)load();
$('pw').addEventListener('keydown',e=>{if(e.key==='Enter')login()});
