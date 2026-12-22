/**
 * `launcher.log` — what a launch did and what went wrong with it (Q20,
 * `.claude/plans/PLAN-QUALITY.md`) — and the launcher's wait for the backend
 * (Q21 P1): `Write-AiSmLauncherLog` / `ConvertTo-AiSmLogText` in
 * `launcher/config-common.ps1`, their callers and `Wait-ForHealthy` in
 * `launcher/launch.ps1`.
 *
 * How: the real functions, and a real `launch.ps1` that fails at its allow-list
 * (so before any `wsl.exe` call), through `powershell.exe` interop; skipped
 * where there is none (CI). "Every way out of the native host tier says why"
 * is a source read, because taking those ways needs a window.
 *
 * Why it matters: the silent launcher has no console. A failure that is not in
 * this file is gone once its box is closed; a user path that IS in it leaks
 * when the user shares the file; and a log write that throws would cost the
 * launch it was meant to describe.
 *
 * Safety: every `launch.ps1` run here has its log folder and its data dir
 * pointed into a temp folder (`AI_SM_LAUNCHER_LOG_DIR`, `AI_SM_DATA_DIR`, set
 * inside the PowerShell process itself) and opens no window.
 *
 * NOT claimed: the step lines of a launch that succeeds, or its durations
 * (measured by hand in DEV, the Q21 numbers).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exists, makeTempDir, projectRoot, readSource, removeTempDir } from '../helpers/helpers.ts';
import { rawMember } from '../helpers/host-sources.ts';
import { powershell, run, skip, toWindowsPath } from '../helpers/launcher-config-fixture.ts';

const launch = readSource('launcher', 'launch.ps1');
const LINE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[(info|warn|error)\] \S.*$/;

/** Runs `body` as a script with config-common.ps1 loaded; `$dir` is `dir` as Windows sees it. */
async function runPs(dir: string, body: string): Promise<string> {
  const script = join(dir, 'case.ps1');
  await writeFile(script, `$ErrorActionPreference = 'Stop'\n. $args[0]\n$dir = $args[1]\n${body}\n`, 'ascii');
  const res = await run(powershell!, [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    await toWindowsPath(script),
    await toWindowsPath(join(projectRoot, 'launcher', 'config-common.ps1')),
    await toWindowsPath(dir),
  ]);
  assert.equal(res.code, 0, res.out);
  return res.stdout;
}

test('a log text carries no URL and no user path, and keeps the reason', { skip }, async () => {
  const cases: Array<[string, string]> = [
    ["Check the logs inside 'Ubuntu': ~/.ai-sm/server.log and ~/.ai-sm/backend-stderr.log",
      "Check the logs inside 'Ubuntu': <data dir>/server.log and <data dir>/backend-stderr.log"],
    // The launcher's own folders keep what follows them ...
    ['\\\\wsl.localhost\\Ubuntu\\home\\jo\\app\\launcher\\launcher-config.json is not valid JSON', '<launcher>\\launcher-config.json is not valid JSON'],
    ['cd failed at /home/jo/app inside Ubuntu.', 'cd failed at <app> inside Ubuntu.'],
    // ... but a folder whose name only starts the same is not one of them.
    ['cd failed at /home/jo/app-acme/x inside Ubuntu.', 'cd failed at <path>'],
    // Any other path takes the rest of its line.
    ['C:\\Users\\Jo Smith\\Clients\\Acme\\x.exe is gone', '<path>'],
    ['could not run D:\\Work (Acme)\\secret\\x.exe today', 'could not run <path>'],
    ["D:\\O'Brien\\secret\\x.exe", '<path>'],
    ['C:/Users/Jo Smith/Acme/x', '<path>'],
    ['copy (\\\\wsl.localhost\\Ubuntu\\home\\jo\\app two) failed', 'copy (<path>'],
    ['cannot cd to /home/jo smith/acme', 'cannot cd to <path>'],
    ['cannot cd to ~jo/acme', 'cannot cd to <path>'],
    // A quoted one ends at its closing quote, when no more path follows.
    ["Access to the path 'D:\\My Files\\secret.txt' is denied.", "Access to the path '<path>' is denied."],
    ["Access to the path 'D:\\O'Brien' files\\secret.txt' is denied.", "Access to the path '<path>' is denied."],
    ["the file 'D:\\O' Brien\\secret\\x.exe is gone", "the file '<path>"],
    ["'D:\\a' could not replace 'E:\\b c'", "'<path>'"],
    // URLs, with and without a scheme.
    ['opened http://127.0.0.1:4000/?token=SECRET now', 'opened <url> now'],
    ['refused by 127.0.0.1:4000/ws?token=SECRET now', 'refused by <url> now'],
    ['refused by localhost:4000 and [::1]:4000/ws', 'refused by <url> and <url>'],
    ['refused by example.com:4000/ws?token=SECRET', 'refused by <url>'],
    ['refused by example.com/ws?token=SECRET', 'refused by <url>'],
    ['file:///home/jo smith/x', '<url>'],
    // Characters that break or reorder a line, or hide a path from the rules.
    ['a\u009bb\u0085c\u2028d\u2029e\tf', 'a b c d e f'],
    ['a\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u200e\u200fb', 'ab'],
    ['C:\u200e\\Users\\jo and /\u202ehome/jo', '<path>'],
    ['C:\u0085\\Users\\jo', 'C: <path>'],
    ['first line\nadvice with /home/jo', 'first line'],
    ['repo not found / cd failed and/or missing, Node >= 24 (exit 12).', 'repo not found / cd failed and/or missing, Node >= 24 (exit 12).'],
  ];
  const dir = await makeTempDir('ai-sm-llog-');
  try {
    await writeFile(join(dir, 'cases.json'), JSON.stringify(cases.map(([text]) => text)));
    const out = await runPs(dir, String.raw`
$known = @(@('~/.ai-sm', '<data dir>'), @('\\wsl.localhost\Ubuntu\home\jo\app\launcher', '<launcher>'), @('/home/jo/app', '<app>'), @($null, 'x'), @('/', 'y'))
$texts = Get-Content -LiteralPath (Join-Path $dir 'cases.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$out = @($texts | ForEach-Object { ConvertTo-AiSmLogText -Text $_ -Known $known })
$out += ConvertTo-AiSmLogText -Text ('a' * 900)
[Console]::Out.Write((ConvertTo-Json -InputObject $out -Compress))`);
    const seen = JSON.parse(out) as string[];
    assert.equal(seen.length, cases.length + 1);
    cases.forEach(([text, want], i) => assert.equal(seen[i], want, text));
    assert.ok(seen.at(-1)!.length < 450, 'a line has a length cap');
  } finally {
    await removeTempDir(dir);
  }
});

test('the log makes its folder, keeps one older generation over 1 MB, and never throws', { skip }, async () => {
  const dir = await makeTempDir('ai-sm-llog-');
  try {
    await mkdir(join(dir, 'full'));
    await writeFile(join(dir, 'full', 'launcher.log'), 'x'.repeat(1024 * 1024 + 1));
    await writeFile(join(dir, 'full', 'launcher.log.1'), 'an older one');
    await writeFile(join(dir, 'a-file'), '');
    const out = await runPs(dir, String.raw`
Write-AiSmLauncherLog -Dir (Join-Path $dir 'new\sub') -Level 'info' -Text 'one'
Write-AiSmLauncherLog -Dir (Join-Path $dir 'new\sub') -Level 'warn' -Text 'two'
Write-AiSmLauncherLog -Dir (Join-Path $dir 'full') -Level 'error' -Text 'after the cap'
Write-AiSmLauncherLog -Dir (Join-Path $dir 'a-file') -Level 'info' -Text 'nowhere to go'
Write-AiSmLauncherLog -Dir 'Q:\no\such\drive' -Level 'info' -Text 'nowhere to go'
Write-AiSmLauncherLog -Dir '' -Level 'info' -Text 'nowhere to go'
[Console]::Out.Write('still here')`);
    assert.equal(out, 'still here', 'an impossible folder costs the line, nothing else');
    const lines = (await readFile(join(dir, 'new', 'sub', 'launcher.log'), 'utf8')).trimEnd().split('\r\n');
    assert.deepEqual(lines.map((l) => l.slice(25)), ['[info] one', '[warn] two']);
    for (const line of lines) assert.match(line, LINE);
    assert.match(await readFile(join(dir, 'full', 'launcher.log'), 'utf8'), /^\S+ \[error\] after the cap\r\n$/);
    assert.equal((await readFile(join(dir, 'full', 'launcher.log.1'), 'utf8')).length, 1024 * 1024 + 1);
    assert.deepEqual((await readdir(join(dir, 'full'))).sort(), ['launcher.log', 'launcher.log.1']);
  } finally {
    await removeTempDir(dir);
  }
});

test('the log stays capped when launcher.log.1 cannot be replaced', { skip }, async () => {
  const dir = await makeTempDir('ai-sm-llog-');
  try {
    // In %TEMP%, on a real drive: the WSL share does not honour the read-only
    // attribute. Written, read back and removed by the script itself.
    const out = await runPs(dir, String.raw`
$real = Join-Path $env:TEMP ('ai-sm-llog-' + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $real)
$log = Join-Path $real 'launcher.log'; $old = Join-Path $real 'launcher.log.1'
try {
    [System.IO.File]::WriteAllText($log, 'x' * (1MB + 1))
    [System.IO.File]::WriteAllText($old, 'an older one')
    (Get-Item -LiteralPath $old).IsReadOnly = $true
    Write-AiSmLauncherLog -Dir $real -Level 'info' -Text 'after the cap'
    $text = [System.IO.File]::ReadAllText($log)
    [Console]::Out.Write("$($text.Length)|$($text.Substring(0, [Math]::Min(80, $text.Length)).Trim())|" + [System.IO.File]::ReadAllText($old))
} finally {
    (Get-Item -LiteralPath $old).IsReadOnly = $false
    Remove-Item -LiteralPath $real -Recurse -Force
}`);
    const [length, line, older] = out.split('|');
    assert.match(line!, LINE);
    assert.ok(line!.endsWith('[info] after the cap') && Number(length) < 100, `emptied, then this line: ${length} characters`);
    assert.equal(older, 'an older one');
  } finally {
    await removeTempDir(dir);
  }
});

test('a silent launch that fails writes its reason before the box; -Status writes nothing', { skip }, async () => {
  const root = await makeTempDir('ai-sm-llog-');
  try {
    // A space in the path: the launcher derives it and refuses it.
    const launcherDir = join(root, 'spaced repo', 'launcher');
    await mkdir(launcherDir, { recursive: true });
    for (const name of ['launch.ps1', 'config-common.ps1']) {
      await copyFile(join(projectRoot, 'launcher', name), join(launcherDir, name));
    }
    const start = async (logDir: string, mode: string) =>
      run(powershell!, [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        `$env:AI_SM_LAUNCHER_LOG_DIR='${await toWindowsPath(root)}\\${logDir}'; $env:AI_SM_DATA_DIR='${root}/no-data'; ` +
          `$env:AI_SM_MSGBOX_TEST='1'; & '${await toWindowsPath(join(launcherDir, 'launch.ps1'))}' ${mode}; exit $LASTEXITCODE`,
      ]);

    const failed = await start('silent', '-Silent -NoBrowser');
    assert.equal(failed.code, 1, failed.out);
    assert.match(failed.out, /MSGBOX-SUPPRESSED/, 'the user still gets the box');
    const text = await readFile(join(root, 'silent', 'launcher.log'), 'utf8');
    const lines = text.trimEnd().split('\r\n');
    assert.equal(lines.length, 2, text);
    for (const line of lines) assert.match(line, LINE);
    assert.match(lines[0]!, /\[info\] silent launch started \(ai-session-manager-dev\); PowerShell took \d+ ms to start$/);
    assert.match(lines[1]!, /\[error\] failed after \d+ ms: RepoPath must be an absolute Linux path .*, got: <app>$/);
    assert.ok(!text.includes('spaced repo') && !text.includes(root), `a path reached the log: ${text}`);

    const status = await start('status', '-Status');
    assert.equal(status.code, 1, status.out);
    assert.equal(await exists(join(root, 'status')), false, '-Status only reads');
  } finally {
    await removeTempDir(root);
  }
});

test('every way out of the native host tier, and every box, writes its reason', () => {
  const open = rawMember(launch, 'function Open-NativeHost(');
  const exits = open.split('return $false').slice(0, -1);
  assert.ok(exits.length >= 5, `expected the fall-throughs, found ${exits.length}`);
  exits.forEach((before, i) => {
    assert.match(before.slice(-700), /Write-LaunchWarning /, `fall-through ${i + 1} gives no reason`);
  });
  assert.doesNotMatch(open, /Write-Host [^\n]*fallback/, 'a reason only the console sees');

  const fail = rawMember(launch, 'function Fail(');
  const logged = fail.indexOf("Write-LaunchLog 'error'");
  assert.ok(logged !== -1 && logged < fail.indexOf('Show-ErrorBox'), 'Fail logs, and before the box waits for the user');
  assert.match(rawMember(launch, 'function Show-WarningBox('), /Write-LaunchLog 'warn'/);
  assert.match(rawMember(launch, 'function Write-LaunchWarning('), /Write-LaunchLog 'warn'/);
  assert.match(launch, /^trap \{[\s\S]*?^\s+Fail "/m, 'an unexpected error is a failed launch, not a silent one');
  // The sentence a user gets when the backend does not come up names both files.
  assert.match(launch, /Fail "Backend did not become healthy [^\n]*\$DataDir\/server\.log and \$DataDir\/backend-stderr\.log"/);
});

test('the wait for the backend polls several times a second and does not hang on a dead port', { skip }, async () => {
  const dir = await makeTempDir('ai-sm-llog-');
  try {
    const poll = /^\$HealthPollMs = \d+$/m.exec(launch);
    assert.ok(poll, 'no $HealthPollMs');
    // The runtime info names a port nobody listens on for four polls (what a
    // crash leaves behind), then a real listener. Windows takes ~2 s to refuse
    // ONE connect to such a port, so four of those alone would be over 8 s.
    const out = await runPs(dir, `
${poll[0]}
${rawMember(launch, 'function Start-PortConnect(')}
${rawMember(launch, 'function Test-PortOpen(')}
${rawMember(launch, 'function Wait-ForHealthy(')}
$script:reads = 0
$listener = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, 0)
$listener.Start(); $live = $listener.LocalEndpoint.Port
$gone = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, 0)
$gone.Start(); $dead = $gone.LocalEndpoint.Port; $gone.Stop()
function Read-RuntimeInfo { $script:reads++; [pscustomobject]@{ Port = $(if ($script:reads -le 4) { $dead } else { $live }) } }
function Test-Health([int]$Port) { return ($Port -eq $live) }
function Write-LaunchStep([string]$Step, $Clock, [string]$Outcome) { $script:said = $Outcome }
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$info = Wait-ForHealthy -TimeoutSec 60
$ms = $sw.ElapsedMilliseconds
$listener.Stop()
[Console]::Out.Write("|$($info.Port -eq $live)|$script:said|$ms")`);
    const [, found, said, ms] = out.split('|');
    assert.equal(found, 'True', out);
    assert.equal(said, 'healthy after 5 polls');
    // About 500 ms here. One poll a second (what it was) needs over 4 s.
    assert.ok(Number(ms) < 3000, `five polls took ${ms} ms`);
  } finally {
    await removeTempDir(dir);
  }
});

test('a machine whose local connects are slow, or never answer, does not wait out a long gate', { skip }, async () => {
  const dir = await makeTempDir('ai-sm-llog-');
  try {
    // An antivirus or firewall in the way: every connect takes 200 ms, four
    // times what one poll waits. Then connects that never end at all, while
    // the health request (which has its own 3 s) works.
    const out = await runPs(dir, `
${/^\$HealthPollMs = \d+$/m.exec(launch)![0]}
${rawMember(launch, 'function Test-PortOpen(')}
${rawMember(launch, 'function Wait-ForHealthy(')}
$script:closed = 0; $script:opened = 0
function Start-PortConnect([int]$Port) {
    $script:opened++
    $client = [pscustomobject]@{}
    $client | Add-Member -MemberType ScriptMethod -Name Close -Value { $script:closed++ }
    [pscustomobject]@{ Client = $client; Task = [System.Threading.Tasks.Task]::Delay($script:connectMs) }
}
function Read-RuntimeInfo { [pscustomobject]@{ Port = 4000 } }
function Test-Health([int]$Port) { return ($Port -eq 4000) }
function Write-LaunchStep { }
$times = foreach ($script:connectMs in 200, 600000) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    [void](Wait-ForHealthy -TimeoutSec 60)
    $sw.ElapsedMilliseconds
}
[Console]::Out.Write("|$($times -join '|')|$($script:opened - $script:closed)")`);
    const [, slow, never, left] = out.split('|');
    assert.ok(Number(slow) < 1500, `connects of 200 ms: ${slow} ms, so the gate waited instead of the connect`);
    assert.ok(Number(never) > 2500 && Number(never) < 6000, `connects that never end: ${never} ms, about 3 s expected`);
    assert.equal(left, '0', 'every connect is closed again');
  } finally {
    await removeTempDir(dir);
  }
});
