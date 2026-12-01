const TITLE = "URGENT - NEW WEBSITE INTAKE";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validSlackWebhook(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://hooks.slack.com" &&
      /^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(url.pathname) &&
      !url.search && !url.hash && !url.username && !url.password;
  } catch { return false; }
}

async function deliver(fetchImpl, url, headers, body) {
  try {
    const response = await fetchImpl(url, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(4000),
    });
    return response.ok ? "sent" : "failed";
  } catch { return "failed"; }
}

// Only call after the intake and all required attachments have been saved.
// Never include raw customer inputs, credentials or private documents in alerts.
export async function sendIntakeAlerts(quote, getEnv, fetchImpl = fetch) {
  if (getEnv("WEBSITE_INTAKE_ALERTS_ENABLED") !== "true") {
    return { slack: "disabled", email: "disabled" };
  }
  const id = String(quote?.id ?? "");
  if (!UUID.test(id)) return { slack: "invalid_reference", email: "invalid_reference" };
  const ref = id.slice(0, 8).toUpperCase();
  const priority = quote.urgency === "Urgent" ? "Time-sensitive" : "Standard";
  const subject = `${TITLE} | ${ref}`;
  const message = `${subject}\nSource: Website\nShipment priority: ${priority}\nAction: Open the authorized quote inbox, find this reference, and assign a broker. No freight has been booked.`;
  const slackUrl = getEnv("WEBSITE_INTAKE_SLACK_WEBHOOK_URL");
  const emailKey = getEnv("WEBSITE_INTAKE_RESEND_API_KEY");
  const from = getEnv("WEBSITE_INTAKE_EMAIL_FROM");
  const to = getEnv("WEBSITE_INTAKE_EMAIL_TO");
  const slack = !slackUrl ? "not_configured" : !validSlackWebhook(slackUrl) ? "invalid_config" :
    deliver(fetchImpl, slackUrl, {}, { text: message, mrkdwn: false, unfurl_links: false, unfurl_media: false });
  const email = !emailKey || !from || !to ? "not_configured" :
    deliver(fetchImpl, "https://api.resend.com/emails", {
      Authorization: `Bearer ${emailKey}`, "Idempotency-Key": `website-intake-email/${id}`,
    }, { from, to: [to], subject, text: message });
  const [slackStatus, emailStatus] = await Promise.all([slack, email]);
  return { slack: slackStatus, email: emailStatus };
}
