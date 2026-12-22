/**
 * What the native host writes to `host.log` about its own failures and its
 * start (Q20, `.claude/plans/PLAN-QUALITY.md`): a dead WebView2 process of the
 * APP window, a page load that failed, an exception nobody caught, and the
 * three times of a start. `launcher/host/AiSessionManagerHost.cs`.
 *
 * How: a source read, the idiom of `tests/release/host-instance.test.ts` — the
 * C# host cannot run here. All of it was caused for real in DEV on Windows
 * when it was written (killed browser / renderer / GPU processes, a dead port,
 * a throwing timer and thread); these pins keep it wired.
 *
 * Why it matters: the window has no console. Without these lines a white or
 * vanished window leaves nothing to read — and an exception's MESSAGE in one of
 * them is a user path in a file people attach to an issue.
 *
 * NOT claimed: that WebView2 raises these events, or the durations.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSource, readSources } from '../helpers/helpers.ts';
import { HOST_SOURCES, csharpMember, logArguments } from '../helpers/host-sources.ts';

const FILE = 'AiSessionManagerHost.cs';
const cs = readSource('launcher', 'host', FILE);
const all = readSources(...HOST_SOURCES);
const member = (signature: string): string => csharpMember(cs, signature, FILE);

test('host.log: a line has milliseconds and a level', () => {
  const log = member('private static void Log(string level, string message)');
  assert.ok(log.includes(`"yyyy-MM-dd'T'HH:mm:ss.fff'Z'"`), log);
  assert.ok(log.includes('stamp + " [" + level + "] " + message + Environment.NewLine'), log);
  assert.ok(member('private static void Log(string message)').includes('Log(Info, message);'));
});

test('host.log: no line of any part carries an exception message, a stack text or the URL argument', () => {
  const args = logArguments(all);
  assert.ok(args.length >= 60, `expected the host's Log calls, found ${args.length}`);
  for (const arg of args) {
    const code = arg.replace(/"(?:[^"\\]|\\.)*"/g, '""');
    assert.doesNotMatch(code, /\.Message\b|\.StackTrace\b|\bargs\b|\+ ex\b(?!\.)|AbsoluteUri|\be\.Uri\b/, `Log(${arg})`);
  }
  const text = member('private static string ErrorText(');
  assert.ok(text.includes('GetType().Name') && text.includes('HResult'), text);
  assert.doesNotMatch(text + member('private static string ErrorPlace('), /\.Message\b|\.StackTrace\b|GetFileName/);
});

test('host.log: a dead WebView2 process of the app window is logged, and only logged', () => {
  assert.ok(member('private static bool LockDown(').includes('core.ProcessFailed += WebView_ProcessFailed;'));
  const failed = member('private static void WebView_ProcessFailed(');
  for (const part of ['e.ProcessFailedKind.ToString()', 'e.Reason', 'e.ExitCode', 'Log(level, "app window: WebView2 process failed (']) {
    assert.ok(failed.includes(part), `${part}: ${failed}`);
  }
  // Reloading the app by itself is an open decision (Q20).
  assert.doesNotMatch(failed, /Reload|Navigate|Exit\(/);
});

test('host: a window whose lock-down throws says so and exits, instead of running half locked down', () => {
  // Every setting and handler inside the one try; any throw answers false.
  const lock = member('private static bool LockDown(');
  assert.match(lock, /^private static bool LockDown\(CoreWebView2 core\) \{ try \{ core\.Settings\..* return true; \} catch \(Exception ex\) \{ Log\(Error, .*return false; \} \}$/);
  const init = member('private static void WebView_InitCompleted(');
  assert.ok(init.includes('if (!LockDown(wv.CoreWebView2)) { _exitCode = 3; Application.Exit(); return; } ScheduleMascotOverlay();'), init);
  assert.doesNotMatch(init, /\.Settings\.|Requested \+=|WebMessageReceived \+=/, 'a part of the lock-down outside LockDown');
});

test('host.log: a page load that failed is logged with its status', () => {
  const done = member('private static void WebView_NavigationCompleted(');
  const refused = done.slice(done.indexOf('!e.IsSuccess'), done.indexOf('return;'));
  assert.match(refused, /Log\(Warn, "page load failed: " \+ e\.WebErrorStatus/);
});

test('host.log: an exception nobody caught is logged; the window survives one from its own thread', () => {
  const main = member('private static int Main(');
  const hooked = main.indexOf('LogUnhandledExceptions();');
  assert.ok(hooked !== -1 && hooked < main.indexOf('BuildForm('), 'hooked before a window exists');
  assert.ok(main.indexOf('_logFile = ') < hooked, 'and after the log file is known');
  const hook = member('private static void LogUnhandledExceptions(');
  assert.ok(hook.includes('AppDomain.CurrentDomain.UnhandledException += AppDomain_UnhandledException;'), hook);
  assert.ok(hook.includes('SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException)'), hook);
  assert.ok(hook.includes('Application.ThreadException += UiThread_Exception;'), hook);
  // Closing the window ends the user's sessions: only a window that never came
  // up exits, so launch.ps1 goes on to Edge at once.
  const ui = member('private static void UiThread_Exception(');
  assert.match(ui, /LogUiException\(.*if \(!_sentinelWritten && !_firstPageTimed\) \{ _exitCode = 3; Application\.Exit\(\); \} \}$/);
  // The line of a dying process never falls under the cap on repeated ones.
  const domain = member('private static void AppDomain_UnhandledException(');
  assert.ok(domain.includes('Log(Error,') && !domain.includes('LogUiException'), domain);
});

test('host.log: the start is timed three times - window, WebView2, first page', () => {
  assert.ok(cs.includes('form.Shown += Form_Shown;'));
  assert.ok(member('private static void Form_Shown(').includes('LogTiming("window shown");'));
  assert.ok(member('private static void WebView_InitCompleted(').includes('LogTiming("WebView2 ready");'));
  assert.match(
    member('private static void WebView_NavigationCompleted('),
    /if \(!_firstPageTimed\) \{ _firstPageTimed = true; LogTiming\("first page loaded"\); \}/,
  );
});
