import { sb } from './db.js';
import { GYM_SHORT_NAME } from './config.js';

/* =====================================================================
   Logic carried over from the prototype
   ===================================================================== */
const DAY = 86400000;
const CAD = { R: 1, A: 7, G: 14 };
const POSES = [['front','Front'],['side','Side'],['back','Back']];
const PHOTO_BUCKET = 'progress-photos';
const RAGNAME = { R: 'Red, daily', A: 'Amber, weekly', G: 'Green, fortnightly' };
const GOALNAME = { lose: 'Fat loss', gain: 'Muscle gain', maintain: 'Maintenance' };
function fmtISO(d){ return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
function parseISO(s){ const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); }
function todayStr(){ return fmtISO(new Date()); }
function daysBetween(a, b){ return Math.round((parseISO(b) - parseISO(a)) / DAY); }
function addDays(s, n){ const d = parseISO(s); d.setDate(d.getDate() + n); return fmtISO(d); }

function checkStatus(c, today){
  if (c.pausedUntil && c.pausedUntil >= today)
    return { key:'paused', label:'Paused until ' + fmtShort(c.pausedUntil), diff:-999, since:0, rank:3 };
  // After a break, the clock restarts from the day the break ended.
  const from = (c.pausedUntil && c.pausedUntil > c.lastCheckIn) ? c.pausedUntil : c.lastCheckIn;
  const since = daysBetween(from, today);
  const diff = since - CAD[c.rag];
  if (diff > 0) return { key:'overdue', label:'Overdue by ' + diff + (diff===1?' day':' days'), diff, since, rank:0 };
  if (diff === 0) return { key:'due', label:'Due today', diff, since, rank:1 };
  return { key:'ok', label:'On track, due in ' + (-diff) + (diff===-1?' day':' days'), diff, since, rank:2 };
}
const fmtShort = s => parseISO(s).toLocaleDateString('en-GB', { day:'numeric', month:'short' });

function regressionPerWeek(pts){
  const n = pts.length; if (n < 5) return null;
  const mx = pts.reduce((a,p)=>a+p[0],0)/n, my = pts.reduce((a,p)=>a+p[1],0)/n;
  let num = 0, den = 0; pts.forEach(p => { num += (p[0]-mx)*(p[1]-my); den += (p[0]-mx)**2; });
  return den === 0 ? null : (num/den) * 7;
}
const avg = a => a.length ? a.reduce((x,y)=>x+y,0)/a.length : null;

function evaluate(c, logs, today){
  const flags = [];
  const sorted = [...logs].sort((a,b)=>a.date<b.date?-1:1);
  if (!sorted.length) return { flags:[{sev:'med', title:'No data submitted yet', detail:'This member has not filled in a check-in yet. A nudge is the first step.'}], stats:{} };
  const last = sorted[sorted.length-1];
  const gap = daysBetween(last.date, today);
  const l7 = sorted.filter(l => daysBetween(l.date, today) <= 6);
  const l14 = sorted.filter(l => daysBetween(l.date, today) <= 13);
  const num = (arr, k) => arr.map(l => l[k]).filter(v => v != null);
  const stats = {
    weight: last.weight, bf: [...sorted].reverse().find(l => l.bf != null)?.bf ?? null,
    kcal: avg(num(l7,'kcalIn')), prot: avg(num(l7,'protein')), burn: avg(num(l7,'kcalOut')),
    logged7: l7.length, gap,
    sleep: avg(num(l7,'sleep')), mood: avg(num(l7,'mood')), steps: avg(num(l7,'steps'))
  };
  const wpts = l14.filter(l => l.weight != null).map(l => [14 - daysBetween(l.date, today), l.weight]);
  const slope = regressionPerWeek(wpts);
  stats.slope = slope;
  stats.slopePct = (slope == null || !last.weight) ? null : slope / last.weight * 100;

  const onBreak = c.pausedUntil && c.pausedUntil >= last.date;
  if (onBreak && c.pausedUntil >= today) flags.push({ sev:'good', title:'On a break until ' + fmtDate(c.pausedUntil), detail:'Check-in reminders and missing-data flags are paused.' });
  else if (onBreak) { /* gap is explained by the break */ }
  else if (gap > 5) flags.push({ sev:'high', title:'No data for ' + gap + ' days', detail:'Last entry was ' + fmtDate(last.date) + '. Worth a personal message before they drift.' });
  else if (gap > 3) flags.push({ sev:'med', title:'No data for ' + gap + ' days', detail:'Entries have dropped off recently.' });

  if (l7.length >= 3 && stats.kcal != null && stats.prot != null){
    const kr = stats.kcal / c.kcalT, pr = stats.prot / c.protT;
    if (kr < .75) flags.push({ sev:'high', title:'Intake well below target', detail:'Averaging ' + Math.round(stats.kcal) + ' kcal against a target of ' + c.kcalT + ' over the last ' + l7.length + ' entries. Check this is intentional and sustainable.' });
    else if (kr < .88) flags.push({ sev:'med', title:'Intake under target', detail:'Averaging ' + Math.round(stats.kcal) + ' kcal against ' + c.kcalT + '.' });
    else if (kr > 1.15 && c.goal === 'lose') flags.push({ sev:'med', title:'Intake above target', detail:'Averaging ' + Math.round(stats.kcal) + ' kcal against ' + c.kcalT + ' with a fat loss goal.' });
    if (pr < .8) flags.push({ sev:'med', title:'Protein short of target', detail:'Averaging ' + Math.round(stats.prot) + 'g against ' + c.protT + 'g. Quick win: add a protein source at breakfast.' });
    if (stats.burn != null){
      const def = stats.burn - stats.kcal;
      if (def > 1000) flags.push({ sev:'high', title:'Large daily calorie deficit', detail:'Burning about ' + Math.round(def) + ' kcal more than they eat each day. Risk of under-fuelling.' });
    }
  }
  if (stats.slopePct != null){
    const w = Math.abs(slope).toFixed(1);
    if (stats.slopePct < -1) flags.push({ sev:'high', title:'Weight falling quickly', detail:'Trend is about -' + w + 'kg per week, which is faster than a sustainable rate.' });
    else if (c.goal === 'lose' && stats.slopePct > 0.1) flags.push({ sev:'med', title:'Weight trending up on a fat loss goal', detail:'Trend is about +' + w + 'kg per week over the last two weeks.' });
    else if (c.goal === 'gain' && stats.slopePct < -0.05) flags.push({ sev:'med', title:'Not gaining as planned', detail:'Weight trend is flat or slipping against a muscle gain goal.' });
    else if (c.goal === 'maintain' && Math.abs(stats.slopePct) > 0.7) flags.push({ sev:'med', title:'Weight drifting from maintenance', detail:'Trend is about ' + (slope>0?'+':'-') + w + 'kg per week.' });
  }
  [['sleep','Sleep','sleepNote'],['mood','Mood','moodNote']].forEach(([k, label, nk]) => {
    const rated = l7.filter(l => l[k] != null), low = rated.filter(l => l[k] < 6);
    if (!low.length) return;
    const latest = low[low.length-1], worst = Math.min(...low.map(l => l[k]));
    const said = latest[nk] ? ' They said: \u201C' + latest[nk] + '\u201D' : '';
    flags.push({ sev: (worst <= 3 || low.length >= 3) ? 'high' : 'med',
      title: label + ' rated low (' + latest[k] + '/10' + (low.length > 1 ? ', ' + low.length + ' times this week' : '') + ')',
      detail: 'Lowest this week ' + worst + '/10, latest on ' + fmtDate(latest.date) + '.' + said });
  });
  if (l7.length >= 6) flags.push({ sev:'good', title:'Consistent logging', detail:'Entries on ' + l7.length + ' of the last 7 days. Worth recognising.' });
  if (!flags.some(f => f.sev === 'high' || f.sev === 'med') && !(c.pausedUntil && c.pausedUntil >= today)) flags.unshift({ sev:'good', title:'On track', detail:'Intake, protein and weight trend are all within range of their targets.' });
  return { flags, stats };
}

function normalisePhone(p){
  let d = (p || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) return d.slice(1);
  if (d.startsWith('00')) return d.slice(2);
  if (d.startsWith('0')) return '44' + d.slice(1);
  return d;
}

/* =====================================================================
   State and helpers
   ===================================================================== */
const S = {
  session:null, me:null, view:null,
  people:[], staff:[], members:[], logs:{}, notes:{},
  sel:null, coachFilter:'all', search:'', showArchived:false,
  intent:null, draft:'', markDone:true, formDate:null,
  photos:{}, photoUrls:{}, cmp:{}, lightbox:null, photoBusy:false, clientTab:'overview',
  loginSent:false, loginEmail:'', verifying:false, loginErr:'', channel:null, pending:false, onboard:false, onboardErr:'', onboardBusy:false
};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const first = n => (n || '').trim().split(/\s+/)[0] || 'there';
const fmtDate = s => s ? parseISO(s).toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' }) : '';
const fmt1 = v => (Math.round(v*10)/10).toFixed(1);
const isStaff = () => !!S.me && (S.me.role === 'coach' || S.me.role === 'admin');
const isAdmin = () => !!S.me && S.me.role === 'admin';
function toast(msg){ const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(()=>t.classList.remove('show'), 2600); }
const ragChip = r => '<span class="rag ' + r + '"><i></i>' + r + '</span>';
const statusChip = st => '<span class="st ' + st.key + '">' + esc(st.label) + '</span>';
const sevTag = { high:'High', med:'Review', good:'Good' };

const staffName = id => S.staff.find(s => s.id === id)?.name || 'Unassigned';
const coachLabel = name => 'Coach ' + first(name);
function toClient(p){
  return { id:p.id, name:p.full_name || p.email || 'New member', email:p.email || '', phone:p.phone || '', role:p.role,
    rag:p.rag, coachId:p.coach_id, coach:staffName(p.coach_id), goal:p.goal, kcalT:p.kcal_target, protT:p.protein_target,
    start:p.start_date, lastCheckIn:p.last_coach_contact, active:p.active, pausedUntil:p.paused_until || null };
}
const n = v => v == null ? null : Number(v);
const toLog = r => ({ date:r.entry_date, kcalIn:n(r.kcal_in), kcalOut:n(r.kcal_out), protein:n(r.protein), weight:n(r.weight), bf:n(r.body_fat), note:r.note || '',
  sleep:n(r.sleep_rating), mood:n(r.mood_rating), steps:n(r.steps), sleepNote:r.sleep_note || '', moodNote:r.mood_note || '' });
const byId = id => S.members.find(c => c.id === id) || S.people.map(toClient).find(c => c.id === id);
const logsOf = id => S.logs[id] || [];
const evalFor = c => evaluate(c, logsOf(c.id), todayStr());

/* =====================================================================
   Sign-in and data loading
   ===================================================================== */
// Sign-in links land here as ?token_hash=...&type=... (or with an error after #).
// Finishing the sign-in in the page means email scanners that open links can't use them up.
(function handleSignInLink(){
  const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
  const tokenHash = q.get('token_hash'), type = q.get('type');
  const errCode = h.get('error_code') || q.get('error_code');
  const clean = () => history.replaceState(null, '', location.pathname);
  if (errCode){
    S.loginErr = errCode === 'otp_expired'
      ? 'That sign-in link has expired or was already used. Enter your email to get a new one.'
      : 'That sign-in link didn\u2019t work. Enter your email to get a new one.';
    clean();
  }
  // Don't sign in automatically: email security scanners open links in a real browser and would use up
  // the one-time token (and the code that shares it). A real person taps the button instead.
  if (tokenHash && type){ S.pendingLink = { tokenHash, type }; clean(); }
})();

// ---------- Installable app ----------
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.me) render(); });
addEventListener('appinstalled', () => { S.installEvt = null; toast('Installed. Open it from your home screen.'); render(); });
function installHtml(){
  if (isStandalone() || (() => { try { return localStorage.getItem('hideInstall') === '1'; } catch { return false; } })()) return '';
  if (S.installEvt) return '<div class="install"><span>Get the app on your phone</span><button class="btn sm" data-act="install">Install app</button><button class="linkbtn small" data-act="hideInstall">Not now</button></div>';
  if (isIOS) return '<div class="install"><span>Add to your home screen: tap <b>Share</b> \u2191 then <b>Add to Home Screen</b></span><button class="linkbtn small" data-act="hideInstall">Hide</button></div>';
  return '';
}

// Remember which email is signing in, so the code box survives the app restarting while you check your email.
const store = { get(k){ try { return localStorage.getItem(k); } catch { return null; } }, set(k, v){ try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
(function restorePendingSignIn(){
  const em = store.get('pendingEmail'), at = Number(store.get('pendingAt') || 0);
  if (em && Date.now() - at < 60 * 60 * 1000){ S.loginEmail = em; S.loginSent = true; S.sentAt = at; }
})();
function clearPending(){ store.set('pendingEmail', null); store.set('pendingAt', null); }

sb.auth.onAuthStateChange((event, session) => {
  const had = !!S.session;
  S.session = session;
  if (session && !had) setTimeout(load, 0);           // never await Supabase calls inside this callback
  if (!session && (had || event === 'INITIAL_SESSION')) { S.me = null; S.view = null; stopLive(); render(); }
});

async function load(){
  const { data:me, error } = await sb.from('profiles').select('*').eq('id', S.session.user.id).single();
  if (error || !me){ renderMessage('Your login works, but your profile could not be loaded. Ask the gym admin to check your account.', error?.message); return; }
  S.me = me;
  if (isStaff()){ await loadStaffData(); startLive(); }
  else await loadMemberData();
  S.view = S.view || (isStaff() ? 'checkins' : 'today');
  render();
}

async function loadMemberData(){
  const { data, error } = await sb.from('check_ins').select('*').eq('member_id', S.me.id)
    .gte('entry_date', addDays(todayStr(), -90)).order('entry_date');
  if (error){ toast('Could not load your entries: ' + error.message); return; }
  S.logs = { [S.me.id]: data.map(toLog) };
  const ph = await sb.from('progress_photos').select('*').eq('member_id', S.me.id).order('taken_on');
  S.photos = {}; (ph.data || []).forEach(r => (S.photos[r.member_id] ||= []).push(r));
}

async function loadStaffData(){
  const [p, c, nt, ph] = await Promise.all([
    sb.from('profiles').select('*').order('full_name'),
    sb.from('check_ins').select('*').gte('entry_date', addDays(todayStr(), -60)).order('entry_date'),
    sb.from('coach_notes').select('*'),
    sb.from('progress_photos').select('*').order('taken_on')
  ]);
  const err = p.error || c.error || nt.error;
  if (err){ toast('Could not load data: ' + err.message); return; }
  S.people = p.data;
  S.staff = p.data.filter(x => x.role !== 'member').map(x => ({ id:x.id, name:x.full_name || x.email, role:x.role }));
  S.members = p.data.filter(x => x.role === 'member' && x.active).map(toClient);
  S.logs = {}; c.data.forEach(r => (S.logs[r.member_id] ||= []).push(toLog(r)));
  S.notes = {}; nt.data.forEach(r => { S.notes[r.member_id] = r.notes; });
  S.photos = {}; (ph.data || []).forEach(r => (S.photos[r.member_id] ||= []).push(r));
  if (!S.members.some(m => m.id === S.sel)) S.sel = S.members[0]?.id || null;
}

// Coaches see new member entries arrive without refreshing.
function startLive(){
  if (S.channel) return;
  S.channel = sb.channel('check-ins')
    .on('postgres_changes', { event:'*', schema:'public', table:'check_ins' }, () => {
      clearTimeout(startLive.t);
      startLive.t = setTimeout(async () => {
        await loadStaffData();
        const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
        if (typing) S.pending = true; else render();
        toast('New check-in data received');
      }, 800);
    }).subscribe();
}
function stopLive(){ if (S.channel){ sb.removeChannel(S.channel); S.channel = null; } }

/* =====================================================================
   Rendering
   ===================================================================== */
function navItems(){
  if (!isStaff()) return [['today','My check-in'],['mine','My progress'],['photos','My photos']];
  const items = [['checkins','Check-ins'],['progress','Progress'],['members','Members Database']];
  if (isAdmin()) items.push(['team','Team Settings']);
  return items;
}
function render(){
  S.pending = false;
  const signedIn = !!S.me;
  $('#side').hidden = !signedIn;
  $('#app').classList.toggle('solo', !signedIn);
  if (!signedIn){ $('#main').innerHTML = vLogin(); return; }
  const overdue = isStaff() ? S.members.filter(c => checkStatus(c, todayStr()).key === 'overdue').length : 0;
  $('#nav').innerHTML = navItems().map(([k,l]) => '<button data-act="go" data-v="'+k+'" class="'+(S.view===k?'on':'')+'">'+l+
    (k==='checkins' && overdue ? '<span class="badge">'+overdue+'</span>' : '')+'</button>').join('');
  $('#who').innerHTML = '<div class="who"><b>'+esc(S.me.full_name || S.me.email)+'</b>'+esc({member:'Member',coach:'Coach',admin:'Admin'}[S.me.role])+
    '</div><p><button class="linkbtn" data-act="signout">Sign out</button></p>' + installHtml();
  const views = { today:vToday, mine:vMine, photos:vPhotos, checkins:vCheckins, progress:vProgress, members:vMembers, team:vTeam };
  const v = views[S.view] && navItems().some(i => i[0] === S.view) ? views[S.view] : views[navItems()[0][0]];
  $('#main').innerHTML = v() + lightboxHtml();
  hydratePhotos();
}
function renderMessage(msg, detail){
  $('#side').hidden = true; $('#app').classList.add('solo');
  $('#main').innerHTML = '<div class="login"><div class="card"><p>'+esc(msg)+'</p>'+(detail?'<p class="muted small">'+esc(detail)+'</p>':'')+
    '<button class="btn ghost" data-act="signout">Sign out</button></div></div>';
}

/* ---------- Sign in ---------- */
const LOGO_SVG = '<svg viewBox="0 0 260 72" aria-hidden="true"> <g style="fill:var(--brand)"> <circle cx="12" cy="52" r="10"/><path d="M6 45C6 33 18 33 18 45" fill="none" stroke-width="4" style="stroke:var(--brand)"/> <circle cx="50" cy="52" r="10"/><path d="M44 45C44 33 56 33 56 45" fill="none" stroke-width="4" style="stroke:var(--brand)"/> <circle cx="31" cy="46" r="15" stroke-width="2.5" style="stroke:var(--panel)"/><path d="M22 35C22 17 40 17 40 35" fill="none" stroke-width="5" style="stroke:var(--brand)"/> </g> <text x="70" y="34" font-size="26" textLength="182" lengthAdjust="spacingAndGlyphs" fill="none" stroke-width="1.3" style="font-family:var(--head);stroke:var(--text)">MOVEMENT</text> <text x="70" y="58" font-size="12" textLength="182" lengthAdjust="spacing" style="font-family:var(--body);fill:var(--text)">LIFESTYLE &amp; FITNESS</text> </svg>';
function vLogin(){
  const err = S.loginErr ? '<p class="err">'+esc(S.loginErr)+'</p>' : '';
  const body = S.verifying
    ? '<h2>Signing you in\u2026</h2><p class="muted">One moment.</p>'
    : S.pendingLink
    ? '<h2>'+(S.pendingLink.type === 'invite' ? 'Welcome!' : 'Almost there')+'</h2><p class="muted small">Tap the button to finish signing in.</p>' + err +
      '<button class="btn" data-act="finishLink">Finish signing in</button>'
    : S.loginSent
    ? (S.loginEmail ? '<h2>Check your email</h2><p class="muted small">We emailed a code to <b>'+esc(S.loginEmail)+'</b>'+(S.sentAt ? ' at <b>'+new Date(S.sentAt).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})+'</b>' : '')+'. Type the code from that email below. It can take a minute to arrive, so check your junk folder too. Nothing arrived? Tap <b>Send a new code</b>.</p>' : '<h2>Enter your code</h2><p class="muted small">Type your email and the code from your <b>most recent</b> sign-in email.</p>') +
      '<form id="codeForm" class="login-form"><label>Email<input type="email" name="email" autocomplete="email" value="'+esc(S.loginEmail)+'" required></label><label>Code from the email<input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" required></label>' + err +
      (isStandalone() ? '<p class="small" style="color:var(--brand2)">You\u2019re using the app, so type the code rather than tapping the email button. The button opens your browser instead.</p>' : '') +
      '<button class="btn" type="submit">Sign in with code</button></form><button class="btn ghost" data-act="resendCode">Send a new code</button><button class="linkbtn small" data-act="loginAgain">Use a different email</button>'
    : '<h2>Welcome back</h2><p class="muted small">Sign in to log your daily check-in and see your progress. Enter the email the gym has for you and we\u2019ll send a one-tap sign-in link. No password needed.</p>' +
      '<form id="loginForm" class="login-form"><label>Email<input type="email" name="email" autocomplete="email" placeholder="you@example.com" required></label>' +
      err + '<button class="btn" type="submit">Email me a sign-in link</button></form><button class="linkbtn small" data-act="haveCode">I already have a code</button>';
  return '<div class="landing"><div class="landing-in">' +
    '<div class="landing-logo" role="img" aria-label="Movement Lifestyle and Fitness">'+LOGO_SVG+'</div>' +
    '<p class="landing-tag">Member check-ins</p>' +
    '<div class="card landing-card">'+body+'</div>' +
    '<p class="landing-foot">Movement Lifestyle &amp; Fitness \u00B7 Small group personal training, Belfast</p>' +
    '</div></div>';
}

/* ---------- Member: today's check-in ---------- */
function ratingHtml(name, label, value, note, prompt){
  const low = value != null && value < 6;
  return '<fieldset class="rating"><legend>'+label+' <span class="muted">1 = awful, 10 = brilliant</span></legend><div class="scale">' +
    Array.from({length:10}, (_, i) => i + 1).map(v => '<label class="pip"><input type="radio" name="'+name+'" value="'+v+'"'+(value===v?' checked':'')+' required><span>'+v+'</span></label>').join('') +
    '</div><label class="lownote" id="'+name+'NoteWrap"'+(low?'':' hidden')+'>'+prompt+'<textarea name="'+name+'Note" rows="2"'+(low?' required':'')+'>'+esc(note||'')+'</textarea></label></fieldset>';
}
function vToday(){
  const T = todayStr(); const d = S.formDate || T;
  const e = logsOf(S.me.id).find(l => l.date === d) || {};
  const val = v => v == null ? '' : esc(v);
  const done = logsOf(S.me.id).some(l => l.date === T);
  return '<div class="top"><div><h1>Hi '+esc(first(S.me.full_name))+'</h1><p>'+(done ? 'Today\u2019s check-in is in. You can update it until midnight.' : 'Log today\u2019s numbers and your coach will see them straight away.')+'</p></div></div>' +
    '<div class="phone"><header><h2 style="color:var(--on-brand)">Daily check-in</h2><span style="color:var(--on-brand)" class="small">Your targets: '+S.me.kcal_target+' kcal, '+S.me.protein_target+'g protein</span></header>' +
    '<form id="logForm"><label>Date<input type="date" id="formDate" name="date" value="'+d+'" min="'+addDays(T,-7)+'" max="'+T+'" required></label>' +
    '<div class="two"><label>Calories tracked<input name="kcalIn" type="number" min="0" inputmode="numeric" value="'+val(e.kcalIn)+'" required></label><label>Calories burned<input name="kcalOut" type="number" min="0" inputmode="numeric" value="'+val(e.kcalOut)+'" required></label></div>' +
    '<div class="two"><label>Protein (g)<input name="protein" type="number" min="0" inputmode="numeric" value="'+val(e.protein)+'" required></label><label>Weight (kg)<input name="weight" type="number" step="0.1" min="1" inputmode="decimal" value="'+val(e.weight)+'" required></label></div>' +
    '<div class="two"><label>Steps<input name="steps" type="number" min="0" inputmode="numeric" value="'+val(e.steps)+'" required></label><label>Body fat % (optional)<input name="bf" type="number" step="0.1" min="0" max="70" inputmode="decimal" value="'+val(e.bf)+'"></label></div>' +
    ratingHtml('sleep', 'How well did you sleep?', e.sleep, e.sleepNote, 'What\u2019s been affecting your sleep?') +
    ratingHtml('mood', 'How\u2019s your mood today?', e.mood, e.moodNote, 'Want to tell your coach what\u2019s going on?') +
    '<label>Anything your coach should know?<textarea name="note" rows="3">'+esc(e.note||'')+'</textarea></label>' +
    '<button class="btn" type="submit">'+(e.date ? 'Update my check-in' : 'Send to my coach')+'</button></form></div>';
}

/* ---------- Member: my progress ---------- */
function vMine(){
  const c = toClient(S.me); const T = todayStr();
  const L = [...logsOf(c.id)].sort((a,b)=>a.date<b.date?-1:1);
  const { stats } = evaluate(c, L, T);
  return '<div class="top"><div><h1>My progress</h1><p>Goal: '+GOALNAME[c.goal].toLowerCase()+'. Targets: '+c.kcalT+' kcal and '+c.protT+'g protein a day.</p></div></div>' +
    metricsHtml(stats) + chartsHtml(L, c, T) + entriesTable(L);
}

function metricsHtml(stats){
  return '<div class="metrics">' +
    '<div class="metric"><b>'+(stats.weight!=null?fmt1(stats.weight)+' kg':'No data')+'</b><span>Latest weigh-in'+(stats.slope!=null?', trend '+(stats.slope>0?'+':'')+fmt1(stats.slope)+' kg/week':'')+'</span></div>' +
    '<div class="metric"><b>'+(stats.bf!=null?fmt1(stats.bf)+'%':'No data')+'</b><span>Latest body fat</span></div>' +
    '<div class="metric"><b>'+(stats.kcal!=null?Math.round(stats.kcal):'No data')+'</b><span>Avg calories in (7 days)</span></div>' +
    '<div class="metric"><b>'+(stats.burn!=null?Math.round(stats.burn):'No data')+'</b><span>Avg calories burned</span></div>' +
    '<div class="metric"><b>'+(stats.prot!=null?Math.round(stats.prot)+'g':'No data')+'</b><span>Avg protein</span></div>' +
    '<div class="metric"><b>'+(stats.sleep!=null?fmt1(stats.sleep)+'/10':'No data')+'</b><span>Avg sleep rating</span></div>' +
    '<div class="metric"><b>'+(stats.mood!=null?fmt1(stats.mood)+'/10':'No data')+'</b><span>Avg mood rating</span></div>' +
    '<div class="metric"><b>'+(stats.steps!=null?Math.round(stats.steps).toLocaleString('en-GB'):'No data')+'</b><span>Avg daily steps</span></div>' +
    '<div class="metric"><b>'+(stats.logged7||0)+' / 7</b><span>Days logged this week</span></div></div>';
}
function chartsHtml(L, c, T){
  const pts = k => L.filter(l => l[k] != null).map(l => [20 - daysBetween(l.date, T), l[k]]);
  return '<div class="charts">' +
    chart('Weight (kg)', [{name:'Weight',color:'var(--brand)',pts:pts('weight')}], {fmt:fmt1}) +
    chart('Body fat (%)', [{name:'Body fat',color:'var(--brand2)',pts:pts('bf')}], {fmt:fmt1}) +
    chart('Calories in and out', [{name:'In',color:'var(--green)',pts:pts('kcalIn')},{name:'Burned',color:'var(--amber)',pts:pts('kcalOut')}], {target:c.kcalT}) +
    chart('Protein (g)', [{name:'Protein',color:'var(--brand)',pts:pts('protein')}], {target:c.protT}) +
    chart('Sleep and mood (1 to 10)', [{name:'Sleep',color:'var(--brand2)',pts:pts('sleep')},{name:'Mood',color:'var(--amber)',pts:pts('mood')}], {target:6, targetLabel:'Dashed line: 6, below this is flagged'}) +
    chart('Steps', [{name:'Steps',color:'var(--green)',pts:pts('steps')}]) + '</div>';
}
function entriesTable(L){
  const rt = v => v == null ? '' : '<span class="'+(v < 6 ? 'bad' : '')+'">'+v+'/10</span>';
  const notes = l => [l.sleepNote && 'Sleep: ' + l.sleepNote, l.moodNote && 'Mood: ' + l.moodNote, l.note].filter(Boolean).map(esc).join('<br>');
  const rows = [...L].reverse().slice(0, 14).map(l => '<tr><td data-label="Date" class="who"><b>'+fmtDate(l.date)+'</b></td><td data-label="Calories in">'+(l.kcalIn??'')+'</td><td data-label="Burned">'+(l.kcalOut??'')+'</td><td data-label="Protein">'+(l.protein!=null?l.protein+'g':'')+'</td><td data-label="Weight">'+(l.weight!=null?l.weight+' kg':'')+'</td><td data-label="Body fat">'+(l.bf!=null?l.bf+'%':'')+'</td><td data-label="Steps">'+(l.steps!=null?l.steps.toLocaleString('en-GB'):'')+'</td><td data-label="Sleep">'+rt(l.sleep)+'</td><td data-label="Mood">'+rt(l.mood)+'</td><td data-label="Notes" class="muted small notes">'+notes(l)+'</td></tr>').join('');
  return '<details class="card mt" open><summary>Recent entries</summary><div class="wrap"><table class="entries resp"><thead><tr><th>Date</th><th>Calories in</th><th>Burned</th><th>Protein</th><th>Weight</th><th>Body fat</th><th>Steps</th><th>Sleep</th><th>Mood</th><th>Notes</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="10" class="empty">No entries yet.</td></tr>') + '</tbody></table></div></details>';
}

function chart(title, series, o = {}){
  const W = 320, H = 130, pl = 36, pr = 8, pt = 8, pb = 20, fmt = o.fmt || (v => Math.round(v));
  const cut = series.map(s => ({...s, pts: s.pts.filter(p => p[0] >= 0 && p[0] <= 20)}));
  const all = cut.flatMap(s => s.pts.map(p => p[1])); if (o.target != null) all.push(o.target);
  if (!cut.some(s => s.pts.length)) return '<div class="chart"><h4>'+title+'</h4><p class="muted small">No data yet</p></div>';
  let mn = Math.min(...all), mx = Math.max(...all); if (mn === mx){ mn -= 1; mx += 1; }
  const pad = (mx - mn) * .12; mn -= pad; mx += pad;
  const X = d => pl + (d/20) * (W-pl-pr), Y = v => pt + (1 - (v-mn)/(mx-mn)) * (H-pt-pb);
  let svg = '<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(title)+' over the last 21 days">';
  svg += '<line x1="'+pl+'" y1="'+(H-pb)+'" x2="'+(W-pr)+'" y2="'+(H-pb)+'" style="stroke:var(--line)"/>';
  svg += '<text x="2" y="'+(pt+8)+'" font-size="10" style="fill:var(--muted)">'+fmt(mx)+'</text><text x="2" y="'+(H-pb)+'" font-size="10" style="fill:var(--muted)">'+fmt(mn)+'</text>';
  svg += '<text x="'+pl+'" y="'+(H-5)+'" font-size="10" style="fill:var(--muted)">21 days ago</text><text x="'+(W-pr)+'" y="'+(H-5)+'" font-size="10" text-anchor="end" style="fill:var(--muted)">today</text>';
  if (o.target != null) svg += '<line x1="'+pl+'" y1="'+Y(o.target)+'" x2="'+(W-pr)+'" y2="'+Y(o.target)+'" stroke-dasharray="4 4" style="stroke:var(--muted)"/>';
  cut.forEach(s => { if (!s.pts.length) return;
    svg += '<polyline fill="none" stroke-width="2" stroke-linejoin="round" points="'+s.pts.map(p=>X(p[0]).toFixed(1)+','+Y(p[1]).toFixed(1)).join(' ')+'" style="stroke:'+s.color+'"/>';
    const lp = s.pts[s.pts.length-1]; svg += '<circle cx="'+X(lp[0]).toFixed(1)+'" cy="'+Y(lp[1]).toFixed(1)+'" r="3.5" style="fill:'+s.color+'"/>'; });
  svg += '</svg>';
  const lg = '<div class="legend">'+cut.map(s=>'<span><i style="background:'+s.color+'"></i>'+s.name+'</span>').join('')+(o.target!=null?'<span>'+(o.targetLabel||'Dashed line: target')+'</span>':'')+'</div>';
  return '<div class="chart"><h4>'+title+'</h4>'+lg+svg+'</div>';
}

/* ---------- Progress photos ---------- */
// Photos are stored privately in Supabase Storage under <client id>/..., so only that client and the coach can see them.
const photosOf = id => S.photos[id] || [];
function nearestWeight(id, date){
  let best = null;
  logsOf(id).forEach(l => { if (l.weight == null) return; const d = Math.abs(daysBetween(l.date, date)); if (d <= 3 && (!best || d < best.d)) best = { d, w:l.weight }; });
  return best ? best.w : null;
}
function photosHtml(id, isMe){
  const all = photosOf(id), T = todayStr();
  const byDate = {}; all.forEach(p => (byDate[p.taken_on] ||= []).push(p));
  const dates = Object.keys(byDate).sort().reverse();
  const cmp = S.cmp[id] ||= {};
  const pose = cmp.pose || 'front';
  const poseDates = [...new Set(all.filter(p => p.pose === pose).map(p => p.taken_on))].sort();
  const before = poseDates.includes(cmp.before) ? cmp.before : poseDates[0];
  const after = poseDates.includes(cmp.after) ? cmp.after : poseDates[poseDates.length - 1];
  const pick = (date) => all.find(p => p.taken_on === date && p.pose === pose);
  const side = (label, date) => { const ph = pick(date), w = date ? nearestWeight(id, date) : null;
    return '<figure class="cmpfig"><div class="ph">'+(ph ? '<img data-path="'+esc(ph.path)+'" alt="'+label+' photo, '+esc(fmtDate(date))+'" data-act="zoom" data-v="'+esc(ph.path)+'">' : '<span class="muted small">No photo</span>')+'</div>' +
      '<figcaption><b>'+label+'</b> '+esc(fmtDate(date))+(w != null ? ' \u00B7 '+fmt1(w)+' kg' : '')+'</figcaption></figure>'; };
  const dateSel = (which, val) => '<select data-cmp="'+which+'" data-id="'+id+'" aria-label="'+which+' date">'+poseDates.map(d => '<option value="'+d+'"'+(d===val?' selected':'')+'>'+esc(fmtDate(d))+'</option>').join('')+'</select>';
  let diff = '';
  if (before && after && before !== after){
    const w1 = nearestWeight(id, before), w2 = nearestWeight(id, after), wk = Math.round(daysBetween(before, after) / 7);
    diff = '<p class="small muted">'+wk+(wk===1?' week':' weeks')+' apart'+(w1 != null && w2 != null ? ' \u00B7 '+(w2-w1>0?'+':'')+fmt1(w2-w1)+' kg' : '')+'</p>';
  }
  const upload = '<details class="card photoup"'+(all.length ? '' : ' open')+'><summary><b>Add progress photos</b></summary>' +
    '<form id="photoForm" data-id="'+id+'" class="mt"><p class="muted small">Same spot, same lighting and similar clothes each time makes the comparison much clearer. Photos are private: only you and '+'your coach'+' can see them.</p>' +
    '<label class="small muted">Date taken<input type="date" name="taken_on" value="'+T+'" max="'+T+'" required></label>' +
    '<div class="upgrid">'+POSES.map(([k,l]) => '<label class="upslot"><span>'+l+'</span><input type="file" name="'+k+'" accept="image/*"><em class="muted small" data-fname="'+k+'">Tap to choose</em></label>').join('')+'</div>' +
    '<button class="btn mt" type="submit"'+(S.photoBusy?' disabled':'')+'>'+(S.photoBusy?'Uploading\u2026':'Upload photos')+'</button></form></details>';
  const compare = poseDates.length ? '<div class="card mt"><div class="bar"><h3 class="grow">Before and after</h3><div class="chips">' +
      POSES.map(([k,l]) => '<button class="chip'+(k===pose?' on':'')+'" data-act="cmpPose" data-id="'+id+'" data-v="'+k+'">'+l+'</button>').join('') + '</div></div>' +
      '<div class="cmpsel"><label class="small muted">Before '+dateSel('before', before)+'</label><label class="small muted">After '+dateSel('after', after)+'</label></div>' +
      '<div class="cmpgrid">'+side('Before', before)+side('After', after)+'</div>'+diff+'</div>'
    : (all.length ? '<div class="card mt"><p class="muted small">No '+pose+' photos yet.</p></div>' : '');
  const gallery = dates.length ? '<div class="card mt"><h3>All photos</h3>' + dates.map(d => '<div class="pday"><div class="small"><b>'+esc(fmtDate(d))+'</b>'+(nearestWeight(id, d) != null ? ' <span class="muted">\u00B7 '+fmt1(nearestWeight(id, d))+' kg</span>' : '')+'</div><div class="thumbs">' +
      byDate[d].sort((a,b) => POSES.findIndex(x=>x[0]===a.pose) - POSES.findIndex(x=>x[0]===b.pose)).map(p => '<div class="thumb"><img data-path="'+esc(p.path)+'" alt="'+esc(p.pose)+' photo" data-act="zoom" data-v="'+esc(p.path)+'"><span>'+esc((POSES.find(x=>x[0]===p.pose)||['',p.pose])[1])+'</span>' +
        '<button class="del" data-act="delPhoto" data-id="'+p.id+'" title="Delete photo" aria-label="Delete photo">\u00D7</button></div>').join('') + '</div></div>').join('') + '</div>'
    : '<p class="empty">No photos yet'+(isMe ? '. Add your first set above. It\u2019s the best way to see progress the scales miss.' : '.')+'</p>';
  return upload + compare + gallery;
}
function vPhotos(){
  return '<div class="top"><div><h1>My photos</h1><p>Take front, side and back photos every few weeks to compare your progress.</p></div></div>' + photosHtml(S.me.id, true);
}
function lightboxHtml(){
  return S.lightbox ? '<div class="lightbox" data-act="unzoom"><img data-path="'+esc(S.lightbox)+'" alt="Progress photo, full size"><button class="btn ghost sm" data-act="unzoom">Close</button></div>' : '';
}
// Private photos need short-lived links; fetch any we don't have yet, then show them.
async function hydratePhotos(){
  const imgs = [...document.querySelectorAll('img[data-path]')];
  const need = [...new Set(imgs.map(i => i.dataset.path).filter(p => !S.photoUrls[p]))];
  if (need.length){
    const { data } = await sb.storage.from(PHOTO_BUCKET).createSignedUrls(need, 3600);
    (data || []).forEach(r => { if (r.signedUrl) S.photoUrls[r.path] = r.signedUrl; });
  }
  imgs.forEach(i => { const u = S.photoUrls[i.dataset.path]; if (u && i.src !== u) i.src = u; });
}
// Shrink photos on the phone before uploading: faster on mobile data and keeps storage small.
async function shrink(file){
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation:'from-image' }); }
  catch { throw new Error('That photo format isn\u2019t supported. Please choose a JPG or PNG photo.'); }
  const max = 1600, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  return await new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('Could not process that photo.')), 'image/jpeg', 0.82));
}
async function uploadPhotos(form){
  const id = form.dataset.id, f = new FormData(form), date = f.get('taken_on');
  const files = POSES.map(([k]) => [k, f.get(k)]).filter(([, file]) => file && file.size);
  if (!files.length){ toast('Choose at least one photo'); return; }
  S.photoBusy = true; render();
  let done = 0;
  try {
    for (const [pose, file] of files){
      const blob = await shrink(file);
      const path = id + '/' + date + '-' + pose + '-' + Math.random().toString(36).slice(2, 8) + '.jpg';
      const up = await sb.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType:'image/jpeg' });
      if (up.error) throw new Error(up.error.message);
      const ins = await sb.from('progress_photos').insert({ member_id:id, taken_on:date, pose, path }).select().single();
      if (ins.error){ await sb.storage.from(PHOTO_BUCKET).remove([path]); throw new Error(ins.error.message); }
      (S.photos[id] ||= []).push(ins.data); done++;
    }
    toast(done + (done === 1 ? ' photo' : ' photos') + ' uploaded');
    S.cmp[id] = { pose: files[0][0] };
  } catch (e) { toast((done ? done + ' uploaded, then: ' : 'Not uploaded: ') + e.message); }
  S.photoBusy = false; render();
}
async function deletePhoto(rowId){
  const all = Object.values(S.photos).flat(), p = all.find(x => String(x.id) === String(rowId));
  if (!p || !confirm('Delete this photo? This can\u2019t be undone.')) return;
  const d = await sb.from('progress_photos').delete().eq('id', p.id);
  if (d.error){ toast('Not deleted: ' + d.error.message); return; }
  await sb.storage.from(PHOTO_BUCKET).remove([p.path]);
  S.photos[p.member_id] = photosOf(p.member_id).filter(x => x.id !== p.id);
  render(); toast('Photo deleted');
}

/* ---------- Staff: check-in tracker ---------- */
function vCheckins(){
  const T = todayStr();
  const all = S.members.map(c => ({ c, st:checkStatus(c, T), ev:evalFor(c) }));
  const cnt = k => all.filter(x => x.st.key === k).length;
  const highs = all.filter(x => x.ev.flags.some(f => f.sev === 'high')).length;
  const filters = [['all','Everyone'],['mine','My members']].concat(S.staff.map(s => [s.id, coachLabel(s.name)]));
  const list = all.filter(({c}) => S.coachFilter === 'all' || (S.coachFilter === 'mine' ? c.coachId === S.me.id : c.coachId === S.coachFilter))
    .sort((a,b) => a.st.rank - b.st.rank || b.st.diff - a.st.diff);
  const paused = cnt('paused');
  return '<div class="top"><div><h1>Check-in tracker</h1><p>Red members need a check-in every day, Amber every week, Green every two weeks.</p></div></div>' +
    '<div class="tiles"><div class="tile red"><b>'+cnt('overdue')+'</b><span>Overdue</span></div><div class="tile amber"><b>'+cnt('due')+'</b><span>Due today</span></div><div class="tile green"><b>'+cnt('ok')+'</b><span>On track</span></div><div class="tile red"><b>'+highs+'</b><span>High priority flag</span></div>'+(paused?'<div class="tile"><b>'+paused+'</b><span>On a break</span></div>':'')+'</div>' +
    '<div class="card"><div class="bar"><div class="chips">'+filters.map(([k,l]) => '<button class="chip '+(S.coachFilter===k?'on':'')+'" data-act="coachf" data-v="'+esc(k)+'">'+esc(l)+'</button>').join('')+'</div></div>' +
    '<table class="resp tracker"><thead><tr><th>Status</th><th>Member</th><th>Level</th><th>Coach</th><th>Last check-in</th><th>Latest data</th><th></th></tr></thead><tbody>' +
    (list.map(({c,st,ev}) => {
      const h = ev.flags.filter(f=>f.sev==='high').length, m = ev.flags.filter(f=>f.sev==='med').length;
      return '<tr><td data-label="Status">'+statusChip(st)+'</td><td data-label="Member" class="who"><b>'+esc(c.name)+'</b></td><td data-label="Level">'+ragChip(c.rag)+'</td><td data-label="Coach">'+esc(c.coachId ? coachLabel(c.coach) : 'Unassigned')+'</td><td data-label="Last check-in" class="muted">'+fmtDate(c.lastCheckIn)+'</td>' +
        '<td data-label="Latest data"><span class="flagct">'+(h?'<span class="dot h">'+h+' high</span>':'')+(m?'<span class="dot m">'+m+' to review</span>':'')+(!h&&!m?'<span class="muted small">No concerns</span>':'')+'</span></td>' +
        '<td class="acts"><button class="btn ghost sm" data-act="open" data-id="'+c.id+'">View</button> '+(st.key==='paused'?'':'<button class="btn sm" data-act="done" data-id="'+c.id+'">Mark done</button>')+'</td></tr>';
    }).join('') || '<tr><td colspan="7" class="empty">'+(S.members.length ? 'No members for this coach.' : 'No members yet. Use Onboard new member in the Members Database.')+'</td></tr>') +
    '</tbody></table></div>';
}

/* ---------- Staff: progress, notes and messages for one member ---------- */
function defaultIntent(c){ const f = evalFor(c).flags, st = checkStatus(c, todayStr());
  if (f.some(x => x.sev==='high' || x.sev==='med')) return 'concern'; if (st.key !== 'ok') return 'checkin'; return 'praise'; }
function templateDraft(c, intent){
  const { flags } = evalFor(c); const top = flags.find(f => f.sev==='high') || flags.find(f => f.sev==='med'); const good = flags.find(f => f.sev==='good');
  const hi = 'Hi ' + first(c.name) + ', it\u2019s ' + first(S.me.full_name || 'your coach') + ' from ' + GYM_SHORT_NAME + '. ';
  if (intent==='praise') return hi + 'I\u2019ve been looking at your numbers and I\u2019m really pleased with how consistent you\u2019ve been' + (good ? ' (' + good.title.toLowerCase() + ')' : '') + '. Keep it going, you should be proud of that.';
  if (intent==='concern') return hi + 'I was looking over your numbers and wanted to chat about ' + (top ? top.title.toLowerCase() : 'how the week has gone') + '. Nothing to worry about, I just want to make sure we\u2019re setting you up properly. Have you got five minutes for a quick call or message this week?';
  return hi + 'Just checking in. How has the week been going with food and training? Send me a quick update when you get a minute and we\u2019ll make sure you\u2019re on track.';
}

function pauseHtml(c, T){
  if (c.pausedUntil && c.pausedUntil >= T)
    return '<div class="pausebar on"><span>\u23F8 Check-ins paused until <b>'+fmtDate(c.pausedUntil)+'</b>. Reminders and missing-data flags are off until then.</span><button class="btn ghost sm" data-act="resume" data-id="'+c.id+'">Resume now</button></div>';
  return '<details class="pausebar"><summary>Away or on holiday? Pause check-ins</summary><div class="bar mt"><label class="small muted">Back on<input type="date" id="pauseDate" min="'+addDays(T,1)+'" value="'+addDays(T,7)+'"></label><button class="btn sm" data-act="pause" data-id="'+c.id+'">Pause until then</button></div></details>';
}

function vProgress(){
  const c = S.members.find(m => m.id === S.sel);
  if (!c) return '<div class="top"><div><h1>Progress</h1><p>No members yet.</p></div></div>';
  const T = todayStr();
  const { flags, stats } = evalFor(c);
  const L = [...logsOf(c.id)].sort((a,b)=>a.date<b.date?-1:1);
  const st = checkStatus(c, T), wa = normalisePhone(c.phone);
  if (!S.intent){ S.intent = defaultIntent(c); S.draft = templateDraft(c, S.intent); }
  const list = S.members.map(x => { const f = evalFor(x).flags, h = f.filter(a=>a.sev==='high').length, m = f.filter(a=>a.sev==='med').length;
    return '<button class="li '+(x.id===c.id?'on':'')+'" data-act="sel" data-id="'+x.id+'"><span><b>'+esc(x.name)+'</b><br><span class="muted small">'+(x.coachId ? esc(coachLabel(x.coach)) : 'No coach')+(checkStatus(x, T).key==='paused' ? ' \u00B7 on a break' : '')+'</span></span><span class="flagct">'+(h?'<span class="dot h">'+h+'</span>':'')+(m?'<span class="dot m">'+m+'</span>':'')+'</span></button>'; }).join('');
  const intents = [['checkin','Check-in nudge'],['praise','Well done'],['concern','Concern follow-up']];
  return '<div class="top"><div><h1>Member progress</h1><p>What members submit lands here as soon as they press send. Flags update automatically.</p></div></div>' +
  '<div class="split"><div class="list" aria-label="Members">'+list+'</div><div class="card">' +
  '<label class="picker">Member<select id="memberPick">'+S.members.map(x => '<option value="'+x.id+'"'+(x.id===c.id?' selected':'')+'>'+esc(x.name)+'</option>').join('')+'</select></label>' +
  '<div class="bar"><div class="grow"><h2>'+esc(c.name)+'</h2><span class="muted small">Goal: '+GOALNAME[c.goal].toLowerCase()+', '+(c.coachId ? esc(coachLabel(c.coach)) : 'no coach yet')+'</span></div>'+ragChip(c.rag)+statusChip(st)+'</div>' +
  '<div class="tabs">'+[['overview','Overview'],['photos','Photos ('+photosOf(c.id).length+')']].map(([k,l]) => '<button class="tab'+(S.clientTab===k?' on':'')+'" data-act="ctab" data-v="'+k+'">'+l+'</button>').join('')+'</div>' +
  (S.clientTab === 'photos' ? photosHtml(c.id, false) + '</div></div>' : pauseHtml(c, T) +
  '<div class="targets"><label>Calorie target<input type="number" min="1" data-field="kcal_target" data-id="'+c.id+'" value="'+c.kcalT+'"></label><label>Protein target (g)<input type="number" min="1" data-field="protein_target" data-id="'+c.id+'" value="'+c.protT+'"></label>' +
  '<label>Goal<select data-field="goal" data-id="'+c.id+'">'+Object.entries(GOALNAME).map(([k,l])=>'<option value="'+k+'"'+(c.goal===k?' selected':'')+'>'+l+'</option>').join('')+'</select></label></div>' +
  metricsHtml(stats) + chartsHtml(L, c, T) +
  '<h3>Flags and feedback</h3><div style="margin-top:8px">' +
  flags.map(f => '<div class="flag '+f.sev+'"><span class="tag">'+sevTag[f.sev]+'</span><div><b>'+esc(f.title)+'</b><div class="muted small">'+esc(f.detail)+'</div></div></div>').join('') + '</div>' +
  '<div class="mt"><h4>Coach notes <span class="muted small">(only coaches and admins can see these)</span></h4><textarea rows="3" id="notes" data-id="'+c.id+'" placeholder="Injuries, context, what you agreed with the member...">'+esc(S.notes[c.id]||'')+'</textarea></div>' +
  '<div class="mt"><h4>Message '+esc(first(c.name))+'</h4><div class="chips" style="margin:6px 0 8px">'+intents.map(([k,l])=>'<button class="chip '+(S.intent===k?'on':'')+'" data-act="intent" data-v="'+k+'">'+l+'</button>').join('')+'</div>' +
  '<textarea id="draft" rows="5">'+esc(S.draft)+'</textarea>' +
  '<div class="bar" style="margin-top:10px"><button class="btn wa" data-act="wa" '+(wa?'':'disabled')+'>Open in WhatsApp</button><button class="btn ghost" data-act="copy">Copy</button>' +
  '<label class="small muted"><input type="checkbox" id="markDone" '+(S.markDone?'checked':'')+'> Mark check-in done when I open WhatsApp</label></div>' +
  '<p class="muted small">'+(wa ? 'Opens WhatsApp with the message filled in for +'+esc(wa)+'. You press send.' : 'Add a phone number for this member in the Members Database first.')+'</p></div>' +
  entriesTable(L) + '</div></div>');
}

/* ---------- Staff: member details ---------- */
function vMembers(){
  const q = S.search.toLowerCase();
  const rows = S.people.filter(p => p.role === 'member' && (S.showArchived || p.active))
    .map(toClient).filter(c => !q || (c.name+' '+c.email+' '+c.phone+' '+c.coach).toLowerCase().includes(q));
  const coachOpts = sel => '<option value="">Unassigned</option>' + S.staff.map(s => '<option value="'+s.id+'"'+(s.id===sel?' selected':'')+'>'+esc(coachLabel(s.name))+'</option>').join('');
  const ragOpts = sel => ['R','A','G'].map(r => '<option value="'+r+'"'+(r===sel?' selected':'')+'>'+RAGNAME[r]+'</option>').join('');
  const f = (c, field, label, type, val, extra) => '<label>'+label+'<input type="'+type+'" data-field="'+field+'" data-id="'+c.id+'" value="'+esc(val)+'"'+(extra||'')+'></label>';
  const T = todayStr();
  const body = c => '<div class="mbody fields2">' +
      f(c,'full_name','Full name','text',(c.name===c.email||c.name==='New member')?'':c.name,' placeholder="Add name"') +
      f(c,'phone','Phone (for WhatsApp)','tel',c.phone) +
      '<label>Accountability<select data-field="rag" data-id="'+c.id+'">'+ragOpts(c.rag)+'</select></label>' +
      '<label>Coach<select data-field="coach_id" data-id="'+c.id+'">'+coachOpts(c.coachId)+'</select></label>' +
      '<label>Goal<select data-field="goal" data-id="'+c.id+'">'+Object.entries(GOALNAME).map(([k,l])=>'<option value="'+k+'"'+(c.goal===k?' selected':'')+'>'+l+'</option>').join('')+'</select></label>' +
      f(c,'kcal_target','Calorie target','number',c.kcalT,' min="1"') + f(c,'protein_target','Protein target (g)','number',c.protT,' min="1"') +
      f(c,'start_date','Start date','date',c.start) +
      '<label class="check"><input type="checkbox" data-field="active" data-id="'+c.id+'" '+(c.active?'checked':'')+'> Active member (untick to archive)</label>' +
    '</div>';
  return '<div class="top"><div><h1>Members Database</h1><p>Tap a member to see and edit their details. Changes save as soon as you leave a box.</p></div>' +
    (S.onboard ? '' : '<button class="btn" data-act="onboardOpen">Onboard new member</button>') + '</div>' +
    (S.onboard ? onboardHtml(coachOpts, ragOpts) : '') +
    '<div class="card"><div class="bar"><input type="search" id="search" class="grow" placeholder="Search name, email, phone or coach" value="'+esc(S.search)+'" aria-label="Search members">' +
    '<label class="small muted"><input type="checkbox" id="showArchived" '+(S.showArchived?'checked':'')+'> Show archived</label></div>' +
    '<div class="mlist">' + (rows.map(c => { const open = S.openMember === c.id, st = checkStatus(c, T);
      return '<div class="mrow'+(open?' open':'')+(c.active?'':' archived')+'"><button class="mhead" data-act="mtoggle" data-id="'+c.id+'" aria-expanded="'+open+'">' +
        '<span class="mname"><b>'+esc(c.name===c.email?'(no name yet)':c.name)+'</b><span class="muted small">'+esc(c.email)+(c.phone?' \u00B7 '+esc(c.phone):'')+'</span></span>' +
        '<span class="mmeta">'+ragChip(c.rag)+'<span class="small muted">'+(c.coachId?esc(coachLabel(c.coach)):'No coach')+'</span>'+(st.key==='paused'?'<span class="st paused">On a break</span>':'')+(c.active?'':'<span class="st overdue">Archived</span>')+'</span>' +
        '<span class="chev">'+(open?'Close':'Edit')+'</span></button>' + (open ? body(c) : '') + '</div>'; }).join('')
     || '<p class="empty">No members match.</p>') + '</div></div>';
}

function onboardHtml(coachOpts, ragOpts){
  const myDefault = S.me.role === 'coach' ? S.me.id : '';
  return '<form id="onboardForm" class="card onboard"><div class="bar"><div class="grow"><h2>Onboard a new member</h2><p class="muted small">They\u2019ll get an email invite to sign in. Their details are saved straight away.</p></div></div>' +
    '<div class="fields2">' +
      '<label>Full name<input name="full_name" required autocomplete="off"></label>' +
      '<label>Email<input name="email" type="email" required autocomplete="off"></label>' +
      '<label>Phone (for WhatsApp)<input name="phone" type="tel" autocomplete="off"></label>' +
      '<label>Accountability<select name="rag">'+ragOpts('G')+'</select></label>' +
      '<label>Coach<select name="coach_id">'+coachOpts(myDefault)+'</select></label>' +
      '<label>Goal<select name="goal">'+Object.entries(GOALNAME).map(([k,l])=>'<option value="'+k+'">'+l+'</option>').join('')+'</select></label>' +
      '<label>Calorie target<input name="kcal_target" type="number" min="1" value="2000" required></label>' +
      '<label>Protein target (g)<input name="protein_target" type="number" min="1" value="120" required></label>' +
      '<label>Start date<input name="start_date" type="date" value="'+todayStr()+'" required></label>' +
    '</div>' + (S.onboardErr ? '<p class="err mt">'+esc(S.onboardErr)+'</p>' : '') +
    '<div class="bar mt"><button class="btn" type="submit"'+(S.onboardBusy?' disabled':'')+'>'+(S.onboardBusy?'Sending invite\u2026':'Send invite')+'</button><button class="btn ghost" type="button" data-act="onboardClose">Cancel</button></div></form>';
}

async function onboardSubmit(form){
  const f = Object.fromEntries(new FormData(form).entries());
  f.redirect_to = location.origin + location.pathname;
  S.onboardBusy = true; S.onboardErr = ''; render();
  const { data, error } = await sb.functions.invoke('invite-member', { body: f });
  S.onboardBusy = false;
  let msg = data?.error;
  if (error){
    try { msg = (await error.context.json()).error; } catch { msg = null; }
    if (!msg) msg = /fetch|not found|404/i.test(String(error.message)) || error.name === 'FunctionsFetchError'
      ? 'The invite feature isn\u2019t switched on yet. Deploy the invite-member function in Supabase (see the setup guide).'
      : error.message;
  }
  if (msg){ S.onboardErr = msg; render(); return; }
  S.onboard = false; await loadStaffData(); render();
  toast(data?.warning || ('Invite sent to ' + f.email));
}

/* ---------- Admin: team and roles ---------- */
function vTeam(){
  const roleOpts = sel => ['member','coach','admin'].map(r => '<option value="'+r+'"'+(r===sel?' selected':'')+'>'+r[0].toUpperCase()+r.slice(1)+'</option>').join('');
  const staffFirst = [...S.people].sort((a,b) => (a.role==='member') - (b.role==='member') || (a.full_name||a.email).localeCompare(b.full_name||b.email));
  return '<div class="top"><div><h1>Team Settings</h1><p>Members see only their own data. Coaches see every member. Admins can also change names and roles here.</p></div></div>' +
    '<div class="card"><h3>Adding someone</h3><p class="small muted">Use <b>Onboard new member</b> in the Members Database. To add a coach, onboard them the same way, then change their role to Coach here.</p></div>' +
    '<div class="card mt"><table class="resp team"><thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead><tbody>' +
    staffFirst.map(p => '<tr><td data-label="Name"><input type="text" data-field="full_name" data-id="'+p.id+'" value="'+esc(p.full_name||'')+'" placeholder="Add name" aria-label="Name for '+esc(p.email)+'"></td><td data-label="Email" class="muted small">'+esc(p.email)+'</td><td data-label="Role">'+
      (p.id === S.me.id ? '<span class="muted small">Admin (you)</span>' : '<select data-field="role" data-id="'+p.id+'">'+roleOpts(p.role)+'</select>')+'</td></tr>').join('') +
    '</tbody></table></div>';
}

/* =====================================================================
   Saving
   ===================================================================== */
async function saveProfile(id, field, value){
  const { error } = await sb.from('profiles').update({ [field]: value }).eq('id', id);
  if (error){ toast('Not saved: ' + error.message); await loadStaffData(); render(); return false; }
  const p = S.people.find(x => x.id === id); if (p) p[field] = value;
  if (id === S.me.id) S.me[field] = value;
  await loadStaffData(); render(); toast('Saved');
  return true;
}

async function markDone(id, message){
  const T = todayStr();
  const r1 = await sb.from('profiles').update({ last_coach_contact:T }).eq('id', id);
  if (r1.error){ toast('Not saved: ' + r1.error.message); return; }
  await sb.from('contact_log').insert({ member_id:id, coach_id:S.me.id, contacted_on:T, message: message || '' });
  const p = S.people.find(x => x.id === id); if (p) p.last_coach_contact = T;
  S.members = S.people.filter(x => x.role === 'member' && x.active).map(toClient);
  render(); toast('Check-in recorded for ' + first(byId(id)?.name));
}

/* =====================================================================
   Events
   ===================================================================== */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const a = el.dataset.act, id = el.dataset.id, v = el.dataset.v;
  if (a === 'go'){ S.view = v; S.onboard = false; S.onboardErr = ''; render(); }
  else if (a === 'signout'){ await sb.auth.signOut(); S.session = null; S.me = null; S.view = null; stopLive(); render(); }
  else if (a === 'install'){ S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; render(); }
  else if (a === 'hideInstall'){ try { localStorage.setItem('hideInstall', '1'); } catch {} render(); }
  else if (a === 'loginAgain'){ S.loginSent = false; S.loginErr = ''; clearPending(); render(); }
  else if (a === 'finishLink'){
    const pl = S.pendingLink; S.verifying = true; S.loginErr = ''; render();
    const { error } = await sb.auth.verifyOtp({ token_hash: pl.tokenHash, type: pl.type });
    S.verifying = false; S.pendingLink = null;
    if (error){ S.loginErr = 'That sign-in link has expired or was already used. Enter your email to get a new code.'; render(); }
    else clearPending();
  }
  else if (a === 'resendCode'){
    const em = ($('#codeForm input[name=email]')?.value || S.loginEmail || '').trim();
    if (!em){ S.loginSent = false; render(); return; }
    el.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email:em, options:{ shouldCreateUser:false, emailRedirectTo: location.origin + location.pathname } });
    if (error){
      S.loginErr = /security purposes|rate limit|after \d+ seconds/i.test(error.message) ? 'Please wait a minute before asking for another code. Use the code from your last email if it has arrived.' : 'Could not send a new code: ' + error.message;
    } else { S.loginErr = ''; S.loginEmail = em; S.sentAt = Date.now(); store.set('pendingEmail', em); store.set('pendingAt', String(S.sentAt)); toast('New code sent to ' + em); }
    render();
  }
  else if (a === 'haveCode'){ S.loginSent = true; S.loginErr = ''; render(); }
  else if (a === 'coachf'){ S.coachFilter = v; render(); }
  else if (a === 'ctab'){ S.clientTab = v; render(); }
  else if (a === 'cmpPose'){ S.cmp[id] = { pose:v }; render(); }
  else if (a === 'zoom'){ S.lightbox = v; render(); }
  else if (a === 'unzoom'){ S.lightbox = null; render(); }
  else if (a === 'delPhoto'){ e.stopPropagation(); await deletePhoto(id); }
  else if (a === 'mtoggle'){ S.openMember = S.openMember === id ? null : id; render(); }
  else if (a === 'pause'){ const d = $('#pauseDate').value; if (!d || d <= todayStr()){ toast('Pick a date after today'); return; } await saveProfile(id, 'paused_until', d); }
  else if (a === 'resume'){ await saveProfile(id, 'paused_until', null); }
  else if (a === 'onboardOpen'){ S.onboard = true; S.onboardErr = ''; render(); document.querySelector('#onboardForm input')?.focus(); }
  else if (a === 'onboardClose'){ S.onboard = false; S.onboardErr = ''; render(); }
  else if (a === 'open' || a === 'sel'){ S.sel = id; S.intent = null; S.clientTab = 'overview'; S.view = 'progress'; render(); if (a === 'open') window.scrollTo(0, 0); }
  else if (a === 'done'){ el.disabled = true; await markDone(id); }
  else if (a === 'intent'){ S.intent = v; S.draft = templateDraft(byId(S.sel), v); render(); }
  else if (a === 'wa'){
    const c = byId(S.sel), text = $('#draft').value.trim();
    if (!text){ toast('Write a message first'); return; }
    window.open('https://wa.me/' + normalisePhone(c.phone) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
    if ($('#markDone').checked) await markDone(c.id, text); else toast('WhatsApp opened with your message');
  }
  else if (a === 'copy'){ const t = $('#draft').value; try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { $('#draft').select(); toast('Press Ctrl+C to copy'); } }
});

document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'loginForm'){
    const email = new FormData(e.target).get('email').trim();
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email, options:{ shouldCreateUser:false, emailRedirectTo: location.origin + location.pathname } });
    if (error){
      S.loginErr = /security purposes|rate limit|after \d+ seconds/i.test(error.message)
        ? 'A code was sent less than a minute ago. Use the code from that email: tap \u201CI already have a code\u201D below.'
        : /signups not allowed|not found|otp_disabled/i.test(error.message)
        ? 'We couldn\u2019t send a link to that email. If you\u2019ve just been invited, open the invite email from Movement and tap the button in it first. Otherwise, check the spelling or ask your coach to check the email they have for you.' : 'Could not send the link: ' + error.message;
    } else { S.loginErr = ''; S.loginSent = true; S.loginEmail = email; S.sentAt = Date.now(); store.set('pendingEmail', email); store.set('pendingAt', String(S.sentAt)); }
    render();
  }
  else if (e.target.id === 'codeForm'){
    const fd = new FormData(e.target), token = String(fd.get('code') || '').replace(/\D/g, ''), email = String(fd.get('email') || '').trim().toLowerCase();
    S.loginEmail = email;
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    let { error } = await sb.auth.verifyOtp({ email, token, type:'email' });
    if (error && !/expired|invalid/i.test(error.message || '')) ({ error } = await sb.auth.verifyOtp({ email, token, type:'signup' }));
    if (error && /expired|invalid/i.test(error.message || '')){
      const r2 = await sb.auth.verifyOtp({ email, token, type:'signup' }); if (!r2.error) error = null;
    }
    if (error){
      const m = error.message || '';
      S.loginErr = /expired|invalid/i.test(m)
        ? 'That code has expired or isn\u2019t the latest one. Each new email cancels the codes before it, so use the code from your newest email. Codes last an hour.'
        : 'That code didn\u2019t work: ' + m;
      render();
    }
    else { S.loginErr = ''; S.loginSent = false; clearPending(); }
  }
  else if (e.target.id === 'onboardForm'){ await onboardSubmit(e.target); }
  else if (e.target.id === 'photoForm'){ await uploadPhotos(e.target); }
  else if (e.target.id === 'logForm'){
    const f = new FormData(e.target), num = k => f.get(k) === '' ? null : Number(f.get(k));
    const row = { member_id:S.me.id, entry_date:f.get('date'), kcal_in:num('kcalIn'), kcal_out:num('kcalOut'), protein:num('protein'),
      weight:num('weight'), body_fat:num('bf'), note:String(f.get('note') || '').trim(),
      steps:num('steps'), sleep_rating:num('sleep'), mood_rating:num('mood'),
      sleep_note: num('sleep') < 6 ? String(f.get('sleepNote') || '').trim() : '',
      mood_note: num('mood') < 6 ? String(f.get('moodNote') || '').trim() : '' };
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    const { error } = await sb.from('check_ins').upsert(row, { onConflict:'member_id,entry_date' });
    if (error){ btn.disabled = false; toast('Not sent: ' + error.message); return; }
    await loadMemberData(); render(); toast('Sent. Your coach can see it now.');
  }
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'search'){ S.search = t.value; const pos = t.selectionStart; render(); const s = $('#search'); s.focus(); s.setSelectionRange(pos, pos); }
  else if (t.id === 'draft'){ S.draft = t.value; }
});

document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'formDate'){ S.formDate = t.value; render(); }
  else if (t.type === 'radio' && (t.name === 'sleep' || t.name === 'mood')){
    const wrap = $('#' + t.name + 'NoteWrap'), low = Number(t.value) < 6;
    wrap.hidden = !low; wrap.querySelector('textarea').required = low;
    if (low) wrap.querySelector('textarea').focus();
  }
  else if (t.id === 'markDone'){ S.markDone = t.checked; }
  else if (t.id === 'memberPick'){ S.sel = t.value; S.intent = null; S.clientTab = 'overview'; render(); }
  else if (t.dataset.cmp){ const c = S.cmp[t.dataset.id] ||= {}; c[t.dataset.cmp] = t.value; render(); }
  else if (t.type === 'file' && t.closest('#photoForm')){ const em = document.querySelector('[data-fname="'+t.name+'"]'); if (em) em.textContent = t.files[0] ? '\u2713 ' + t.files[0].name : 'Tap to choose'; t.closest('.upslot').classList.toggle('has', !!t.files[0]); }
  else if (t.id === 'showArchived'){ S.showArchived = t.checked; render(); }
  else if (t.id === 'notes'){
    const id = t.dataset.id, notes = t.value;
    const { error } = await sb.from('coach_notes').upsert({ member_id:id, notes, updated_by:S.me.id, updated_at:new Date().toISOString() });
    if (error) toast('Notes not saved: ' + error.message); else { S.notes[id] = notes; toast('Notes saved'); }
    if (S.pending) render();
  }
  else if (t.dataset.field){
    const field = t.dataset.field; let value = t.type === 'checkbox' ? t.checked : t.value.trim();
    if (t.type === 'number'){ value = Number(value); if (!(value > 0)){ toast('Enter a number above 0'); render(); return; } }
    if (field === 'coach_id' && value === '') value = null;
    if (field === 'start_date' && !value){ render(); return; }
    await saveProfile(t.dataset.id, field, value);
  }
});

// Pick up any data that arrived while someone was typing.
document.addEventListener('focusout', () => { if (S.pending) setTimeout(() => { if (S.pending && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) render(); }, 200); });
