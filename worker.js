import { EmailMessage } from 'cloudflare:email';

// Contact form Worker for Cloudflare Pages
//
// What you need to provide at deploy time:
// - TURNSTILE_SECRET: Secret key for your Turnstile site (as an environment variable)
//   -> you have to add the env variable in cloudflare under yourWorker/settings
// - Send Email Binding (named "SEB" below): Verified sender + destination configured in wrangler.toml
// - allowedOrigins: Update the origins below to your site URLs
// - sender: Update to your verified sender address (must match your domain verification)
//
// This file is production-ready and intentionally simple. 

// Centralize configurable values here for easy reuse.
const CONFIG = {
  // Replace with your production and preview/staging origins.
  SITE_ORIGINS: [
    'https://yourdomain.com',
    'https://www.yourdomain.com',
  ],
  // Primary origin fallback used in CORS when request Origin is not allowed.
  PRIMARY_ORIGIN: 'https://yourdomain.com',
  // Sender address from your domain (configured in Cloudflare Email Routing).
  SENDER_EMAIL: 'no-reply@yourdomain.com',
  // Recipients come from the CONTACT_RECIPIENTS var in wrangler.toml (comma
  // separated) so addresses live in one deploy-time place. Every entry must
  // also appear in the binding's `allowed_destination_addresses` and must be a
  // *verified* destination address of this account.
};

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// CONTACT_RECIPIENTS is a comma/space separated deploy-time var; blank or
// malformed entries are dropped so a typo cannot silently add a recipient.
function parseRecipients(value) {
  return String(value || '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => emailRegex.test(s));
}

// Allowed web origins for POSTs coming from your site.
// Why: CORS only restricts *reading* responses in browsers; it doesn't stop other sites from POSTing.
// This server-side check blocks cross-site form posts even if someone tries to farm Turnstile tokens.
const allowedOrigins = new Set(CONFIG.SITE_ORIGINS);

function makeCors(req) {
  const origin = req.headers.get('Origin') || '';
  // Echo back the request origin if allowed; otherwise fall back to your primary origin.
  const allow = allowedOrigins.has(origin) ? origin : CONFIG.PRIMARY_ORIGIN;
  const reqHeaders = req.headers.get('Access-Control-Request-Headers') || 'Content-Type';
  return {
    'Access-Control-Allow-Origin': allow,
    'Vary': 'Origin, Access-Control-Request-Headers',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': reqHeaders,
    'Access-Control-Expose-Headers': 'X-Error-Id, X-CF-Ray, X-Email-Error',
    'Access-Control-Max-Age': '86400',
  };
}

function errId() { return Math.random().toString(36).slice(2, 10); }

async function verifyTurnstile(token, ip, secret) {
  if (!secret) return false;
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token || '');
  if (ip) form.append('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  if (!res.ok) return false;
  const data = await res.json().catch(() => ({}));
  return !!data.success;
}

// RFC-2047 "encoded-word" helper for non-ASCII header values (e.g., Subject).
// Why: RFC 5322 headers are ASCII; this safely encodes UTF-8 so umlauts/emoji render correctly.
const asciiRE = /^[\x00-\x7F]*$/;
function encodeHeaderLine(name, value) {
  const v = String(value ?? '').replace(/[\r\n]+/g, ' ').slice(0, 500);
  if (asciiRE.test(v)) return `${name}: ${v}\r\n`;
  // Encode UTF-8 bytes as base64 inside =?UTF-8?B?...?=
  const utf8 = new TextEncoder().encode(v);
  let bin = '';
  for (let i = 0; i < utf8.length; i++) bin += String.fromCharCode(utf8[i]);
  const b64 = btoa(bin);
  return `${name}: =?UTF-8?B?${b64}?=\r\n`;
}

export default {
  async fetch(req, env) {
    const corsHeaders = makeCors(req);
    const ray = req.headers.get('cf-ray') || '';
    const id = errId();

    try {
      if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
      if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: corsHeaders });

      // Server-side origin allow-list (see note above).
      const origin = req.headers.get('Origin');
      if (origin && !allowedOrigins.has(origin)) {
        return new Response('Forbidden', { status: 403, headers: corsHeaders });
      }

      if (!env.SEB) {
        console.error(`[${id}] Missing SEB binding`);
        return new Response('Server misconfigured (SEB)', { status: 500, headers: corsHeaders, statusText: id });
      }

      const recipients = parseRecipients(env.CONTACT_RECIPIENTS);
      if (!recipients.length) {
        console.error(`[${id}] Missing or invalid CONTACT_RECIPIENTS`);
        return new Response('Server misconfigured (recipients)', { status: 500, headers: corsHeaders, statusText: id });
      }

      let body;
      try { body = await req.json(); }
      catch (e) {
        console.error(`[${id}] JSON parse`, e);
        return new Response('Invalid JSON', { status: 400, headers: corsHeaders, statusText: id });
      }

      const { subject, text, replyTo, turnstileToken } = body || {};

      const ip = req.headers.get('CF-Connecting-IP') || undefined;
      const passed = await verifyTurnstile(turnstileToken, ip, env.TURNSTILE_SECRET).catch(e => {
        console.error(`[${id}] Turnstile fetch error`, e);
        return false;
      });
      if (!passed) return new Response('Turnstile verification failed', { status: 400, headers: corsHeaders, statusText: id });

      if (!replyTo || !emailRegex.test(String(replyTo))) {
        return new Response('Invalid email', { status: 400, headers: corsHeaders, statusText: id });
      }

      const sanitize = (v) => String(v ?? "").replace(/[\r\n]+/g, " ").slice(0, 500);
      const msgId = (domain) => `<${crypto.randomUUID()}@${domain}>`;

      const safeSubject = sanitize(subject || 'New contact');
      const safeText = String(text || '').slice(0, 10000);
      // Use a verified sender address from your domain (must be set up in Cloudflare Email Routing).
      const sender = CONFIG.SENDER_EMAIL;
      const dateHdr = new Date().toUTCString();
      const defaultDomain = CONFIG.SENDER_EMAIL.split("@")[1];
      const domain = sender.split("@")[1] || defaultDomain;

      const emailBody = safeText.toString();

      // One message per recipient: EmailMessage takes a single address, and each
      // copy keeps its own To header so it is not flagged as spoofed/bulk.
      const buildRaw = (to) =>
        `From: ${sender}\r\n` +
        `To: ${to}\r\n` +
        // Encoded per RFC-2047 if non-ASCII present:
        encodeHeaderLine('Subject', safeSubject) +
        `Date: ${dateHdr}\r\n` +
        `Message-ID: ${msgId(domain)}\r\n` +
        `MIME-Version: 1.0\r\n` +
        `Content-Type: text/plain; charset=utf-8\r\n` +
        `Content-Transfer-Encoding: 8bit\r\n` +
        (replyTo ? `Reply-To: ${sanitize(replyTo)}\r\n` : "") +
        `\r\n${emailBody}`;

      const sendOne = (to) => env.SEB.send(new EmailMessage(sender, to, buildRaw(to)));

      const settled = await Promise.allSettled(recipients.map(sendOne));
      const failures = settled.filter((r) => r.status === 'rejected');
      const delivered = settled.length - failures.length;

      // Cloudflare surfaces actionable codes here (E_SENDER_DOMAIN_NOT_AVAILABLE,
      // E_RECIPIENT_NOT_ALLOWED, E_FIELD_MISSING, ...). Log them as one line so
      // `wrangler tail` / Logs show the reason instead of just the callsite.
      for (const f of failures) {
        const e = f.reason;
        const code = (e && (e.code || e.name)) || 'E_UNKNOWN';
        const detail = (e && e.message) || String(e);
        console.error(`[${id}] Email send error | code=${code} | message=${detail}`);
      }

      if (!delivered) {
        const first = failures[0] && failures[0].reason;
        const code = (first && (first.code || first.name)) || 'E_UNKNOWN';
        return new Response(JSON.stringify({ ok: false, error: 'email_send_failed', code }), {
          status: 502,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
            'X-Email-Error': String(code),
            'X-Error-Id': id,
            'X-CF-Ray': ray,
          },
        });
      }

      // Partial delivery still counts as sent: the visitor must not resend and
      // create duplicates. Failures stay in the logs with their error codes.
      return new Response(JSON.stringify({ ok: true, delivered, failed: failures.length }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (e) {
      const detail = (e && e.message) || String(e);
      console.error(`[${id}] Unexpected error | message=${detail}`);
      return new Response('Internal server error', {
        status: 500,
        headers: { ...corsHeaders, 'X-Error-Id': id, 'X-CF-Ray': ray },
      });
    }
  }
}
