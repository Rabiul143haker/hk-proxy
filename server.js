const http = require('http');
const { Readable } = require('stream');

const PORT = process.env.PORT || 3000;

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DALVIK_UA =
  'Dalvik/2.1.0 (Linux; U; Android 10; SM-G975F Build/QP1A.190711.020)';

function isAllowedTarget(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '::1' ||
      h === '0.0.0.0' ||
      h.startsWith('127.') ||
      h.startsWith('169.254.')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function pickUserAgent(targetUrl, customUa) {
  if (customUa && customUa.trim()) return customUa.trim();
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    // pishow.tv সার্ভারের জন্য অটো Android Dalvik User-Agent
    if (host.includes('pishow.tv')) return DALVIK_UA;
  } catch {}
  return DEFAULT_UA;
}

function makeProxyLink(proxyOrigin, targetUrl, customUa, customRef) {
  let out = `${proxyOrigin}/?url=${encodeURIComponent(targetUrl)}`;
  if (customUa) out += `&ua=${encodeURIComponent(customUa)}`;
  if (customRef) out += `&ref=${encodeURIComponent(customRef)}`;
  return out;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const target = reqUrl.searchParams.get('url');

  if (!target) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('HK Sports Proxy Ready');
    return;
  }

  if (!isAllowedTarget(target)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Invalid URL');
    return;
  }

  const customUa = reqUrl.searchParams.get('ua') || '';
  const customRef = reqUrl.searchParams.get('ref') || '';
  const ua = pickUserAgent(target, customUa);

  const headers = { 'User-Agent': ua };
  if (customRef) {
    headers['Referer'] = customRef;
    try {
      headers['Origin'] = new URL(customRef).origin;
    } catch {}
  }
  if (req.headers.range) {
    headers['Range'] = req.headers.range;
  }

  try {
    const upstream = await fetch(target, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });

    const ct = (upstream.headers.get('content-type') || '').toLowerCase();
    const finalUrl = upstream.url || target;
    const isM3u8 = finalUrl.includes('.m3u8') || ct.includes('mpegurl');

    if (isM3u8 && req.method !== 'HEAD') {
      const text = await upstream.text();
      const proto =
        (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'https';
      const proxyOrigin = `${proto}://${req.headers.host}`;

      const rewritten = text
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/gi, (m, uri) => {
              try {
                const abs = new URL(uri, finalUrl).href;
                return `URI="${makeProxyLink(proxyOrigin, abs, customUa, customRef)}"`;
              } catch {
                return m;
              }
            });
          }
          try {
            const abs = new URL(trimmed, finalUrl).href;
            return makeProxyLink(proxyOrigin, abs, customUa, customRef);
          } catch {
            return line;
          }
        })
        .join('\n');

      res.writeHead(upstream.status, {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
      });
      res.end(rewritten);
      return;
    }

    const passHeaders = {};
    for (const h of [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
    ]) {
      const v = upstream.headers.get(h);
      if (v) passHeaders[h] = v;
    }

    res.writeHead(upstream.status, passHeaders);
    if (req.method !== 'HEAD' && upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('Proxy Error: ' + err.message);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`HK Sports Proxy running on port ${PORT}`);
});
