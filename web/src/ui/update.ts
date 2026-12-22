/**
 * Update notice + backend restart — the DOM half. The rules live next door and
 * DOM-free: `./update-model.ts` (which surface is shown, and every sentence the
 * confirmation says) and `./restart-flow.ts` (the 202/409/500/timeout handshake
 * and the `/health` wait). This file paints three surfaces and owns the two
 * acts a model cannot perform — `location.reload()` and `location.href`.
 *
 * THE THREE SURFACES, and why they are where they are:
 *
 *   TOAST — bottom-right, above the tab strip. It arrives where nothing else
 *     lives, so it never covers a terminal's active area or the tab a user is
 *     reaching for; the terminal stays the hero. Its own `ut-` card (Nocturne
 *     A8) on the dialog grammar, with ONE attention mark: the left rule. The
 *     card is never amber — the hue says which KIND of news this is, the words
 *     say the news. It goes away for good on `Later`, for THIS reason.
 *
 *   PILL — the topbar, immediately after the connection dot. That cluster is
 *     already where APP-level state lives (connected/offline, GitHub); the tab
 *     strip's right end is drag territory (reorder drops, the ghost `+`) and a
 *     persistent target there would move as tabs are added and compete with a
 *     drop zone. One place, next to the other app-level readout.
 *
 *   CONFIRMATION — the `rs-` dialog (Nocturne A8) on the shared `modal-scrim`,
 *     built in the same grammar as the New session dialog and the folder
 *     picker, because it is a decision with consequences and the app has
 *     exactly one visual language for those. Its `Restart` is the accent
 *     OUTLINE, not red: red is reserved for the "No prompts" launch mode, and
 *     this action is recoverable — since Nocturne D9 P4 the sessions keep
 *     running through it, and in the rare case they cannot (the backend
 *     answers 409 `sessions-would-end`) the SAME dialog asks a second time,
 *     saying they will end, with `Restart anyway`; every ended one is in
 *     History.
 *
 * ONE BUTTON, ONE FLOW (phase E, 2026-09-09 — the user's ask: "a notification
 * and one button, like other apps"). The same three surfaces carry BOTH kinds
 * of newer version, and the only thing that changes is the verb:
 *
 *   reason `a new version is available`  →  `Update`  — the release lives
 *     online. One press runs the whole thing without a second question:
 *     download → verify → install (`./update-flow.ts`) and then, automatically,
 *     the proven same-port restart (`./restart-flow.ts`). Nothing in the first
 *     half is destructive, so the dialog may be put away for all of it; the
 *     sessions are handed to the new version when the restart half runs.
 *
 *   any other reason (`a new version is installed`, the developer-clone set)
 *     →  `Restart now` — the newer version is already on this machine.
 *
 * The precedence between the two reasons is the backend's; this file renders
 * whichever one arrives. `Restart service` on the Background service page is
 * ALWAYS the restart, whatever is pending — a maintenance verb must not turn into a
 * downloader because a release happened to be published.
 *
 * Copy rule (2026-07-25): no flags, commands or config names in any string
 * here — the server's `reason` is rendered through `reasonSentence()`, never
 * verbatim; its raw text goes to the client log line only. Phase E adds one
 * more: the release's `setupUrl`/`sumsUrl`/`size` never reach the DOM. The only
 * part of a release this file prints is its VERSION, through the model's shape
 * gate — an address is not copy, and a byte count is not a decision.
 */
import * as api from '../api.ts';
import * as st from '../state.ts';
import { log } from '../log.ts';
import { el, button, restoreFocus, trapTab } from './util.ts';
import { sessionName } from './launch-args.ts';
import { disarmUnloadGuard } from './unsaved.ts';
import {
  CONTINUE_NOTE,
  PILL_TIP_RESTARTING,
  PILL_TIP_UPDATING,
  UpdateNotice,
  confirmBody,
  fmtRunningFor,
  moreLabel,
  noticeVerb,
  reasonNote,
  reasonSentence,
  releaseSentence,
  summarizeRunning,
  updateLead,
  versionFact,
  waitingBody,
  wouldEndBody,
  type ConfirmSummary,
} from './update-model.ts';
import {
  canHideFlow,
  followUpdate,
  isBusyStatus,
  isUpdatePhase,
  parseInstallStatus,
  percentText,
  phaseOf,
  phaseText,
  runUpdate,
  type FlowPhase,
  type UpdateDeps,
  type UpdateOutcome,
  type UpdatePhase,
} from './update-flow.ts';
import { openReleasesPage } from './releases.ts';
import { claudeFact } from './claude-notice-model.ts';
import { RELAUNCH_FAILED, RESTARTING_LABEL, RESTART_LABEL, SHORTCUT_ADVICE } from './previous-exit-model.ts';
import { canRelaunch, startRelaunch } from './relaunch.ts';
import {
  MSG_LOST,
  MSG_OTHER_PORT,
  OTHER_PORT_WAIT_MS,
  loopbackUrl,
  runRestart,
} from './restart-flow.ts';

/** The exact words of every state this surface can be in. */
const COPY = {
  toastTitle: 'New version available',
  toastBody: 'The app has been updated. Restart to use the new version.',
  toastGo: 'Restart now',
  // The ONLINE state's verb (phase E): the release is not on this machine yet,
  // so the button fetches it. Its body sentence comes from the model, because
  // it names a version the backend read out of a release.
  toastGoUpdate: 'Update',
  toastLater: 'Later',
  // The pill's own word comes from the model (`pillLabel`): it changes while a
  // restart or an update runs, and that decision is DOM-free next door.
  pillTip: 'A new version is ready — restart to use it',
  pillTipUpdate: 'A new version is available — update to get it',
  // One noun for the thing being restarted: Settings calls the page
  // "Background service" and its button "Restart service", so the confirmation
  // may not call it "the backend" (PROJECT-SCOPE copy rule, 2026-07-25).
  dialogTitle: 'Restart the background service?',
  dialogTitleBusy: 'Restarting the background service',
  dialogTitleOver: 'Restart the background service',
  // A refusal is not a failure and must not be titled like one: nothing was
  // touched, so the title states the fact and the body says why.
  dialogTitleRefused: 'Nothing was restarted',
  // The same four, for the update flow. The refusal title is per HALF, not per
  // dialog: an update that installed and then met a refused restart says
  // "Nothing was restarted", because the new version really is on disk now.
  dialogTitleUpdate: 'Update the app?',
  dialogTitleUpdateBusy: 'Updating the app',
  dialogTitleUpdateOver: 'Update the app',
  dialogTitleUpdateRefused: 'Nothing was updated',
  dialogSub: 'Sessions stay open.',
  // D9 P4, decision 27: the second confirmation, when the backend says the
  // sessions cannot be kept this time. Its own title and button word, because
  // the one thing that changed is the one thing the user must not miss.
  dialogTitleWouldEnd: 'Restart and end the sessions?',
  dialogSubWouldEnd: 'Sessions end. History keeps them.',
  restartAnyway: 'Restart anyway',
  cancel: 'Cancel',
  confirm: 'Restart',
  confirmUpdate: 'Update',
  // The manual route, offered only when the app's own one failed: the same
  // opener the settings panel's `Check for updates` uses, so there is exactly
  // one address in the frontend and one sanctioned way out of the window.
  downloadSelf: 'Download it yourself',
  downloadSelfTip: 'Opens the releases page in your browser.',
  // The preflight runs while every session is still alive and usable, so the
  // dialog is not a cell: this puts it away without stopping anything.
  hide: 'Hide',
  close: 'Close',
  retry: 'Try again',
  // The truth about the first phase since the backend grew a preflight: while
  // the request is out it is checking and building, and has ended nothing yet.
  restarting: 'Preparing the new version…',
  reconnecting: 'Reconnecting…',
} as const;

/**
 * Who asked for the confirmation. It decides the verb: `settings` is the
 * maintenance `Restart service`, `settings-update` is the answered check's
 * `Update` button — an update whatever the pending notice says, because the
 * check just read the release itself — and the pill and the toast ask about
 * the reason they are showing.
 */
type ConfirmSource = 'settings' | 'settings-update' | 'pill' | 'toast';

interface UpdateCtl {
  pill: HTMLElement;
  openConfirm(source: ConfirmSource): void;
  closeConfirm(): void;
  isConfirmOpen(): boolean;
  applyRuntime(): void;
}

let ctl: UpdateCtl | null = null;

/** Open the confirmation from anywhere (settings panel, pill, toast). */
export function openRestartConfirm(source: ConfirmSource = 'settings'): void {
  ctl?.openConfirm(source);
}

/**
 * Esc handling in main.ts. During the preflight this HIDES the dialog and lets
 * the restart run on; once the handover has begun it is a no-op.
 */
export function closeRestartConfirm(): void {
  ctl?.closeConfirm();
}

export function isRestartConfirmOpen(): boolean {
  return ctl?.isConfirmOpen() ?? false;
}

/**
 * Re-read `state.update` and repaint the notice. Called after every
 * `/api/runtime` answer (boot + the 30 s poll).
 */
export function applyRuntime(): void {
  ctl?.applyRuntime();
}

/**
 * `waiting` counts the launches that still wait for Claude Code (Q18). Handed
 * in, not imported: `./session-start.ts` reaches this module already.
 */
export function initUpdate(modalHost: HTMLElement, waiting: () => number): { pill: HTMLElement; toasts: HTMLElement } {
  const notice = new UpdateNotice();

  // ---- topbar pill ---------------------------------------------------------
  const pill = button('tb-update', notice.pillLabel, () => {
    // While a restart runs the pill is the ONLY thing on screen saying so, and
    // the dialog it belongs to may be hidden: then a click brings that dialog
    // back instead of asking the question a second time.
    if (notice.pillAction === 'reveal') {
      log.info('update pill clicked: showing the running restart');
      reveal();
      return;
    }
    log.info('update pill clicked');
    openConfirm('pill');
  });
  pill.hidden = true;
  pill.title = COPY.pillTip;
  pill.setAttribute('aria-label', COPY.pillTip);
  pill.setAttribute('aria-haspopup', 'dialog');

  // ---- toast ---------------------------------------------------------------
  // The toast SLOT is a stack (D6): the Claude Code notice
  // (`./claude-notice.ts`) is appended after this toast, so when both show the
  // update comes first and the notice sits under it, one corner, one column.
  const toasts = el('div', 'ut-stack');
  const toast = el('div', 'ut-toast');
  toast.hidden = true;
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  const toastX = button('ut-x', '×', () => dismissToast());
  toastX.setAttribute('aria-label', 'dismiss');
  const toastHd = el('div', 'ut-hd');
  toastHd.append(el('span', 'ut-title', COPY.toastTitle), toastX);
  const toastReason = el('div', 'ut-reason');
  const toastBody = el('div', 'ut-body', COPY.toastBody);
  const toastActions = el('div', 'ut-actions');
  // ONE accent button whose word follows the reason: `Update` when the release
  // is still online, `Restart now` when the newer version is already here. Two
  // buttons would ask the user to know the difference; the app knows it.
  const toastGo = button('btn-accent', COPY.toastGo, () => {
    log.info(`update toast: ${notice.reason === null ? 'restart' : noticeVerb(notice.reason)} chosen`);
    openConfirm('toast');
  });
  toastActions.append(button('btn-quiet', COPY.toastLater, () => dismissToast()), toastGo);
  toast.append(toastHd, toastBody, toastReason, toastActions);
  toasts.append(toast);
  modalHost.append(toasts);

  // ---- confirmation dialog -------------------------------------------------
  // `modal-scrim` stays on the scrim: ui/keys.ts recognises an open dialog by
  // it, and it carries the flat Nocturne backdrop (never a blurred one — this
  // dialog can open on top of the settings panel, and two blurred scrims
  // stacked read as a smear rather than as depth). `rs-scrim` adds the top
  // anchor and the one layer above every other dialog.
  const scrim = el('div', 'modal-scrim rs-scrim');
  scrim.hidden = true;
  const modal = el('div', 'rs-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-label', 'restart the background service');

  // The v3 dialog header: the question, one line of consequence under it, and
  // a close control. No tile, no glyph — the New session dialog and the folder
  // picker dropped theirs in A4/A7 and this is the same grammar.
  const hd = el('header', 'rs-hd');
  const titles = el('div', 'rs-titles');
  const titleEl = el('div', 'rs-title', COPY.dialogTitle);
  const subEl = el('div', 'rs-sub', COPY.dialogSub);
  titles.append(titleEl, subEl);
  const hdX = button('rs-x', '×', () => closeConfirm());
  hdX.setAttribute('aria-label', 'cancel');
  hd.append(titles, hdX);

  const body = el('div', 'rs-body');
  // The update flow's first line — what the button is about to fetch — above
  // the sentence about what it costs. Same lead treatment, no new class.
  const leadUpdate = el('p', 'rs-lead');
  const bodyText = el('p', 'rs-lead');
  const list = el('ul', 'rs-list');
  const moreEl = el('div', 'rs-more');
  const contNote = el('div', 'rs-note');
  contNote.setAttribute('role', 'note');
  // Same note idiom, different job: this one warns about the refusal the
  // pending reason is going to produce (dependencies), so it is rendered above
  // the buttons the user is about to press.
  const depsNote = el('div', 'rs-note');
  depsNote.setAttribute('role', 'note');
  const progress = el('div', 'rs-progress');
  progress.hidden = true;
  // The phase is the news ("Downloading…" -> "Verifying…" -> "Installing…" ->
  // "Preparing the new version…" -> "Reconnecting…") and is announced politely
  // when it changes. The PERCENT beside it is not news: it moves once a second
  // for minutes, so its own span turns announcements off inside this region —
  // a screen reader hears five phases, not four hundred numbers.
  progress.setAttribute('aria-live', 'polite');
  const spinner = el('span', 'rs-spin');
  spinner.setAttribute('aria-hidden', 'true');
  const progressText = el('span', 'rs-step');
  // Focusable by script only. The busy phase hides cancel/confirm/×, so without
  // this the modal holds nothing focusable: focus would fall back to <body>
  // BEHIND an aria-modal scrim, where Tab walks the page the dialog is blocking
  // and a screen reader reads nothing at all.
  progressText.tabIndex = -1;
  const progressPct = el('span', 'rs-pct');
  progressPct.setAttribute('aria-live', 'off');
  progressPct.hidden = true;
  progress.append(spinner, progressText, progressPct);
  const failure = el('div', 'rs-fail');
  failure.hidden = true;
  failure.setAttribute('role', 'alert');
  body.append(leadUpdate, bodyText, list, moreEl, contNote, depsNote, progress, failure);

  // The Nocturne dialog footer: the quiet second choices are the shared
  // `.btn-quiet` outline, the one commitment is `.btn-accent` — the same pair
  // the New session dialog and the folder picker wear.
  const ft = el('footer', 'rs-ft');
  const cancelBtn = button('btn-quiet', COPY.cancel, () => closeConfirm());
  const confirmBtn = button('btn-accent', COPY.confirm, () => {
    void startFlow();
  });
  const closeBtn = button('btn-quiet', COPY.close, () => closeConfirm());
  closeBtn.hidden = true;
  // Only while the PREFLIGHT is out: it dismisses the dialog, never the flow.
  const hideBtn = button('btn-quiet', COPY.hide, () => closeConfirm());
  hideBtn.hidden = true;
  // Only on the REFUSED phase: after a refusal the backend is still there, so
  // trying again once the cause is fixed is a real action — unlike after a
  // failure, where there is nothing left on this origin to ask.
  const retryBtn = button('btn-accent', COPY.retry, () => {
    void startFlow();
  });
  retryBtn.hidden = true;
  // Only on a refused UPDATE: when the app could not fetch the new version, the
  // honest next move is the one a user would make anyway — get it themselves.
  // The quiet verb on the left, the loud ones on the right, exactly like the
  // settings panel's row; same opener, same single address.
  const dlBtn = button('rs-link', COPY.downloadSelf, () => {
    log.info('update refused: opening the releases page in the browser');
    openReleasesPage();
  });
  dlBtn.title = COPY.downloadSelfTip;
  dlBtn.hidden = true;
  // Only on "did not come back", and only in the WebView2 host (Quality Q17
  // P3): the backend is gone, and the host can start WSL, the backend and a
  // new window in one go (`./relaunch.ts`) — the same `Restart` as the
  // offline panel's.
  const relaunchBtn = button('btn-accent', RESTART_LABEL, () => {
    log.info('restart dialog: relaunch chosen');
    relaunchBtn.disabled = true;
    relaunchBtn.textContent = RESTARTING_LABEL;
    closeBtn.hidden = true;
    // The pressed button is disabled and Close is gone: keep the keyboard in
    // the dialog, on the line that says what happened.
    failure.tabIndex = -1;
    failure.focus();
    startRelaunch(() => {
      failure.textContent = `${RELAUNCH_FAILED} ${SHORTCUT_ADVICE}`;
      relaunchBtn.disabled = false;
      relaunchBtn.textContent = RESTART_LABEL;
      closeBtn.hidden = false;
      relaunchBtn.focus();
    });
  });
  relaunchBtn.hidden = true;
  ft.append(dlBtn, cancelBtn, el('span', 'rs-gap'), hideBtn, closeBtn, retryBtn, confirmBtn, relaunchBtn);

  modal.append(hd, body, ft);
  scrim.append(modal);
  scrim.addEventListener('mousedown', (e) => {
    if (e.target === scrim) closeConfirm();
  });
  trapTab(modal);
  modalHost.append(scrim);

  // ---- state ---------------------------------------------------------------
  /**
   * `confirm` = the question; `busy` = in flight; `refused` = the preflight said
   * no and NOTHING happened (recoverable, retryable); `over` = a terminal
   * message (the old process is gone).
   */
  type Phase = 'confirm' | 'busy' | 'refused' | 'over';
  let phase: Phase = 'confirm';
  /**
   * WHICH FLOW this dialog is asking about. `update` fetches the release and
   * then restarts; `restart` only restarts. Fixed when the dialog opens — from
   * the reason for the toast/pill, and ALWAYS `restart` for the settings
   * panel's maintenance button.
   */
  let mode: 'restart' | 'update' = 'restart';
  /**
   * Which half is running, once one is. It decides the refusal TITLE: an update
   * that installed and then met a refused restart did not fail to update.
   */
  let half: 'update' | 'restart' = 'restart';
  /**
   * D9 P4: the question on screen is the SECOND one — the backend answered
   * `sessions-would-end`, so this time pressing the button ends the sessions.
   * Set only by that answer; every fresh opening asks the first question.
   */
  let ending = false;
  let restoreTo: HTMLElement | null = null;
  let summary: ConfirmSummary = { count: 0, rows: [], more: 0, continued: false };
  /** The pending reason's footnote, or null — recomputed on every render. */
  let depsWarn: string | null = null;
  /** Which phase of the flow is out, while one is. Decides whether Hide is offered. */
  let flowPhase: FlowPhase | null = null;
  /**
   * The user put the dialog away during the preflight. The flow kept running,
   * so the outcome has to bring the dialog back — that is what this remembers.
   */
  let hiddenMidFlow = false;
  /** The `over` message is "did not come back" — the one state `Restart` (Q17) belongs to. */
  let lost = false;

  // ---- notice surfaces -----------------------------------------------------

  function renderNotice(): void {
    pill.hidden = !notice.pillVisible;
    toast.hidden = !notice.toastVisible;
    // The user reads a sentence; the raw reason (hashes, file words) stays in
    // the log. Both surfaces say the same thing — one mapping, one truth.
    const sentence = reasonSentence(notice.reason);
    const detail = sentence === null ? '' : ` — ${sentence}`;
    pill.textContent = notice.pillLabel;
    const online = noticeVerb(notice.reason) === 'update';
    const running =
      notice.state === 'updating' ? PILL_TIP_UPDATING : notice.state === 'restarting' ? PILL_TIP_RESTARTING : null;
    const tip =
      notice.pillAction === 'reveal' && running !== null
        ? running
        : `${online ? COPY.pillTipUpdate : COPY.pillTip}${online ? '' : detail}`;
    pill.title = tip;
    pill.setAttribute('aria-label', tip);
    // ONLINE: the body IS the fact ("Version v0.3.0 is available."), so the
    // reason line underneath would say the same thing twice. ON DISK: the body
    // is the standing sentence and the reason line says which change it was.
    toastGo.textContent = online ? COPY.toastGoUpdate : COPY.toastGo;
    toastBody.textContent = online ? releaseSentence(st.state.update?.release) : COPY.toastBody;
    toastReason.textContent = online ? '' : (sentence ?? '');
    toastReason.hidden = online || sentence === null;
  }

  /** Toast arrival is announced once per reason, never once per poll. */
  let announced: string | null = null;

  function applyRuntimeInner(): void {
    const before = notice.state;
    notice.apply(st.state.update);
    if (notice.state === 'toast' && before !== 'toast') {
      const reason = notice.reason ?? '';
      if (announced !== reason) {
        announced = reason;
        log.info(`update notice shown${reason === '' ? '' : `: ${reason}`}`);
      }
    }
    if (notice.state === 'hidden') announced = null;
    renderNotice();
    // The open question names the release it would install. That name used to
    // reach it on the next 3 s session poll; since Quality Q12 an unchanged
    // poll notifies nothing, so the answer that changes it repaints it.
    if (!scrim.hidden && phase === 'confirm') renderConfirm();
  }

  function dismissToast(): void {
    const reason = notice.reason ?? '';
    notice.dismissToast();
    log.info(`update notice dismissed${reason === '' ? '' : `: ${reason}`}`);
    renderNotice();
    pill.focus();
  }

  // ---- confirmation --------------------------------------------------------

  function renderConfirm(): void {
    summary = summarizeRunning(
      st.state.sessions.values(),
      sessionName,
      (s) => st.projectName(s.projectId),
    );
    leadUpdate.textContent = mode === 'update' ? updateLead(st.state.update?.release) : '';
    const running = ending ? wouldEndBody(summary.count) : confirmBody(summary.count);
    bodyText.textContent = `${running} ${waitingBody(waiting())}`.trimEnd();
    list.replaceChildren(
      ...summary.rows.map((r) => {
        const li = el('li', 'rs-row');
        li.append(el('span', 'rs-name', r.name));
        if (r.project !== null) {
          li.append(el('span', 'rs-proj', `, ${r.project}`));
        }
        return li;
      }),
    );
    list.hidden = summary.rows.length === 0;
    moreEl.textContent = moreLabel(summary.more);
    moreEl.hidden = summary.more === 0;
    contNote.textContent = CONTINUE_NOTE;
    contNote.hidden = !summary.continued;
    // The pending reason may be one the preflight is going to refuse; say so
    // while Restart is still unpressed.
    const note = reasonNote(notice.reason);
    depsWarn = note;
    depsNote.textContent = note ?? '';
    setPhase('confirm');
  }

  function setPhase(next: Phase): void {
    phase = next;
    const confirming = next === 'confirm';
    // `over` and `refused` share the message slot; only their colour, their
    // title and their buttons differ — the difference between "this page is
    // finished" and "nothing happened, fix it and press again".
    const ended = next === 'over' || next === 'refused';
    bodyText.hidden = !confirming;
    // The second question (D9 P4) comes after the install already happened,
    // so it says nothing about what would be downloaded or refused.
    leadUpdate.hidden = !confirming || mode !== 'update' || ending;
    list.hidden = !confirming || summary.rows.length === 0;
    moreEl.hidden = !confirming || summary.more === 0;
    // Only sessions about to END come back through a resume, so the note on
    // where a `--continue` session lands belongs to the second question only.
    contNote.hidden = !confirming || !ending || !summary.continued;
    depsNote.hidden = !confirming || ending || depsWarn === null;
    progress.hidden = next !== 'busy';
    failure.hidden = !ended;
    failure.className = next === 'refused' ? 'rs-fail is-refused' : 'rs-fail';
    // The preflight is interruptible-looking but not interruptible: the dialog
    // can go away, the flow cannot. `reconnecting` stays locked — by then the
    // old process is gone and there is nothing behind the dialog to go back to.
    // Same rule for both halves, one function: every phase of the install may
    // be hidden (nothing has been torn down yet), the preflight may, the
    // handover may not.
    const hidable = next === 'busy' && flowPhase !== null && canHideFlow(flowPhase);
    cancelBtn.hidden = !confirming;
    confirmBtn.hidden = !confirming;
    confirmBtn.textContent = ending ? COPY.restartAnyway : mode === 'update' ? COPY.confirmUpdate : COPY.confirm;
    closeBtn.hidden = !ended;
    retryBtn.hidden = next !== 'refused';
    relaunchBtn.hidden = !(next === 'over' && lost && canRelaunch());
    // The manual route belongs to exactly one situation: the app tried to fetch
    // the new version and could not. After a refused RESTART the new version is
    // already on this machine — sending the user to a download page there would
    // be advice for a problem they do not have.
    dlBtn.hidden = next !== 'refused' || half !== 'update';
    hideBtn.hidden = !hidable;
    hdX.hidden = next === 'busy' && !hidable;
    hdX.setAttribute('aria-label', hidable ? 'hide' : 'cancel');
    // The title follows the flow: the QUESTION and the in-flight line follow the
    // dialog's mode, the two endings follow the half that actually ended.
    const updating = mode === 'update';
    const failedHalfIsUpdate = half === 'update';
    titleEl.textContent =
      next === 'confirm'
        ? ending
          ? COPY.dialogTitleWouldEnd
          : updating
            ? COPY.dialogTitleUpdate
            : COPY.dialogTitle
        : next === 'busy'
          ? updating && flowPhase !== null && isUpdatePhase(flowPhase)
            ? COPY.dialogTitleUpdateBusy
            : COPY.dialogTitleBusy
          : next === 'refused'
            ? failedHalfIsUpdate
              ? COPY.dialogTitleUpdateRefused
              : COPY.dialogTitleRefused
            : updating
              ? COPY.dialogTitleUpdateOver
              : COPY.dialogTitleOver;
    subEl.hidden = !confirming;
    subEl.textContent = ending ? COPY.dialogSubWouldEnd : COPY.dialogSub;
    // Keep focus inside the dialog across the phase change that removes every
    // button (the failure phase does the same with closeBtn) — but NEVER take
    // it from somewhere else: while the install runs the dialog may be hidden
    // and the user typing in a terminal, and this runs on every phase change.
    if (next === 'busy' && !scrim.hidden && !modal.contains(document.activeElement)) {
      progressText.focus();
    }
  }

  function openConfirm(source: ConfirmSource): void {
    if (!scrim.hidden) return;
    // A flow is still running behind a hidden dialog: show it again instead of
    // renderConfirm()'s reset, which would ask the question a second time while
    // the answer to the first one is still on its way.
    if (phase === 'busy') {
      reveal();
      return;
    }
    restoreTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // The settings panel's `Restart service` is a maintenance verb and stays
    // one whatever is pending; its `Update` button is the answer to a check
    // that read the release itself, so it is an update without asking the
    // notice; the toast and the pill ask about the reason they are showing.
    mode =
      source === 'settings'
        ? 'restart'
        : source === 'settings-update'
          ? 'update'
          : noticeVerb(notice.reason);
    half = mode;
    ending = false;
    modal.setAttribute('aria-label', mode === 'update' ? 'update the app' : 'restart the background service');
    failure.textContent = '';
    renderConfirm();
    scrim.hidden = false;
    log.info(`${mode} confirm opened from ${source}: sessions=${summary.count}`);
    confirmBtn.focus();
  }

  function closeConfirm(): void {
    if (scrim.hidden) return;
    if (phase === 'busy') {
      // During the PREFLIGHT this is a Hide, not a Cancel: the POST stays out,
      // the restart gap stays armed, and the outcome re-opens the dialog. Once
      // the handover has begun there is nothing left to go back to.
      if (flowPhase === null || !canHideFlow(flowPhase)) return;
      hiddenMidFlow = true;
      log.info('the dialog was hidden while the backend works; the flow keeps running');
      scrim.hidden = true;
      // `Hide` during the preflight: the dialog was opened from the toast or
      // the settings panel, both hidden by now, so the keyboard goes to the
      // focused pane's terminal (ui/util.ts restoreFocus), never <body>.
      restoreFocus(restoreTo);
      return; // restoreTo is kept: the dialog is coming back.
    }
    if (phase === 'confirm') log.info(`${mode} confirm cancelled`);
    scrim.hidden = true;
    restoreFocus(restoreTo);
    restoreTo = null;
  }

  /** Put a hidden-mid-flow dialog back on screen. A no-op when it never left. */
  function reveal(): void {
    if (!scrim.hidden) return;
    hiddenMidFlow = false;
    scrim.hidden = false;
  }

  /**
   * Paint one phase of the running flow. Called once per phase by the restart
   * half and once a SECOND by the install half (the percent moves), so it does
   * the cheap thing on a repeat: only the number changes, and `setPhase` — with
   * its focus move and its polite announcement — runs on real changes only.
   */
  function showProgress(p: FlowPhase, percent = 0): void {
    const changed = flowPhase !== p;
    flowPhase = p;
    if (isUpdatePhase(p)) {
      progressText.textContent = phaseText(p);
      // The percent is honest only while bytes are moving; verify and install
      // have no measurable middle, and a frozen `100%` would claim one.
      progressPct.hidden = p !== 'downloading';
      progressPct.textContent = p === 'downloading' ? percentText(percent) : '';
    } else {
      progressText.textContent = p === 'restarting' ? COPY.restarting : COPY.reconnecting;
      progressPct.hidden = true;
      progressPct.textContent = '';
    }
    // `reconnecting` is the moment the old process actually left: a dialog the
    // user hid earlier comes back, because from here the page is committed to
    // the new backend.
    if (hiddenMidFlow && !canHideFlow(p)) reveal();
    if (changed || phase !== 'busy') setPhase('busy');
  }

  /**
   * A terminal message, and the end of the restart gap. The flag is dropped
   * here on purpose: with the handover over (one way or another) the app must
   * be allowed to tell the truth again — the poll flips the topbar dot to
   * offline when the backend really is gone, instead of the window sitting
   * frozen behind a dialog that says nothing more.
   */
  function showFailure(message: string): void {
    st.setRestarting(false);
    reveal(); // The outcome always gets a screen, hidden preflight or not.
    flowPhase = null;
    failure.textContent = message;
    lost = message === MSG_LOST;
    setPhase('over');
    if (!relaunchBtn.hidden) relaunchBtn.focus();
    else closeBtn.focus();
  }

  /**
   * The preflight refused (422). The OLD backend never moved: it is still
   * serving this page, its token is still ours, and every session is still
   * running. Dropping the flag here is what puts the app back to work — the
   * session poll, the runtime poll and both reconnect loops resume within a
   * beat — and the message is the server's own sentence about which check said
   * no, because only the server knows.
   */
  function showRefused(message: string): void {
    st.setRestarting(false);
    reveal(); // Nothing happened, and the user has to be told so.
    flowPhase = null;
    failure.textContent = message;
    setPhase('refused');
    closeBtn.focus();
  }

  /** Everything the install half does to the world, in one place. */
  function updateDeps(): UpdateDeps {
    return {
      postUpdate: () => api.startUpdate(),
      status: () => api.updateStatus(),
      now: () => performance.now(),
      sleep: (ms) => new Promise<void>((resolve) => window.setTimeout(resolve, ms)),
      onPhase: (p, percent) => showProgress(p, percent),
    };
  }

  /**
   * The button the user actually pressed. ONE flow either way: `update` fetches
   * the new version and then restarts into it without asking again; `restart`
   * is the flow this dialog has always run.
   */
  async function startFlow(): Promise<void> {
    failure.textContent = ''; // A retry must not show the previous refusal.
    // "Restart anyway" (D9 P4): whatever the dialog opened as, an update's
    // install is already done by now — only the restart is left, and this
    // time the user allowed the sessions to end.
    if (ending) {
      await startRestart(true);
      return;
    }
    if (mode === 'update') {
      await startUpdate();
      return;
    }
    await startRestart();
  }

  /**
   * Download, verify, install. Nothing here is destructive: the backend keeps
   * serving, every session keeps running, and the dialog may be hidden for all
   * of it — so the restart gap is NOT armed (the polls and both reconnect loops
   * must keep working) and every failure is a refusal.
   */
  async function startUpdate(): Promise<void> {
    log.info(`update confirmed: sessions=${summary.count}`);
    half = 'update';
    notice.startUpdate();
    renderNotice();
    showProgress('downloading', 0);
    await settleUpdate(await runUpdate(updateDeps()));
  }

  /**
   * The hinge of the one-button promise: an install that reached the disk
   * continues into the restart on its own — the user answered that question
   * when they pressed Update. A refusal stops here with the app untouched.
   */
  async function settleUpdate(up: UpdateOutcome): Promise<void> {
    if (up.kind === 'refused') {
      log.warn(`update did not happen: ${up.message}`);
      notice.updateAborted();
      renderNotice();
      showRefused(up.message);
      return;
    }
    log.info(`update installed${up.version === null ? '' : `: ${up.version}`} — restarting into it`);
    await startRestart();
  }

  /**
   * A page that loads while an install is running (a reload, a second window)
   * adopts it instead of asking a question whose answer is already on its way.
   * ONE status call at boot; anything but a busy state is silence.
   */
  async function adoptInFlight(): Promise<void> {
    const res = await api.updateStatus();
    const status = res.status === 200 ? parseInstallStatus(res.body) : null;
    if (status === null || !isBusyStatus(status)) return;
    const p = phaseOf(status.state) as UpdatePhase;
    log.info(`an update was already running at page load: ${status.state}`);
    mode = 'update';
    half = 'update';
    modal.setAttribute('aria-label', 'update the app');
    // Opened by the app, not by a click: there is no element to hand the
    // keyboard back to, so closing it falls through to the terminal.
    restoreTo = null;
    failure.textContent = '';
    notice.startUpdate();
    renderNotice();
    scrim.hidden = false;
    showProgress(p, status.percent);
    await settleUpdate(await followUpdate(updateDeps()));
  }

  async function startRestart(endSessions = false): Promise<void> {
    log.info(`restart confirmed: sessions=${summary.count}${endSessions ? ' (the sessions may end)' : ''}`);
    half = 'restart'; // From here a refusal is the restart's, not the update's.
    ending = false;
    failure.textContent = ''; // A retry must not show the previous refusal.
    // BEFORE the POST: the old process starts its handover the moment its
    // preflight passes, so every "the backend vanished" reflex has to be
    // asleep already.
    notice.startRestart();
    st.setRestarting(true);
    renderNotice();
    showProgress('restarting');

    const outcome = await runRestart({
      postRestart: () => api.restartBackend(endSessions),
      health: () => api.backendHealth(),
      now: () => performance.now(),
      sleep: (ms) => new Promise<void>((resolve) => window.setTimeout(resolve, ms)),
      onPhase: showProgress,
    });

    if (outcome.kind === 'reload') {
      log.info(`restart: backend answered after ${outcome.afterMs}ms — reloading`);
      notice.finishRestart();
      // Stamp the stored arrangement with the run that just took over, or the
      // reload below reads its own bag as another run's and — with `Reopen
      // tabs on start` off — opens on Home (Nocturne B6, D3).
      if (outcome.startedAt !== null) st.setRunStamp(outcome.startedAt);
      // The old backend has torn down: the browser's unsaved question would
      // offer a "stay" on a page whose backend is gone (ui/unsaved.ts).
      disarmUnloadGuard();
      location.reload();
      return;
    }
    if (outcome.kind === 'busy') {
      // The backend is alive and busy with someone else's restart: put the
      // page back exactly as it was.
      log.warn('restart refused: one is already in progress');
      notice.restartAborted();
      renderNotice();
      showFailure(outcome.message);
      return;
    }
    if (outcome.kind === 'wouldEnd') {
      // D9 P4, decision 27: NOTHING happened — the backend is serving and every
      // session runs — but this time a restart would end them. Ask again,
      // saying so, before anything is lost.
      log.warn('restart: the sessions cannot be kept this time; asking before ending them');
      notice.restartAborted();
      renderNotice();
      askToEndSessions();
      return;
    }
    if (outcome.kind === 'refused') {
      // NOT a failure: the backend checked, said no, and touched nothing.
      log.warn(`restart refused by the backend: ${outcome.message}`);
      notice.restartAborted();
      renderNotice();
      showRefused(outcome.message);
      return;
    }
    if (outcome.kind === 'otherPort') {
      // The old process is gone either way, so `restarting` stays armed until
      // the navigation attempt has had its two seconds: a 401 in that window
      // would replace an honest progress state with a panic panel.
      log.warn(`restart landed on a different address: port=${outcome.port}`);
      showProgress('reconnecting');
      const target = loopbackUrl(outcome.port);
      const origin = location.origin;
      try {
        location.href = target;
      } catch {
        // A host window locked to its launch origin refuses; the wait below
        // turns that refusal into the honest message.
      }
      window.setTimeout(() => {
        if (location.origin === origin) {
          log.warn('restart: this window cannot follow the new address');
          showFailure(MSG_OTHER_PORT);
        }
      }, OTHER_PORT_WAIT_MS);
      return;
    }
    log.error(`restart failed: ${outcome.message}`);
    showFailure(outcome.message);
  }

  /** The second question (D9 P4): the same dialog, back in its confirm phase, saying the sessions will end. */
  function askToEndSessions(): void {
    st.setRestarting(false);
    reveal(); // Asked with the dialog on screen, hidden preflight or not.
    flowPhase = null;
    ending = true;
    renderConfirm();
    confirmBtn.focus();
  }

  ctl = {
    pill,
    openConfirm,
    closeConfirm,
    isConfirmOpen: () => !scrim.hidden,
    applyRuntime: applyRuntimeInner,
  };

  // Keep the confirmation's session list honest while it is open: the 3 s poll
  // keeps running right up to the moment the user commits. Each row names its
  // project, so a rename (`projects`) repaints it too.
  st.subscribe((kind) => {
    if ((kind === 'sessions' || kind === 'projects') && !scrim.hidden && phase === 'confirm') renderConfirm();
  });

  applyRuntimeInner();
  // One call, at boot: a reload in the middle of an install lands back on the
  // progress it left rather than on a fresh question.
  void adoptInFlight();
  return { pill, toasts };
}

/**
 * The settings panel's readouts, in one place so the panel does not have to
 * know how a missing value is written: `running for 3 h 41 min`, `version
 * a1b2c3d`, and since D6 the Claude Code fact (null = no fact to show).
 *
 * The version fact answers "which app is running", and that has two honest
 * forms: an INSTALLED backend knows its bundle version (`v0.2.0`) and says so;
 * a developer clone has no version at all and identifies itself by the commit
 * it was started from. The commit is the fallback, never a second line — one
 * fact, one slot — and the empty glyph when neither is known.
 */
export function runtimeFacts(now: number = Date.now()): {
  runningFor: string;
  version: string;
  claude: string | null;
} {
  return {
    runningFor: fmtRunningFor(st.state.serverStartedAt, now),
    version: versionFact(st.state.version, st.state.serverCommit),
    claude: claudeFact(st.state.claude),
  };
}
