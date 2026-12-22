/**
 * The inline boot check of `web/index.html` and `web/mascot.html` (Quality
 * Q20, gap (d) in `.claude/plans/PLAN-QUALITY.md`): the one script that can
 * still report when the page's own bundle or stylesheet never arrives.
 *
 * How: the script's text is taken out of the page and run in `node:vm` against
 * the few globals it touches, so what is tested is what is served.
 *
 * Why it matters: without it such a page is an empty dark window and
 * server.log says nothing.
 *
 * NOT claimed: that a browser fires these events for a 404, a dropped
 * connection, a syntax error and a throw at import, or that Vite puts the
 * bundle's tags below the check. Both were checked by hand in Chromium against
 * a built page on a real backend (2026-12-22).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { drainMicrotasks, readSource } from '../helpers/helpers.ts';
import { stripQueries } from '../../web/src/log-core.ts';

const PAGES = ['index.html', 'mascot.html'] as const;
const TOKEN = 'TOKEN-OF-THIS-PAGE';

/** The boot check's own text, out of one page. */
function checkOf(page: string): string {
  const scripts = [...readSource('web', page).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)].map((m) => m[1] as string);
  const found = scripts.filter((s) => s.includes('/api/client-log'));
  assert.equal(found.length, 1, `${page} holds exactly one boot check`);
  return found[0] as string;
}

interface Sent {
  url: string;
  init: { method: string; headers: Record<string, string>; body: string };
}

/** One page load with the check installed; `fire` dispatches, `sent` records. */
function load(page: string): {
  win: Record<string, unknown>;
  fire(type: string, event?: unknown): void;
  sent: Sent[];
  messages(): string[];
} {
  const listeners: [string, (e: unknown) => void][] = [];
  const sent: Sent[] = [];
  const win: Record<string, unknown> = { __AUTH__: TOKEN };
  runInNewContext(checkOf(page), {
    window: win,
    location: { pathname: `/${page}` },
    addEventListener: (type: string, fn: (e: unknown) => void) => void listeners.push([type, fn]),
    fetch: (url: string, init: Sent['init']) => {
      sent.push({ url, init });
      return Promise.reject(new Error('the backend is gone'));
    },
  });
  return {
    win,
    sent,
    fire: (type, event) => {
      for (const [t, fn] of listeners) if (t === type) fn(event);
    },
    messages: () =>
      sent.flatMap((s) => (JSON.parse(s.init.body) as { entries: { message: string }[] }).entries.map((e) => e.message)),
  };
}

const script = (src: string): unknown => ({ target: { tagName: 'SCRIPT', src } });
const sheet = (href: string): unknown => ({ target: { tagName: 'LINK', href } });
const thrown = (win: unknown, error: unknown, message = ''): unknown => ({
  target: win,
  error,
  message,
  filename: 'http://127.0.0.1:1/assets/index-a.js',
  lineno: 4,
  colno: 15,
});

test('both pages carry the same check, above every file they load, and the token placeholder once', () => {
  assert.equal(checkOf('index.html'), checkOf('mascot.html'), 'one check, two copies: change both');
  for (const page of PAGES) {
    const html = readSource('web', page);
    assert.equal(html.split('__AUTH_TOKEN__').length, 2, `${page}: the backend replaces exactly one placeholder`);
    const at = html.indexOf(checkOf(page));
    assert.ok(html.indexOf("window.__AUTH__ = '__AUTH_TOKEN__'") < at, `${page}: the token is there when it reports`);
    assert.ok(at < html.indexOf('</head>'), `${page}: Vite adds the bundle's tags at the end of the head`);
    assert.ok(at < html.indexOf('type="module"'), `${page}: it listens before the bundle is asked for`);
  }
});

test('a script and a stylesheet that do not load go out in ONE post, in the shape the route takes', () => {
  for (const page of PAGES) {
    const p = load(page);
    p.fire('error', script('http://127.0.0.1:1/assets/index-a.js?token=SECRET'));
    p.fire('error', sheet('http://127.0.0.1:1/assets/index-a.css'));
    assert.equal(p.sent.length, 0, 'it waits until the page has settled');
    p.fire('load');

    assert.equal(p.sent.length, 1, `${page}: one post`);
    const { url, init } = p.sent[0] as Sent;
    assert.equal(url, '/api/client-log');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['content-type'], 'application/json');
    assert.equal(init.headers['x-auth-token'], TOKEN);
    assert.ok(!init.body.includes(TOKEN), 'the token travels in the header only');
    assert.ok(!init.body.includes('SECRET'), 'a query never reaches the line');
    const { entries, ...rest } = JSON.parse(init.body) as { entries: Record<string, string>[] };
    assert.deepEqual(rest, {}, 'ClientLogRequest is entries and nothing else');
    for (const e of entries) {
      assert.deepEqual(Object.keys(e).sort(), ['at', 'level', 'message']);
      assert.equal(e['level'], 'error');
      assert.ok(!Number.isNaN(Date.parse(e['at'] as string)));
    }
    assert.deepEqual(p.messages(), [
      `page /${page}: http://127.0.0.1:1/assets/index-a.js did not load`,
      `page /${page}: http://127.0.0.1:1/assets/index-a.css did not load`,
    ]);
  }
});

test('a bundle that throws before the logger listens is reported with its message, place and stack', () => {
  const p = load('index.html');
  p.fire('error', thrown(p.win, { stack: 'TypeError: boom\n    at http://127.0.0.1:1/assets/index-a.js?v=1:4:15' }));
  p.fire('error', thrown(p.win, null, 'Script error.'));
  p.fire('load');
  assert.deepEqual(p.messages(), [
    'page /index.html: uncaught: TypeError: boom\n    at http://127.0.0.1:1/assets/index-a.js:4:15 at http://127.0.0.1:1/assets/index-a.js:4:15',
    'page /index.html: uncaught: Script error. at http://127.0.0.1:1/assets/index-a.js:4:15',
  ]);
});

test('once log.ts listens a thrown error is not reported twice, a missing file still is', () => {
  const p = load('index.html');
  p.win['__LOG_LIVE__'] = true;
  p.fire('error', thrown(p.win, new Error('log.ts has this one')));
  p.fire('error', sheet('http://127.0.0.1:1/assets/index-a.css'));
  p.fire('load');
  assert.deepEqual(p.messages(), ['page /index.html: http://127.0.0.1:1/assets/index-a.css did not load']);
});

test('a healthy page posts nothing, and a picture that does not load is not its business', async () => {
  const p = load('index.html');
  p.fire('error', { target: { tagName: 'IMG', src: 'http://127.0.0.1:1/api/fs/media?ticket=T' } });
  p.fire('load');
  await drainMicrotasks(5);
  assert.deepEqual(p.sent, []);
});

test('no shape of address lets a token or ticket through, in the check nor in the logger', () => {
  const shapes = [
    '/ws/presence?token=SECRET',
    'WS://127.0.0.1:1/ws?token=SECRET',
    "ws://127.0.0.1:1/it's/ws?token=SECRET",
    'ws://127.0.0.1:1/a(b)/ws?token=SECRET',
    'ws://127.0.0.1:1/ws?a=(b)&token=SECRET',
    "ws://127.0.0.1:1/ws?a='b'&token=SECRET",
    'ws://127.0.0.1:1/ws?a=1:2&token=SECRET',
    'ws://127.0.0.1:1/ws?token=SECRET:SECRET(SECRET',
    '/api/fs/media?path=x&TICKET=SECRET&a=1',
    '(/ws?Token=SECRET)',
  ];
  for (const shape of shapes) {
    const text = `refused '${shape}' and more`;
    const p = load('index.html');
    p.fire('error', thrown(p.win, null, text));
    p.fire('load');
    for (const [who, line] of [['boot check', p.messages()[0] as string], ['logger', stripQueries(text)]] as const) {
      assert.ok(!line.includes('SECRET'), `${who}: ${shape} became ${line}`);
      assert.ok(line.includes('refused') && line.includes('and more'), `${who} keeps the text around it: ${line}`);
    }
  }
});
