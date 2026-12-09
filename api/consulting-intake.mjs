const PATH = '/api/consulting-intake';
const BUSINESS_HOSTS = new Set(['www.shipbluelogistics.com', 'shipbluelogistics.com']);
const TURNSTILE = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND = 'https://api.resend.com/emails';
const MAX_BYTES = 8192;
const HOUR_MS = 3_600_000;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const FIELDS = new Set(['company', 'name', 'email', 'focus', 'timeline', 'context', 'website', 'requestId', 'antiAbuseToken']);
const FOCUS = new Map([['freight-spend','Freight spend'], ['carrier-strategy','Carrier strategy'],
  ['operations','Operations'], ['leadership','Leadership'], ['other','Other']]);
const TIMELINE = new Map([['','Not specified'], ['30-days','Next 30 days'], ['90-days','Next 90 days'], ['later','Later']]);
const RECIPIENT = 'jeremy@shipbluelogistics.com';
const PRIVATE_COPY = 'hmblue@shipbluelogistics.com';
const SENDER = 'Blue Logistics Consulting <consulting@shipbluelogistics.com>';

function result(code, status, extra = {}, headers = {}) {
  return Response.json({ status, ...extra }, { status: code, headers: {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  } });
}

function config(env, url) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  if (env.CONSULTING_INTAKE_ENABLED !== '1' || !/^re_[A-Za-z0-9_]{12,}$/.test(env.CONSULTING_RESEND_API_KEY || '') ||
      !/^[0-9A-Za-z_-]{20,200}$/.test(env.CONSULTING_TURNSTILE_SECRET || '') ||
      !/^[0-9A-Za-z_-]{12,100}$/.test(env.CONSULTING_TURNSTILE_SITE_KEY || '')) return null;
  return {
    resendKey: env.CONSULTING_RESEND_API_KEY,
    challengeSecret: env.CONSULTING_TURNSTILE_SECRET,
    siteKey: env.CONSULTING_TURNSTILE_SITE_KEY,
  };
}

// Backup ceiling per warm process; server-verified Turnstile is mandatory. Configure
// an endpoint-specific edge limit before enabling. Do not persist or print raw IPs.
function limiter() {
  const counters = new Map();
  return (ip, now) => {
    const hour = Math.floor(now / HOUR_MS);
    if (ip && !/^[0-9a-f.:]{3,45}$/i.test(ip)) ip = '';
    const key = ip || '_missing';
    const current = counters.get(key);
    if ((!current || current.hour !== hour) && counters.size >= 1024) {
      for (const [candidate, slot] of counters) if (slot.hour !== hour) counters.delete(candidate);
      if (counters.size >= 1024 && !counters.has(key)) return false;
    }
    const count = current?.hour === hour ? current.count + 1 : 1;
    counters.set(key, { hour, count });
    return count <= (ip ? 8 : 16);
  };
}

async function boundedJson(request) {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new RangeError();
  if (!request.body) throw new SyntaxError();
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let data = '', bytes = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) { void reader.cancel().catch(() => {}); throw new RangeError(); }
    data += decoder.decode(value, { stream: true });
  }
  return JSON.parse(data + decoder.decode());
}

function line(value, max, optional = false) {
  if (value == null && optional) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(value)) throw new TypeError();
  const cleaned = value.trim();
  if (!cleaned && !optional) throw new TypeError();
  return cleaned;
}

function validate(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).some(name=>!FIELDS.has(name))) throw new TypeError();
  if (line(body.website, 120, true)) throw new TypeError();
  const requestId = line(body.requestId, 36).toLowerCase();
  const email = line(body.email, 180).toLowerCase();
  const context = typeof body.context === 'string' ? body.context.replace(/\r\n?/g, '\n').trim() : '';
  const token = line(body.antiAbuseToken, 2048);
  const focus = FOCUS.get(line(body.focus,100)), timeline = TIMELINE.get(line(body.timeline,100,true));
  if (!focus || !timeline || !UUID.test(requestId) || !/^[^\s@<>,;:]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(email) ||
      !context || context.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(context)) throw new TypeError();
  return { requestId, email, context, token, company:line(body.company,120), name:line(body.name,100), focus, timeline };
}

export function createConsultingIntake({
  env = process.env, transport = (...args) => fetch(...args), now = Date.now,
} = {}) {
  const allow = limiter();
  return async function handler(request) {
    const url = new URL(request.url);
    if (url.pathname !== PATH || url.search || !BUSINESS_HOSTS.has(url.hostname)) return result(404,'not_found');
    if (request.method !== 'GET' && request.method !== 'POST') return result(405,'method_not_allowed',{}, { Allow: 'GET, POST' });
    if ((request.method === 'POST' || request.headers.has('origin')) && request.headers.get('origin') !== url.origin) return result(403,'forbidden_origin');
    const site = request.headers.get('sec-fetch-site');
    if (site && !['same-origin', 'none'].includes(site)) return result(403,'forbidden_origin');
    const configured = config(env, url);
    if (!configured) return result(503,'unavailable');
    if (request.method === 'GET') return result(200,'ready',{ siteKey:configured.siteKey });
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '') ||
        !['', 'identity'].includes((request.headers.get('content-encoding') || '').toLowerCase())) return result(415,'unsupported_content');
    if (!allow(request.headers.get('x-vercel-forwarded-for') || '', now())) return result(429,'try_later',{}, { 'Retry-After': '3600' });
    let payload;
    try { payload = validate(await boundedJson(request)); }
    catch (error) { return result(error instanceof RangeError ? 413 : 400,error instanceof RangeError ? 'request_too_large' : 'invalid_request'); }
    const { requestId, email, context, company, name, focus, timeline, token } = payload;
    try {
      const response = await transport(TURNSTILE,{
        method:'POST', redirect:'error', signal:AbortSignal.timeout(3000),
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({secret:configured.challengeSecret,response:token}),
      });
      if (!response.ok) return result(503,'unavailable');
      const challenge = await response.json();
      if (challenge?.success!==true || challenge.hostname!==url.hostname || challenge.action!=='consulting_intake') return result(400,'verification_required');
      const send = await transport(RESEND,{
        method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
        headers:{Authorization:'Bearer '+configured.resendKey,'Content-Type':'application/json','Idempotency-Key':'consulting-intake/'+requestId},
        body:JSON.stringify({
          from:SENDER,to:[RECIPIENT],bcc:[PRIVATE_COPY],subject:'New Blue Logistics consulting inquiry',
          text:['A website visitor sent a consulting inquiry. The contact information below is visitor-provided.',
            'Reference: '+requestId, 'Company: '+company,'Contact: '+name, 'Business email: '+email,
            'Focus: '+focus, 'Timeline: '+timeline,'','Context:',context].join('\n'),
        }),
      });
      const receipt = send.ok ? await send.json() : null;
      if (typeof receipt?.id!=='string' || !receipt.id) return result(503,'unavailable');
      return result(202,'accepted',{requestId});
    } catch { return result(503,'unavailable'); }
  };
}

export default { fetch: createConsultingIntake() };
