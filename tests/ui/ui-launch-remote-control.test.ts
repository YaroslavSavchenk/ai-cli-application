/**
 * Nocturne D10 (`.claude/plans/nocturne/PLAN-D10.md`) — Remote Control when a
 * session is started: the switch in the New session dialog
 * (`web/src/ui/launch.ts`) and the choice it puts in the POST body.
 *
 * Seam: the REAL dialog on the DOM
 * double of `tests/helpers/ui-launch-dialog-fixture.ts` with the REAL
 * `ui/prefs-model.ts` store, which is what the settings panel writes.
 *
 * Why it matters: on, the conversation is also stored on Anthropic's servers,
 * so the switch must show what will happen and the body must say the same; a
 * flag in the args would outlive the setting being switched off.
 *
 * NOT claimed: the flag and the resume rules (the server's:
 * `tests/server/remote-control.test.ts`), the settings row (`ui-settings-panel-keys.test.ts`), and
 * layout or a real key press on the button (browser).
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { initBehaviour, setBehaviour } from '../../web/src/ui/prefs-model.ts';
import { mkHistoryEntry } from '../helpers/helpers.ts';
import {
  H,
  L,
  PROJ,
  byName,
  dispatch,
  launch,
  one,
  openReady,
  tool,
  type,
  userClick,
  type FakeElement,
} from '../helpers/ui-launch-dialog-fixture.ts';

const BASE = ['--model', 'claude-opus-5-6', '--permission-mode', 'manual'];

const control = (): FakeElement => byName('remoteControl');
const isOn = (): boolean => control().getAttribute('aria-checked') === 'true';
/** The last `launch:` line. */
const launchLine = (): string => H.logs.filter((l) => l.startsWith('info launch:')).at(-1) ?? '';

afterEach(() => {
  L.closeLaunchDialog();
  initBehaviour({});
});

// ---------------------------------------------------------------------------
// The switch in the dialog
// ---------------------------------------------------------------------------

test('the control is a real, named switch, and only Claude Code shows it', async () => {
  await openReady();
  userClick(tool('Claude Code'));
  assert.equal(control().tagName, 'BUTTON', 'a button: Tab, Space and Enter reach it');
  assert.equal(control().getAttribute('role'), 'switch');
  assert.equal(control().getAttribute('aria-label'), 'Remote Control');
  const help =
    'Also follow and steer this session from claude.ai and the Claude app. The conversation is then also stored on Anthropic’s servers.';
  assert.equal((control() as unknown as { title: string }).title, help, 'the dialog says what leaves the machine');
  assert.equal(control().getAttribute('aria-description'), help, 'to a screen reader too');
  assert.equal(control().rendered, true);
  assert.equal(control().disabled, false);
  for (const label of ['Codex', 'Gemini CLI', 'Grok', 'Terminal', 'Other']) {
    userClick(tool(label));
    assert.equal(control().rendered, false, `${label}: hidden`);
    assert.equal(control().disabled, true, `${label}: and disabled`);
  }
  // Start from then has the row to itself, as Model has without an effort.
  userClick(tool('Codex'));
  const row = one('start row', (n) => n.classList.contains('ns-startrow'));
  assert.equal(row.classList.contains('is-one'), true);
  userClick(tool('Claude Code'));
  assert.equal(row.classList.contains('is-one'), false);
});

test('every open starts on the setting as it is then, not on the last choice', async () => {
  await openReady();
  userClick(tool('Claude Code'));
  assert.equal(isOn(), false, 'factory: off');
  assert.equal(control().textContent, 'Off');
  userClick(control());
  assert.equal(isOn(), true);
  await openReady();
  assert.equal(isOn(), false, 'a choice by hand counts for one open');
  L.closeLaunchDialog();
  setBehaviour({ remoteControl: true }); // what the settings panel does on a click
  await openReady();
  assert.equal(isOn(), true, 'the next open reads the new value');
  assert.match(control().textContent, /On$/);
  setBehaviour({ remoteControl: false });
  await openReady();
  assert.equal(isOn(), false, 'and back');
});

test('a choice by hand holds across another tool, another project and back', async () => {
  const other = { ...PROJ, id: 'p2', name: 'other' };
  for (const setting of [false, true]) {
    initBehaviour({ remoteControl: setting });
    await openReady({ projects: [PROJ, other] });
    userClick(tool('Claude Code'));
    userClick(control());
    for (const label of ['Codex', 'Terminal', 'Claude Code']) userClick(tool(label));
    assert.equal(isOn(), !setting, `setting ${setting}: after the tools`);
    byName('project').value = other.id;
    dispatch(byName('project'), 'change');
    assert.equal(isOn(), !setting, `setting ${setting}: after the project`);
  }
});

test('the POST says what the switch shows, on and off, whatever the setting; the args never do', async () => {
  for (const setting of [false, true]) {
    for (const flip of [false, true]) {
      const on = setting !== flip;
      const what = `setting ${setting}, flipped ${flip}`;
      initBehaviour({ remoteControl: setting });
      await openReady();
      userClick(tool('Claude Code'));
      if (flip) userClick(control());
      const post = await launch();
      assert.equal(post?.remoteControl, on, what);
      assert.deepEqual(post?.args, BASE, `${what}: the argv is the one from before D10`);
      assert.match(launchLine(), new RegExp(` remoteControl=${on ? 'on' : 'off'}$`), what);
    }
  }
});

test('every other kind sends no choice and logs none, also after the switch was used', async () => {
  for (const flip of [false, true]) {
    for (const label of ['Codex', 'Gemini CLI', 'Grok', 'Terminal', 'Other']) {
      initBehaviour({ remoteControl: true });
      await openReady();
      userClick(tool('Claude Code'));
      if (flip) userClick(control());
      userClick(tool(label));
      // A typed Claude Code command too: it starts as typed (rule 5).
      if (label === 'Other') type(byName('command'), 'claude --continue');
      const post = await launch();
      assert.ok(post !== null, label);
      assert.equal('remoteControl' in post, false, label);
      assert.equal(launchLine().includes('remoteControl'), false, label);
    }
  }
});

// ---------------------------------------------------------------------------
// Start from: a conversation brings its own choice (rule 6)
// ---------------------------------------------------------------------------

const P2 = { ...PROJ, id: 'p2', name: 'other' };
const HISTORY = [
  { ...mkHistoryEntry('c-on'), projectId: PROJ.id, remoteControl: true },
  { ...mkHistoryEntry('c-off'), projectId: PROJ.id, remoteControl: false },
  { ...mkHistoryEntry('c-none'), projectId: PROJ.id },
];

/** Choose an option the way a user does: the value, then the change event. */
function choose(name: string, value: string): void {
  byName(name).value = value;
  assert.equal(byName(name).value, value, `[name=${name}] offers ${value}`);
  dispatch(byName(name), 'change');
}

/** The dialog on Claude Code, on the first project, with the three conversations above. */
async function openWithHistory(setting: boolean): Promise<void> {
  initBehaviour({ remoteControl: setting });
  await openReady({ projects: [PROJ, P2], history: HISTORY, projectId: PROJ.id });
}

test('a picked conversation shows its own choice, else the setting; fresh and last show the setting', async () => {
  for (const setting of [false, true]) {
    await openWithHistory(setting);
    for (const [start, want] of [
      ['c-on', true],
      ['fresh', setting],
      ['c-off', false],
      ['continue', setting],
      ['c-on', true],
      ['c-none', setting],
      ['c-off', false],
    ] as const) {
      choose('start', start);
      assert.equal(isOn(), want, `setting ${setting}, ${start}`);
    }
    const post = await launch();
    assert.equal(post?.remoteControl, false, 'what the switch shows is what is sent');
    assert.deepEqual(post?.args, [...BASE, '--resume', 'c-off']);
  }
});

test('a change by hand beats every later pick, until the dialog closes', async () => {
  for (const setting of [false, true]) {
    await openWithHistory(setting);
    userClick(control());
    for (const start of ['c-on', 'c-off', 'c-none', 'fresh', 'continue']) {
      choose('start', start);
      assert.equal(isOn(), !setting, `setting ${setting}, ${start}`);
    }
    await openWithHistory(setting);
    assert.equal(isOn(), setting, 'the next open is on the setting');
    choose('start', setting ? 'c-off' : 'c-on');
    assert.equal(isOn(), !setting, 'and follows a pick again');
  }
});

test('a project change that drops the picked conversation takes its choice along', async () => {
  await openWithHistory(false);
  choose('start', 'c-on');
  assert.equal(isOn(), true);
  choose('project', P2.id);
  assert.equal(byName('start').value, 'fresh', 'the conversation is not in this project');
  assert.equal(isOn(), false, 'back on the setting');
});

test('another tool and back keeps the picked conversation and its choice', async () => {
  await openWithHistory(false);
  choose('start', 'c-on');
  for (const label of ['Codex', 'Terminal', 'Claude Code']) userClick(tool(label));
  assert.equal(byName('start').value, 'c-on');
  assert.equal(isOn(), true);
});

test('an open that follows a picked conversation starts on the setting again', async () => {
  await openWithHistory(false);
  choose('start', 'c-on');
  await openWithHistory(false);
  assert.equal(byName('start').value, 'fresh');
  assert.equal(isOn(), false);
});
