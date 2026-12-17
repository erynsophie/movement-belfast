// Supabase Edge Function: invite-member
// Lets coaches and admins onboard a new member from the portal.
// It sends the invite email and saves their details in one go.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const posInt = (v: unknown, fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// The admin key: projects on the new API keys get SUPABASE_SECRET_KEYS (a JSON list of sb_secret_ keys);
// older projects get SUPABASE_SERVICE_ROLE_KEY. Use whichever this project has.
function adminKey(): string {
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (raw) {
    try {
      const keys = JSON.parse(raw);
      const k = keys.default ?? Object.values(keys)[0];
      if (typeof k === 'string' && k) return k;
    } catch { /* fall through */ }
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  throw new Error('No admin key available to the function.');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply({ error: 'Use POST' }, 405);

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, adminKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 1. Who is asking? Only signed-in coaches and admins may onboard people.
    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
    const { data: who, error: whoErr } = await admin.auth.getUser(token);
    if (whoErr || !who?.user) return reply({ error: 'Please sign in again.' }, 401);
    const { data: me, error: meErr } = await admin.from('profiles').select('role').eq('id', who.user.id).maybeSingle();
    if (meErr) return reply({ error: 'The invite function could not read the database: ' + meErr.message }, 500);
    if (!me || !['coach', 'admin'].includes(me.role)) return reply({ error: 'Only coaches and admins can add members.' }, 403);

    // 2. Check the details.
    const b = await req.json();
    const email = String(b.email || '').trim().toLowerCase();
    const fullName = String(b.full_name || '').trim();
    const at = email.indexOf('@');
    const looksLikeEmail = at > 0 && email.indexOf('.', at) > at + 1 && !email.includes(' ');
    if (!looksLikeEmail) return reply({ error: 'Enter a valid email address.' }, 400);
    if (!fullName) return reply({ error: 'Enter the member name.' }, 400);
    const today = new Date().toISOString().slice(0, 10);
    const sd = String(b.start_date || '');
    const startDate = sd.length === 10 && !isNaN(Date.parse(sd)) ? sd : today;
    const fields = {
      full_name: fullName,
      phone: String(b.phone || '').trim(),
      rag: ['R', 'A', 'G'].includes(b.rag) ? b.rag : 'G',
      coach_id: String(b.coach_id || '').length === 36 ? String(b.coach_id) : null,
      goal: ['lose', 'gain', 'maintain'].includes(b.goal) ? b.goal : 'lose',
      kcal_target: posInt(b.kcal_target, 2000),
      protein_target: posInt(b.protein_target, 120),
      start_date: startDate,
      last_coach_contact: today,
    };

    // 3. Send the invite email (this also creates their login).
    const redirectTo = typeof b.redirect_to === 'string' ? b.redirect_to : undefined;
    const { data: inv, error: invErr } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { full_name: fullName },
      redirectTo,
    });
    if (invErr || !inv?.user) {
      const msg = invErr?.message || 'Invite failed';
      const taken = msg.toLowerCase().includes('already');
      return reply({ error: taken ? 'Someone with that email is already set up.' : msg }, 400);
    }

    // 4. Save their details on the new profile.
    const { error: saveErr } = await admin.from('profiles').update(fields).eq('id', inv.user.id);
    if (saveErr) return reply({ ok: true, id: inv.user.id, warning: 'Invite sent, but some details were not saved: ' + saveErr.message });

    return reply({ ok: true, id: inv.user.id });
  } catch (e) {
    return reply({ error: (e as Error)?.message || String(e) }, 500);
  }
});
