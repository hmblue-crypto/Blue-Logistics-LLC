const intakeUrl = 'https://scrbdfwpthsylmhtqjeu.supabase.co/functions/v1/public-quote-intake';
const liveOrigins = new Set(['https://www.shipbluelogistics.com','https://shipbluelogistics.com']);
const refPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function canSubmit(origin) { return liveOrigins.has(origin); }
export function quotePayload(form, origin) {
  const value = key => String(form.get(key) ?? '').trim();
  const fields = new FormData();
  for (const key of ['first_name','last_name','company','email','phone','pickup_date','commodity','weight','pallet_count']) {
    fields.set(key,value(key));
  }
  fields.set('pickup_location',value('pickup_zip'));
  fields.set('delivery_location',value('delivery_zip'));
  fields.set('service','LTL');
  fields.set('equipment_type', /^(Refrigerated|Frozen|Protect from freezing)$/.test(value('temperature')) ? 'Reefer' : 'LTL Common Carrier');
  fields.set('source_detail','ltl-quote-portal');
  fields.set('landing_page',new URL('/ltl.html',origin).href);
  const dims = ['length','width','height'].map(value);
  const details = [
    'LTL portal request',
    'Packaging: ' + value('packaging'),
    'Pickup location type: ' + (value('pickup_type') || 'Not sure'),
    'Delivery location type: ' + (value('delivery_type') || 'Not sure'),
    'Outside dimensions per unit (L × W × H, in): ' + (dims.every(Boolean) ? dims.join(' × ') : 'Not provided'),
    'Freight class: ' + (value('freight_class') || 'Not sure'),
    'Stackable: ' + (value('stackable') || 'Not sure'),
    'Temperature: ' + value('temperature') + (value('temperature_detail') ? ' (' + value('temperature_detail') + ')' : ''),
    'Hazardous material: ' + value('hazmat'),
    'Accessorials requested: ' + (form.getAll('accessorial').join(', ') || 'None specified'),
    'Notes: ' + (value('notes') || 'None')
  ];
  fields.set('shipment_details',details.join('\n'));
  return fields;
}
export function referenceFrom(data) {
  return data?.ok === true && typeof data.request_id === 'string' && refPattern.test(data.request_id)
    ? data.request_id.slice(0,8).toUpperCase() : null;
}
export function rejectedBeforeWrite(status) {
  return [400,403,405,413,422,429].includes(status);
}
export function allOrNoDimensions(values) {
  return values.every(v=>v==='') || values.every(v=>v!=='');
}
export function initQuotePage(doc = document, origin = location.origin, send = fetch) {
  const form = doc.querySelector('#ltl-request');
  if (!form) return;
  const button = doc.querySelector('#ltl-submit');
  const status = doc.querySelector('#ltl-result');
  const tempDetail = doc.querySelector('#temperature-detail');
  const formFields = form.elements;
  const isLive = canSubmit(origin);
  const dims = ['length','width','height'].map(name=>formFields.namedItem(name));
  const say = (message,state,focus=false) => {
    status.textContent = message;
    status.dataset.state = state;
    if (focus) status.focus();
  };
  const updateDims = () => {
    for (const input of dims) input.setCustomValidity('');
    if (!allOrNoDimensions(dims.map(input=>input.value))) {
      dims.find(input=>!input.value)?.setCustomValidity('Enter all three dimensions, or leave all three blank.');
    }
  };
  if (!isLive) doc.querySelector('#preview').hidden = false;
  button.disabled = !isLive;
  const showTemp = () => {
    const ambient = formFields.namedItem('temperature').value === 'Ambient (no temperature control)';
    tempDetail.hidden = ambient;
    formFields.namedItem('temperature_detail').disabled = ambient;
  };
  showTemp();
  form.addEventListener('change',showTemp);
  for (const input of dims) input.addEventListener('input',updateDims);
  let pending = false, done = false, uncertain = false;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!isLive || pending || done || uncertain) return;
    updateDims();
    const raw = new FormData(form);
    for (const key of ['first_name','last_name','commodity']) {
      const input = formFields.namedItem(key);
      if (!String(raw.get(key) ?? '').trim()) input.value = '';
    }
    if (!form.reportValidity()) return;
    pending = true;
    button.disabled = true;
    form.setAttribute('aria-busy','true');
    say('Sending your quote request…','pending');
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),30000);
    try {
      const response = await send(intakeUrl,{method:'POST',headers:{Accept:'application/json'},body:quotePayload(raw,origin),cache:'no-store',signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'});
      const reference = response.ok ? referenceFrom(await response.json()) : null;
      if (reference) {
        done = true;
        form.reset();
        showTemp();
        button.textContent = 'Request received';
        say('Request received. Your reference is '+reference+'. Keep this number for follow-up. This is not a booking.','success',true);
      } else if (rejectedBeforeWrite(response.status)) {
        say(response.status===429 ? 'Too many recent attempts. Please wait before trying again, or email us.' : 'The request was not accepted. Review the details or email us for help.','error',true);
      } else {
        uncertain = true;
        say('We could not verify whether the request reached us. Please email us to check before submitting again.','error',true);
      }
    } catch {
      uncertain = true;
      say('We could not verify whether the request reached us. Please email us to check before submitting again.','error',true);
    } finally {
      clearTimeout(timer);
      pending = false;
      form.removeAttribute('aria-busy');
      button.disabled = done || uncertain;
    }
  });
}
if (typeof document !== 'undefined') initQuotePage();
