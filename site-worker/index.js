// Cloudflare Worker for batternlife.com
// Serves the static site, plus:
//   GET  /api/reels  Melinda's 4 newest Instagram videos for the Bake Life "Latest Videos" section.
//                    Needs one secret in the Worker settings: IG_TOKEN (Instagram system-user token, never expires).
//   POST /api/form   Leave a Note and Let's Collab forms. Emails batternlife@gmail.com through
//                    Cloudflare Email Routing (send_email binding MAIL in wrangler.jsonc).
import { EmailMessage } from 'cloudflare:email';
const IG_ID = '17841408703301552';   // @batternlife
const API = 'v27.0';
const TTL = 3 * 3600;                // re-check Instagram at most every 3 hours
const MAIL_TO = 'batternlife@gmail.com';
const MAIL_FROM = 'forms@batternlife.com';

async function reels(request, env, ctx) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=' + TTL };
  const noStore = { ...headers, 'cache-control': 'no-store' };
  const cache = caches.default;
  const key = new Request(new URL('/api/reels?c=1', request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  if (!env.IG_TOKEN) return new Response('{"posts":[],"error":"not_configured"}', { status: 503, headers: noStore });
  try {
    const url = `https://graph.facebook.com/${API}/${IG_ID}/media?fields=media_type,permalink,thumbnail_url,caption,timestamp&limit=25&access_token=${encodeURIComponent(env.IG_TOKEN)}`;
    const r = await fetch(url);
    const d = await r.json();
    if (!r.ok || d.error) throw new Error('instagram');
    const posts = (d.data || [])
      .filter(p => p.media_type === 'VIDEO' && p.thumbnail_url && p.permalink)
      .slice(0, 4)
      .map(p => ({ u: p.permalink, i: p.thumbnail_url, c: (p.caption || '').split('\n')[0].slice(0, 110), t: p.timestamp }));
    if (!posts.length) throw new Error('empty');
    const res = new Response(JSON.stringify({ posts }), { headers });
    ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  } catch (e) {
    return new Response('{"posts":[],"error":"upstream"}', { status: 502, headers: noStore });
  }
}

const clean = (v, n) => String(v == null ? '' : v).replace(/\r/g, '').slice(0, n);
const oneLine = (v, n) => clean(v, n).replace(/\n/g, ' ').trim();
const b64 = s => { const b = new TextEncoder().encode(s); let t = ''; for (let i = 0; i < b.length; i++) t += String.fromCharCode(b[i]); return btoa(t); };
const wrap = s => s.replace(/.{1,76}/g, '$&\r\n');
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function form(request, env) {
  const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  const origin = request.headers.get('origin') || '';
  if (origin && !/^https:\/\/(www\.)?batternlife\.com$/.test(origin)) return json({ ok: false, error: 'origin' }, 403);
  if (!env.MAIL) return json({ ok: false, error: 'not_configured' }, 503);
  let d;
  try { d = await request.json(); } catch (e) { return json({ ok: false, error: 'bad_request' }, 400); }
  if (d._honey) return json({ ok: true });                      // bots fill the hidden field
  const fields = d.fields && typeof d.fields === 'object' ? d.fields : {};
  const keys = Object.keys(fields).slice(0, 12);
  if (!keys.length) return json({ ok: false, error: 'empty' }, 400);
  const subject = oneLine(d.subject, 150) || 'New message from batternlife.com';
  const replyTo = oneLine(fields.Email, 120);
  const okReply = /^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/.test(replyTo);
  const rows = keys.map(k => [oneLine(k, 40), clean(fields[k], 5000).trim() || '-']);
  const text = rows.map(([k, v]) => k + ': ' + v).join('\n\n') + '\n\nSent from batternlife.com';
  const html = '<table cellpadding="8" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">' +
    rows.map(([k, v]) => '<tr><td style="border:1px solid #ddd;background:#FBF6EE;font-weight:bold;vertical-align:top">' + esc(k) + '</td><td style="border:1px solid #ddd;white-space:pre-wrap">' + esc(v) + '</td></tr>').join('') +
    '</table><p style="font-family:Arial,sans-serif;font-size:12px;color:#888">Sent from batternlife.com</p>';
  const id = '<' + crypto.randomUUID() + '@batternlife.com>';
  const bnd = 'bnl' + crypto.randomUUID().replace(/-/g, '');
  const raw = [
    'From: "Batter N\' Life Website" <' + MAIL_FROM + '>',
    'To: ' + MAIL_TO,
    okReply ? 'Reply-To: ' + replyTo : null,
    'Subject: =?UTF-8?B?' + b64(subject) + '?=',
    'Message-ID: ' + id,
    'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + bnd + '"',
    '',
    '--' + bnd,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64(text)),
    '--' + bnd,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64(html)),
    '--' + bnd + '--',
    ''
  ].filter(l => l !== null).join('\r\n');
  try {
    await env.MAIL.send(new EmailMessage(MAIL_FROM, MAIL_TO, raw));
    return json({ ok: true });
  } catch (e) {
    return json({ ok: false, error: 'send_failed' }, 502);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/reels') return reels(request, env, ctx);
    if (url.pathname === '/api/form') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return form(request, env);
    }
    // Old address of the Let's Collab page. Links already sent to brands must keep working.
    if (/^\/contact(\/|\/index\.html)?$/.test(url.pathname)) return Response.redirect(url.origin + '/collab/' + url.search, 301);
    // Short post links: /mom/potato or /bake/details show that page; the page opens the post.
    const post = url.pathname.match(/^\/(mom|bake)\/([a-z0-9]+)\/?$/);
    if (post) {
      const r = await env.ASSETS.fetch(new Request(new URL('/' + post[1] + '/', url).toString(), request));
      return new Response(r.body, { status: r.status === 404 ? 404 : 200, headers: r.headers });
    }
    return env.ASSETS.fetch(request);
  }
};
