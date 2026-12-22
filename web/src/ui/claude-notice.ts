/**
 * The card about Claude Code — the DOM half (Nocturne D6,
 * `.claude/plans/nocturne/PLAN-D6.md`; the install and the wait: Quality Q18,
 * `.claude/plans/quality/PLAN-Q18.md`). What it says and offers in each state
 * is `claudeCard` in `./claude-notice-model.ts`; this file paints that one
 * answer and carries out the four acts.
 *
 * WHERE AND HOW IT LOOKS. The update toast's slot and card (`./update.ts`
 * builds the `ut-stack` and hands it here), under the update toast when both
 * show. The one attention mark is the 2px left rule: danger for a Claude Code
 * older than the app needs, attention for the rest. While something runs the
 * restart dialog's spinner stands before the title.
 *
 * ONE CARD, also for the launches that wait: `Start now` and `Cancel` act on
 * all of them (`./session-start.ts`), and the message that explains the wait
 * is the message about the install itself.
 *
 * HIDING. "Too old" is hidden per version in `UiPrefs.claudeNoticeHidden`, so
 * it holds across a restart (D6 decision 19), and an early exit brings it
 * back: `./panes.ts` calls `noteEarlyExit`. The other messages are hidden for
 * this page until there is a different one; the next start checks anyway.
 */
import type { ClaudeStatus } from '../../../shared/protocol-runtime.ts';
import { isClaudeCommand, type UiPrefs } from '../../../shared/protocol.ts';
import * as api from '../api.ts';
import { formatError, log } from '../log.ts';
import * as st from '../state.ts';
import { el, button } from './util.ts';
import { installClaude } from './claude-install.ts';
import {
  claudeCard,
  clearsHiddenOnEarlyExit,
  earlyExitIsNew,
  installDone,
  type CardFacts,
  type ClaudeCard,
} from './claude-notice-model.ts';
import { cancelWaiting, onWaitingChange, startWaitingNow, waitingSessions } from './session-start.ts';

/** How long "is installed" stays: long enough to read two lines. */
const DONE_MS = 8_000;

interface NoticeCtl {
  earlyExit(): void;
}

let ctl: NoticeCtl | null = null;

/** When this page loaded: an exit of a session created before it is a replay. */
const PAGE_LOADED_AT = performance.timeOrigin;
/** Sessions whose early exit was already counted, so a re-attach never counts it twice. */
const counted = new Set<string>();

/**
 * A Claude launch died right after it started (`ExitMessage.early`): bring
 * the "too old" notice back if the user had hidden it. Only a death this page
 * saw happen is new evidence: every attach (a reload, a reconnect) replays the
 * exit of a session that died before, and that is not (decision 19). A no-op
 * before `initClaudeNotice`.
 */
export function noteEarlyExit(sessionId: string, createdAt: string): void {
  if (counted.has(sessionId) || !earlyExitIsNew(Date.parse(createdAt), PAGE_LOADED_AT)) return;
  counted.add(sessionId);
  ctl?.earlyExit();
}

/**
 * Build the card into the toast stack. `prefs` is the boot bag (its hidden
 * version seeds the dismissal); `refocus` puts the keyboard back on the
 * focused pane once the button it was on goes away.
 */
export function initClaudeNotice(stack: HTMLElement, prefs: UiPrefs | undefined, refocus: () => void): void {
  /** The version the user hid. Owned here; the server keeps the durable copy. */
  let hidden: string | undefined = typeof prefs?.claudeNoticeHidden === 'string' ? prefs.claudeNoticeHidden : undefined;
  /** The key of the message × or `Later` put away on this page. */
  let dismissed: string | null = null;
  let done: CardFacts['done'] = null;
  /** The last answer, to see an install end. */
  let last: ClaudeStatus | null = null;
  /** `Install` could not be asked for; said until the message changes. */
  let notStarted = '';
  let shown: ClaudeCard | null = null;
  let painted = '';

  const card = el('div', 'ut-toast');
  card.hidden = true;
  card.setAttribute('role', 'status');
  card.setAttribute('aria-live', 'polite');
  const spin = el('span', 'ut-spin');
  spin.setAttribute('aria-hidden', 'true');
  const title = el('span', 'ut-title');
  const x = button('ut-x', '×', () => act('hide'));
  x.setAttribute('aria-label', 'hide');
  const hd = el('div', 'ut-hd');
  hd.append(spin, title, x);
  const body = el('div', 'ut-body');
  const reason = el('div', 'ut-reason');
  const actions = el('div', 'ut-actions');
  const quietBtn = button('btn-quiet', '', () => act(shown?.quiet?.act));
  const goBtn = button('btn-accent', '', () => act(shown?.go?.act));
  actions.append(quietBtn, goBtn);
  card.append(hd, body, reason, actions);
  stack.append(card);

  function current(): ClaudeCard | null {
    return claudeCard(st.state.claude, { waiting: waitingSessions(), hidden, done });
  }

  function render(): void {
    const next = current();
    if (next !== null && next.key !== shown?.key) {
      notStarted = '';
      if (next.key !== dismissed) log.info(`claude notice shown: ${next.kind}`);
    }
    if (next !== null && next.key !== dismissed) dismissed = null;
    // A message put away comes back for a launch that waits on it.
    shown = next !== null && next.closable && next.key === dismissed ? null : next;
    const sig = JSON.stringify([shown, notStarted]);
    if (sig === painted) return;
    painted = sig;
    const held = card.contains(document.activeElement);
    // Reveal BEFORE the text: a `role="status"` node filled while it is
    // hidden is a change no screen reader announces.
    card.hidden = shown === null;
    if (shown !== null) paint(shown);
    // The keyboard never stays on a button that just went away.
    const active = document.activeElement;
    if (held && (!card.contains(active) || active?.closest('[hidden]') !== null)) refocus();
  }

  function paint(c: ClaudeCard): void {
    card.className = c.danger ? 'ut-toast is-danger' : 'ut-toast';
    spin.hidden = !c.busy;
    title.textContent = c.title;
    x.hidden = !c.closable;
    body.textContent = c.body;
    body.hidden = c.body === '';
    const why = notStarted === '' ? c.reason : notStarted;
    reason.textContent = why;
    reason.hidden = why === '';
    quietBtn.textContent = c.quiet?.label ?? '';
    quietBtn.hidden = c.quiet === null;
    goBtn.textContent = c.go?.label ?? '';
    goBtn.hidden = c.go === null;
    actions.hidden = c.quiet === null && c.go === null;
  }

  function act(what: 'hide' | 'cancel' | 'install' | 'start' | undefined): void {
    if (what === undefined) return;
    if (what === 'hide') hide();
    else if (what === 'cancel') cancelWaiting();
    else if (what === 'start') startWaitingNow();
    else {
      void installClaude().then((failed) => {
        notStarted = failed ?? '';
        render();
      });
    }
    refocus();
  }

  function hide(): void {
    if (shown === null) return;
    log.info(`claude notice hidden: ${shown.kind}`);
    const version = st.state.claude?.version ?? null;
    if (shown.kind === 'done') done = null;
    else if (shown.kind === 'older' && version !== null) {
      hidden = version;
      // The same offer without the warning would be the same card again.
      dismissed = current()?.key ?? null;
      api.updatePrefs({ claudeNoticeHidden: hidden }).catch((err: unknown) => {
        // Hidden for this page either way; the next start shows it again.
        log.warn(`claude notice: the hide was not saved: ${formatError(err)}`);
      });
    } else dismissed = shown.key;
    render();
  }

  function earlyExit(): void {
    if (!clearsHiddenOnEarlyExit(st.state.claude, hidden)) return;
    log.info(`claude notice: a launch died early, showing it again (was hidden for ${hidden ?? ''})`);
    hidden = undefined;
    render();
    api.updatePrefs({}, ['claudeNoticeHidden']).catch((err: unknown) => {
      log.warn(`claude notice: the unhide was not saved: ${formatError(err)}`);
    });
  }

  /** A new answer: did an install just end, and is there something to confirm? */
  function answered(): void {
    const now = st.state.claude;
    if (now === last) return;
    const version = installDone(last, now);
    last = now;
    if (version === null) return;
    const open = [...st.state.sessions.values()].some((s) => s.status === 'running' && isClaudeCommand(s.command));
    done = { version, open };
    log.info(`claude notice: ${version} is installed`);
    window.setTimeout(function clear(): void {
      // Not from under the keyboard: whoever tabbed to it closes it.
      if (card.contains(document.activeElement)) {
        window.setTimeout(clear, DONE_MS);
        return;
      }
      if (done?.version === version) done = null;
      render();
    }, DONE_MS);
  }

  ctl = { earlyExit };
  // setRuntime() notifies `conn` when `claude` changes (state-chrome.ts).
  st.subscribe((kind) => {
    if (kind !== 'conn') return;
    answered();
    render();
  });
  onWaitingChange(render);
  answered();
  render();
}
