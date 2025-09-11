

# Cloudflare Pages Contact Form

[![Cloudflare Pages](https://img.shields.io/badge/Cloudflare-Pages-000?logo=cloudflare)](https://developers.cloudflare.com/pages/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-000?logo=cloudflare)](https://developers.cloudflare.com/workers/)
[![Turnstile](https://img.shields.io/badge/Protected%20by-Turnstile-000?logo=cloudflare)](https://developers.cloudflare.com/turnstile/)
![No Database](https://img.shields.io/badge/No-Database-000)
![License: MIT](https://img.shields.io/badge/License-MIT-000)

A plug-and-play **contact form backend solution for Cloudflare Pages**.
The frontend form posts JSON to a **Cloudflare Worker**, which verifies **Turnstile**, sanitizes inputs, and sends an email using Cloudflare’s **Send Email** binding to your **verified destination inbox**.

**No third-party services. No database. Free-tier friendly.**

---

## Features

* ✅ First-party email (better deliverability with SPF/DKIM/DMARC on your domain)
* ✅ Server-side Turnstile verification + origin allow-list
* ✅ Clean plain-text email (UTF-8, RFC-2047 subject encoding)
* ✅ Minimal code, easy to fork and adapt

---

## What’s in this repo

* **`worker.js`** — the Worker handler:

  * CORS + origin checks
  * JSON parsing and validation
  * Turnstile server-side verification
  * Input sanitization
  * Raw email build + `env.SEB.send()`

* **`wrangler.toml`** — build + binding config:

  * Defines the **Send Email** binding (`SEB`)
  * Configures destination mailbox
  * Enables logging

---

## Prerequisites

1. Cloudflare account with a **Pages site** deployed under your domain
2. **Email Routing** enabled with at least one **verified destination mailbox** (e.g. `you@example.com`)
3. **Turnstile site key + secret** for your site’s origin(s)

---

## Quick Start

### 1. Configure the Worker

Open `worker.js` and set:

* `CONFIG.SITE_ORIGINS` and `CONFIG.PRIMARY_ORIGIN` to your site URL(s)
* `CONFIG.SENDER_EMAIL` to a verified sender on your domain (e.g. `no-reply@yourdomain.tld`)

---

### 2. Bind Send Email

In `wrangler.toml`, configure the destination mailbox:

```toml
[[send_email]]
name = "SEB"
destination_address = "you@example.com"
```

> ℹ️ Keep the binding name `SEB` to match the code.
> The destination must be a **verified mailbox**, not an alias.

---

### 3. Add your Turnstile secret

In the Cloudflare dashboard → Worker → *Settings*  add the TURNSTILE_SECRET as an environment variable/secret.


---

### 4. Wire up your form

Example client-side code:

```js
var text = 'New contact message\n\n' +
  'Name: ' + name + '\n' +
  'Email: ' + email + '\n' +
  'Subject: ' + subject + '\n\n' +
  message;

var payload = {
  subject: 'Website contact: ' + subject,
  text: text,
  replyTo: email,
  // Turnstile token is verified server-side by the Worker
  turnstileToken: token
};

setSubmitting(true);
try {
  var res = await fetch('https://<your-worker>.workers.dev/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}
```

---

## How it works

1. Browser sends JSON `{ subject, text, replyTo, turnstileToken }`.
2. Worker enforces origin allow-list, parses JSON, verifies Turnstile, validates email.
3. Worker assembles a plain-text message (UTF-8, RFC-2047 encoded subject).
4. Worker calls `env.SEB.send()`; Cloudflare delivers mail to your verified inbox.


---

## Troubleshooting

* **Error: “destination address is not a verified address”**
  → Ensure the binding points to a **verified mailbox**, not an alias.

* **CORS/Origin errors**
  → Add all relevant origins (apex + `www`) to `CONFIG.SITE_ORIGINS`.

---

## License

MIT — feel free to fork, adapt, and improve.


