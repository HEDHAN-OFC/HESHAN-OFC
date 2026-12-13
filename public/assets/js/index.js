const $=id=>document.getElementById(id);
let mySid='',pollTimer=null,lastCode='',pairOpen=false;

function say(t,type='ok'){const e=$('msg');e.textContent=t||'';e.style.color=type==='err'?'#ef4444':type==='info'?'#9ca3af':'#10b981'}
function tab(t){$('pq').classList.toggle('hide',t!=='q');$('pp').classList.toggle('hide',t!=='p');$('tq').classList.toggle('on',t==='q');$('tp').classList.toggle('on',t==='p')}
function showCode(c){if(!c)return;lastCode=c;$('code').textContent=c;$('codeBox').classList.remove('hide')}
function hideCode(){lastCode='';$('code').textContent='---- ----';$('codeBox').classList.add('hide')}
function copyCode(){if(!lastCode)return;navigator.clipboard?.writeText(lastCode).then(()=>say('Pairing code copied to clipboard.'))}

async function loadPublicStats(){
  try{
    const t0=performance.now();
    const r=await fetch('/api/public-stats',{cache:'no-store'}),j=await r.json();
    $('latency').textContent=Math.max(1,Math.round(performance.now()-t0))+' ms';
    $('activeCount').textContent=typeof j.activeBots==='number'?j.activeBots:'1';
  }catch{$('activeCount').textContent='-';$('latency').textContent='-'}
}

async function startPairing(){
  if(pairOpen){
    pairOpen=false;$('pairCollapse').classList.remove('open');$('openPairTxt').textContent='Pair Device (QR / Code)';return;
  }
  const b=$('openPairBtn');b.disabled=true;$('openPairTxt').textContent='Initializing...';
  try{
    if(!mySid){
      const r=await fetch('/api/create-session',{method:'POST',headers:{'Content-Type':'application/json'}});
      const j=await r.json();if(!r.ok)throw new Error(j.error||'Unable to start pairing');
      mySid=j.sessionId;
    }
    pairOpen=true;$('pairCollapse').classList.add('open');$('doneBox').classList.add('hide');$('pairArea').classList.remove('hide');
    $('openPairTxt').textContent='Close Pairing Options';
    poll();
  }catch(e){say(e.message,'err');$('openPairTxt').textContent='Pair Device (QR / Code)'}
  finally{b.disabled=false}
}

function pairAnother(){
  clearTimeout(pollTimer);mySid='';hideCode();$('qr').classList.add('hide');$('qrwait').classList.remove('hide');
  $('doneBox').classList.add('hide');say('');pairOpen=false;startPairing();
}

async function poll(){
  clearTimeout(pollTimer);
  if(!mySid)return;
  try{
    const r=await fetch(`/api/status?session=${encodeURIComponent(mySid)}`,{cache:'no-store'}),j=await r.json();
    if(j.state==='connected'){
      pairOpen=false;$('pairCollapse').classList.remove('open');$('openPairTxt').textContent='Pair Device (QR / Code)';
      $('settingLink').href='/setting?session='+encodeURIComponent(mySid);
      $('doneBox').classList.remove('hide');
      say('Connected! Check your WhatsApp for your private Settings link & password.');
      loadPublicStats();return;
    }
    if(j.pairCode){showCode(j.pairCode);say('Enter the pairing code in WhatsApp to finish linking.','info')}
    if(j.qr){$('qr').src=j.qr;$('qr').classList.remove('hide');$('qrwait').classList.add('hide')}
  }catch{}
  pollTimer=setTimeout(poll,2500);
}

async function getCode(){
  say('');hideCode();const b=$('pairBtn');b.disabled=true;b.textContent='Generating...';
  try{
    const r=await fetch('/api/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:mySid,number:$('num').value})});
    const j=await r.json();if(!r.ok)throw new Error(j.error||'Pairing failed');
    showCode(j.code);say('Pairing code generated. Confirm it in WhatsApp Linked Devices.');
  }catch(e){
    const m=String(e?.message||'');
    say(m.toLowerCase().includes('rate-overlimit')?'WhatsApp rate limit reached. Wait 20–30 minutes or use QR Code instead.':(m||'Error'),'err');
  }finally{b.disabled=false;b.textContent='Generate Pair Code'}
}

async function resetPair(){
  if(!mySid)return;
  say('Refreshing session...','info');hideCode();$('qr').classList.add('hide');$('qrwait').classList.remove('hide');
  try{
    const r=await fetch('/api/reset-pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:mySid})});
    const j=await r.json();if(!r.ok)throw new Error(j.error||'Reset failed');
    say(j.message);
  }catch(e){say(e.message,'err')}
  poll();
}

$('num').addEventListener('keydown',e=>{if(e.key==='Enter')getCode()});
loadPublicStats();setInterval(loadPublicStats,15000);
