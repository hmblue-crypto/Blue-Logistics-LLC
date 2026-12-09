const form = document.querySelector('#consulting-form');
const submit = document.querySelector('#consulting-submit');
const result = document.querySelector('#consulting-result');
const endpoint = '/api/consulting-intake';
const fallback = 'Online intake is unavailable right now. Use the email link above to contact our consulting team.';
const errors = {
  400: 'Check the required fields and complete the verification, then try again.',
  403: 'This page could not verify the request. Use the email link above.',
  413: 'The inquiry is too long. Please shorten the description.',
  429: 'Too many attempts. Please wait a minute or use the email link above.',
  503: fallback,
};

let active = false;
let pending = false;
let token = '';
let widget;
let requestId;
let priorBodyKey;
const show = (message, error = false, focus = false) => {
  result.dataset.error = String(error);
  result.textContent = message;
  if (focus) result.focus();
};
const updateButton = () => {
  submit.disabled = !active || pending || !token;
  submit.textContent = pending ? 'Sending…' : 'Send consulting inquiry →';
};
const resetChallenge = () => {
  token = '';
  if (widget !== undefined) window.turnstile?.reset(widget);
  updateButton();
};

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!active || pending || !token || !form.reportValidity()) return;
  const fields = ['name', 'company', 'email', 'focus', 'timeline', 'context', 'website'];
  const data = new FormData(form);
  const body = Object.fromEntries(fields.map((key) => [key, String(data.get(key) || '').trim()]));
  const bodyKey = JSON.stringify(body);
  if (!requestId || bodyKey !== priorBodyKey) requestId = crypto.randomUUID();
  priorBodyKey = bodyKey;
  pending = true;
  updateButton();
  show('Sending your inquiry…');
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type':'application/json', Accept:'application/json' },
      body: JSON.stringify({ ...body, requestId, antiAbuseToken: token }),
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 202) {
      const receipt = await response.json();
      if (receipt.status !== 'accepted' || receipt.requestId !== requestId) throw new Error('Unexpected receipt');
      show('Thanks. Your inquiry was accepted for delivery to the consulting team. Reference: ' + requestId, false, true);
      requestId = undefined;
      priorBodyKey = undefined;
      form.reset();
    } else {
      show(errors[response.status] || 'We could not accept your inquiry. Use the email link above or try again.', true, true);
    }
  } catch {
    show('We couldn’t confirm delivery. You may retry the same details or use the email link above.', true, true);
  } finally {
    pending = false;
    resetChallenge();
  }
});

async function configure() {
  try {
    const response = await fetch(endpoint, { cache:'no-store', credentials:'same-origin', signal:AbortSignal.timeout(4000) });
    const config = response.ok ? await response.json() : {};
    if (response.status !== 200 || config.status !== 'ready' || !/^[\w-]{8,100}$/.test(config.siteKey || '')) {
      show(fallback, true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => {
      try {
        if (!window.turnstile) throw new Error('Verification unavailable');
        widget = window.turnstile.render('#consulting-challenge', {
          sitekey: config.siteKey,
          action: 'consulting_intake',
          size: matchMedia('(max-width: 460px)').matches ? 'compact' : 'flexible',
          callback: (value) => { active = true; token = value; updateButton(); },
          'expired-callback': () => { token = ''; updateButton(); },
          'error-callback': () => { active = false; token = ''; updateButton(); show(fallback, true); },
        });
      } catch {
        show(fallback, true);
      }
    };
    script.onerror = () => show(fallback, true);
    document.head.append(script);
  } catch {
    show(fallback, true);
  }
}
configure();
