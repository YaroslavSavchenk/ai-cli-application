/**
 * The app shell (split from `main.ts`, O8, 2026-09-23): `buildShell` — the
 * top bar, the drawers, the Files panel, the pane grid, the tab strip and the
 * statusline, wired together — plus the global keyboard chords, the session
 * and runtime polls, and the reconnect / restart takeovers they raise.
 * `main.ts` keeps the entry: the stylesheets, the boot panel and `boot()`,
 * which calls `buildShell` once the server state is in. Sibling: `main.ts`.
 */
import type { UiPrefs } from '../../shared/protocol.ts';
import * as st from './state.ts';
import * as api from './api.ts';
import { initTabs } from './ui/tabs.ts';
import {
  initPanes,
  killSession,
  refreshPaneArea,
  repaintStatus,
  requestTerminalFocus,
} from './ui/panes.ts';
import { flash, initStatusline } from './ui/statusline.ts';
import { renderersFor, type ChromeRenderer } from './ui/chrome-dispatch-model.ts';
import { initSessionsDrawer } from './ui/sessions.ts';
import { initProjectsDrawer } from './ui/projects.ts';
import {
  destinationOfActiveView,
  destinationOfPane,
  filesPanelDestination,
  initFilesPanel,
  listingFor,
  pasteDestination,
  refreshAfterDrop,
  selectedFolder,
} from './ui/files.ts';
import { initFileDrop, type DropRequest } from './ui/filedrop.ts';
import { createDropRun } from './ui/drop-upload.ts';
import { initCommitView } from './ui/commit-view.ts';
import { setCommitGateway } from './ui/commit-store.ts';
import { setEditorGateway } from './ui/editor-store.ts';
import {
  closeActiveTabGuarded,
  disarmUnloadGuard,
  discardDialogEscape,
  isDiscardDialogOpen,
  unloadGuard,
} from './ui/unsaved.ts';
import { flashMoveTabResult, flashOpenResult } from './ui/dnd.ts';
import { initShortcuts } from './ui/shortcuts.ts';
import { initSettings } from './ui/settings.ts';
import { initStatusLine } from './ui/statusline-model.ts';
import { initTheme } from './ui/theme.ts';
import {
  initLaunchDialog,
  openLaunchDialog,
  closeLaunchDialog,
  isLaunchDialogOpen,
} from './ui/launch.ts';
import {
  initNewProjectDialog,
  isNewProjectDialogOpen,
  closeNewProjectDialog,
  openNewProjectDialog,
} from './ui/newproject.ts';
import { closeProjectEdit, isProjectEditOpen } from './ui/project-edit.ts';
import { createGithubChip, initGithub } from './ui/github.ts';
import {
  applyRuntime,
  closeRestartConfirm,
  initUpdate,
  isRestartConfirmOpen,
} from './ui/update.ts';
import { initClaudeNotice } from './ui/claude-notice.ts';
import { initPreviousExit } from './ui/previous-exit.ts';
import { initOfflinePanel } from './ui/offline-panel.ts';
import type { LayoutSnapshot } from './ui/resume-layout-model.ts';
import { createAuthLossRecovery } from './ui/restart-flow.ts';
import { onFocusSession } from './ui/host-bridge.ts';
import { isFolderPickerOpen, closeFolderPicker } from './ui/picker.ts';
import {
  dropDialogEscape,
  isDropDialogOpen,
  isDropRunning,
  openDropDialog,
} from './ui/drop-dialog.ts';
import { deleteDialogEscape, isDeleteDialogOpen } from './ui/delete-dialog.ts';
import { focusOwnerOpen, isEditableTarget, isTerminalTarget, shouldRefocusTerminal } from './ui/keys.ts';
import { formatError, log } from './log.ts';
import { logCaught } from './log-caught.ts';
import { el, button, setFocusFallback } from './ui/util.ts';
import { gearIcon } from './ui/icons.ts';

const POLL_MS = 3000;
/**
 * How often `GET /api/runtime` is re-asked while the page is visible. It
 * carries the live "newer code is on disk" answer, which costs the backend a
 * handful of stats — a minute-scale fact on a 30 s clock, deliberately NOT
 * folded into the 3 s session poll.
 */
const RUNTIME_POLL_MS = 30000;

/**
 * `layout` is the stored arrangement as it was BEFORE `loadUi` pruned the
 * sessions the backend no longer has (Quality Q17): a session resumed after
 * WSL went down goes back into its old pane from it.
 */
export function buildShell(root: HTMLDivElement, prefs: UiPrefs | undefined, layout: LayoutSnapshot): void {
  // ---- top bar (Nocturne A2) -----------------------------------------------
  // Left to right: logo tile + wordmark, hairline, the three panel toggles,
  // spacer, connection readout (+ the update pill), hairline, GitHub account
  // chip, Settings, New session. Nothing here is decorative: every item is a
  // state readout or a way in.
  const topbar = el('header', 'topbar');
  const brand = el('div', 'tb-brand');
  const logo = el('div', 'logo-tile');
  logo.setAttribute('aria-hidden', 'true');
  logo.append(el('span', 'logo-glyph', '>_'));
  brand.append(logo, el('div', 'wordmark', 'Session Manager'));

  const toggles = el('div', 'tb-toggles');
  // Files (A5): a real toggle, and it needs no session — the panel opens on an
  // empty app and its header reads `Home`. Only ONE left panel is on screen at
  // a time: opening Files closes the Projects drawer, and an open Projects
  // drawer hides Files without forgetting that the user wants it.
  const filesBtn = button('tb-btn', 'Files', () => st.toggleLeftPanel('files'));
  const projectsBtn = button('tb-btn', 'Projects', () => st.toggleDrawer('projects'));
  projectsBtn.title = 'Projects';
  const sessionsBtn = button('tb-btn', 'Sessions', () => st.toggleDrawer('sessions'));
  sessionsBtn.title = 'Sessions';
  const sessionsBadge = el('span', 'tb-attn');
  sessionsBadge.hidden = true;
  sessionsBadge.title = 'Sessions waiting for you';
  sessionsBtn.append(sessionsBadge);
  toggles.append(filesBtn, projectsBtn, sessionsBtn);

  const conn = el('div', 'tb-conn');
  const connDot = el('span', 'tb-conn-dot is-ok');
  connDot.setAttribute('aria-hidden', 'true');
  const connTxt = el('span', '', 'Connected');
  conn.append(connDot, connTxt);

  // GitHub chip: account initial + login; opens the New Project dialog on its
  // GitHub tab (honest setup panel when the feature is dormant).
  const ghChip = createGithubChip(() => openNewProjectDialog('github'));

  // Settings: icon-only, the Phosphor gear as inline SVG (no icon package —
  // open decision #5 stays open). The glyph is decorative; `aria-label`
  // carries the accessible name.
  const settingsBtn = button('tb-icon', '');
  settingsBtn.append(gearIcon());
  settingsBtn.setAttribute('aria-label', 'Settings');
  settingsBtn.title = 'Settings';
  settingsBtn.setAttribute('aria-haspopup', 'dialog');

  const newBtn = button('tb-new', 'New session', () => openLaunchDialog());
  newBtn.title = 'New session (ctrl+alt+t)';

  topbar.append(
    brand,
    el('span', 'tb-divider'),
    toggles,
    el('span', 'tb-gap'),
    conn,
    el('span', 'tb-divider'),
    ghChip,
    settingsBtn,
    newBtn,
  );

  // ---- middle row: drawers are flex siblings of the grid --------------------
  const main = el('div', 'main');
  const projAside = el('aside', 'drawer drawer-proj');
  projAside.hidden = true;
  // Files sits between the Projects drawer and the grid (v3 order), and is a
  // flex sibling like them: its width IS the grid's missing width, so opening
  // or dragging it resizes every pane for real.
  const filesAside = el('aside', 'drawer files-panel');
  filesAside.hidden = true;
  filesAside.setAttribute('aria-label', 'Files');
  // The pane area's other occupant (Nocturne A6): the commit view REPLACES the
  // panes (the grid is hidden while it is up). It is a flex sibling for the
  // same reason the drawers are. The A6 EDITOR COLUMN is gone with part A10 —
  // a file is a pane now, so the grid keeps the whole row and never gives up
  // 46% of it to a column beside it (the user's complaint).
  const commitAside = el('section', 'screen-commit');
  commitAside.hidden = true;
  commitAside.setAttribute('aria-label', 'Commit');
  const grid = el('div', 'grid');
  const sessAside = el('aside', 'drawer drawer-sess');
  sessAside.hidden = true;
  main.append(projAside, filesAside, commitAside, grid, sessAside);

  // ---- bottom strip + statusline + modal host --------------------------------
  const strip = el('nav', 'tabstrip');
  strip.setAttribute('aria-label', 'tabs');
  const statusline = el('footer', 'statusline');
  const modalHost = el('div', 'modal-host');

  root.replaceChildren(topbar, main, strip, statusline, modalHost);

  // ---- modules ---------------------------------------------------------------
  // Status-line toggles FIRST: seed the shared store from the boot prefs bag so
  // the settings panel opens showing what the sessions' own status line reads
  // (the script re-reads the same key from disk on every draw).
  initStatusLine(prefs?.statusLine);
  // Terminal colours BEFORE anything that builds a terminal (initPanes, far
  // below): initTheme paints the chosen ground and ink onto :root, so every
  // terminal is born in them instead of being repainted after its first frame.
  // It also reconciles the local cache against the boot bag, and hands back the
  // one control the Settings page drives.
  const theme = initTheme(prefs);
  // Update notice BEFORE settings: the panel's BACKEND section calls into it,
  // and its pill lands in the topbar cluster right after the connection dot.
  const upd = initUpdate(modalHost);
  conn.after(upd.pill);
  // The Claude Code notice (D6) joins the update toast's stack, under it.
  initClaudeNotice(upd.toasts, prefs, requestTerminalFocus);
  // The previous run's end (Q17): one GET at boot, and the resume — at once
  // after this window's predecessor pressed `Restart`, else on the notice's
  // button. Same stack, under the two above.
  void initPreviousExit(upd.toasts, layout, requestTerminalFocus);
  // Since B6 the panel opens no overlay of its own: its Keyboard page draws the
  // whole shortcuts table from ui/shortcuts-rows.ts, so the `openShortcuts` dep
  // (and the ordering it needed — the overlay is built after this panel) is
  // gone. The statusline keeps that opener.
  // `tabs` is built below; the strip is only asked to redraw on a click.
  const settings = initSettings(modalHost, settingsBtn, {
    repaintStatus,
    repaintTabs: () => tabs.render(),
    theme,
  });
  settingsBtn.addEventListener('click', () => settings.toggle());
  initLaunchDialog(modalHost); // Before tabs/panes: their `+` paths open it.
  initNewProjectDialog(modalHost); // Projects-drawer `+ add` + GitHub chip open it.
  initGithub(); // one status fetch → the GitHub chip is honest from first paint.
  // The strip ends sessions and opens the launch dialog through injected
  // functions: importing either module from `ui/tabs.ts` would pull
  // @xterm/xterm into a module that has to stay drivable under `node --test`.
  const tabs = initTabs(strip, { killSession, openLaunch: () => openLaunchDialog() });
  // ONE overlay instance; A2 dropped the topbar `?` button and B6 dropped the
  // settings panel's link to it (that page draws the same table itself), so its
  // openers are the `?` key, Ctrl+Alt+/ and the statusline's Keyboard shortcuts
  // button.
  const shortcuts = initShortcuts(modalHost, requestTerminalFocus);
  const status = initStatusline(statusline, {
    openShortcuts: () => shortcuts.toggle(),
  });
  const sessionsDrawer = initSessionsDrawer(sessAside);
  const projectsDrawer = initProjectsDrawer(projAside);
  // B2: the panel reads the real filesystem through an INJECTED gateway. This
  // is the only module allowed to know that those three questions are HTTP —
  // `ui/files.ts` never imports `./api.ts`, which is what keeps it drivable
  // under `node --test` against a plain fake.
  // ONE object for both readers of git: the panel draws the list, the commit
  // store (ui/commit-store.ts) fetches the commit the view and the panel's
  // selected state share. Two gateways would be two boundaries to keep right.
  const fsGateway = {
    entries: api.fsEntries,
    create: api.fsCreate,
    changes: api.gitChanges,
    commits: api.gitCommits,
    commit: api.gitCommit,
    commitDiff: api.gitCommitDiff,
    winPath: api.fsWinPath,
    delete: api.fsDelete,
    rename: api.fsRename,
  };
  const filesPanel = initFilesPanel(filesAside, requestTerminalFocus, fsGateway);
  setCommitGateway(fsGateway);
  // B4: the editor pane reads and writes real files through its own injected
  // gateway. Same seam, same reason as the two above — `ui/file-pane.ts` never
  // imports `./api.ts`, so a file body is drivable under `node --test`.
  setEditorGateway({ read: api.fsRead, write: api.fsWrite, mediaTicket: api.fsMediaTicket });

  /**
   * One drop, handed over (B10). THIS is the seam where a path stops: the
   * runner is built here, closed over the real destination, and the dialog is
   * given the destination's NAME and that runner — so the card can copy into a
   * folder it cannot name the location of.
   *
   * The two things that happen once the copy is over live here too, for the
   * same reason: the panel is refreshed ONCE (and only if it is showing that
   * folder), and ONE line goes into the log with counts and nothing else.
   */
  function openDrop(req: DropRequest): void {
    const run = createDropRun({
      dest: req.dest,
      items: req.items,
      listing: req.listing,
      walk: req.walk,
      gateway: {
        put: (dir, rel, mode, body) => api.fsUpload(dir, rel, mode, body).then(() => undefined),
        // A folder that holds nothing still has to exist: the A9c create route
        // makes one, with the identical boundary and name rules the upload has.
        folder: (dir, name) => api.fsCreate(dir, name, 'folder').then(() => undefined),
      },
    });
    openDropDialog({
      dest: req.dest.name,
      items: req.items,
      listing: req.listing,
      returnFocus: req.returnFocus,
      run: {
        plan: (choice) => run.plan(choice),
        failed: () => run.failed(),
        start: async (choice, on) => {
          const results = await run.start(choice, on);
          // Both of these are AFTER the copy and neither may cost the dialog
          // its result: a throw here would reject the promise the card is
          // waiting on, and the card would say `Copying…` for good. One line
          // each, and the other one still runs.
          try {
            // Counted in FILES throughout — files carried, bytes carried,
            // files that failed — so the three numbers of one line are one
            // unit (a folder of 12 files that lost 3 says `3 failed`).
            api.logDrop(req.walk.files.length, req.walk.bytes, run.failed());
          } catch (err) {
            log.warn(`drop: the summary line could not be written: ${formatError(err)}`);
          }
          try {
            refreshAfterDrop(req.dest);
          } catch (err) {
            log.warn(`drop: the panel could not be refreshed: ${formatError(err)}`);
          }
          return results;
        },
      },
    });
  }

  // A9: the window's own HTML5 drop channel, after the panel exists — three of
  // its deps are that panel's own `subject()`, so it may not be wired first.
  initFileDrop({
    // B2 threads a real `{ path, name }` through the drop layer; the dialog
    // takes the NAME, which is the only half of a destination that may ever be
    // drawn, plus the runner that owns the other half.
    openDialog: openDrop,
    // One copy at a time (B10): a second drop while one is still writing would
    // race this one's panel refresh, so it is refused before it is walked.
    copyRunning: isDropRunning,
    listingFor,
    destinationOfPane,
    destinationOfActiveView,
    filesPanelDestination,
    pasteDestination,
    selectedFolder,
  });
  // Two hand-overs, because the commit view can leave in two directions: back
  // to the panes, or INTO the pane it just opened a file in. Both land in the
  // pane area, and the focused pane knows how to take the keyboard itself —
  // a file pane focuses its text, a diff its header, a session its terminal.
  const commitView = initCommitView(commitAside, requestTerminalFocus, requestTerminalFocus);

  /**
   * WHO OCCUPIES THE PANE AREA. One owner for the two flags, and it is
   * subscribed BEFORE ui/panes.ts on purpose: when a commit view closes, the
   * grid must already be visible again by the time the panes are asked to
   * render, or the rebuild they refuse while hidden would be refused for good.
   */
  function applyScreenLayout(): void {
    const commitOpen = st.state.openCommit !== null;
    const wasHidden = grid.hidden;
    commitAside.hidden = !commitOpen;
    grid.hidden = commitOpen;
    commitView.render();
    // The panes are measurable again: run the render they refused while the
    // commit view covered them.
    if (wasHidden && !grid.hidden) refreshPaneArea();
  }
  st.subscribe(applyScreenLayout);

  function updateChrome(): void {
    // The same set as the statusline's `N waiting for you`: BELs only (user,
    // 2026-09-22 — an ended turn shows on its pane, not in the counts).
    const n = st.attentionCount();
    sessionsBadge.hidden = n === 0;
    sessionsBadge.textContent = String(n);
    projAside.hidden = st.state.drawer !== 'projects';
    sessAside.hidden = st.state.drawer !== 'sessions';
    const filesOn = st.state.leftPanel === 'files';
    const filesShown = st.filesPanelVisible();
    filesAside.hidden = !filesShown;
    // `is-on` is the WISH (the filled look the reference keeps while the
    // Projects drawer covers the left side); `aria-pressed` is what is actually
    // ON SCREEN — a screen reader must not be told a panel is open that is not.
    filesBtn.classList.toggle('is-on', filesOn);
    filesBtn.setAttribute('aria-pressed', filesShown ? 'true' : 'false');
    // The sentence belongs to the wanted-but-hidden state only: it says where
    // the panel went, and pressing the button brings it straight back.
    filesBtn.title = filesOn && !filesShown ? 'Hidden while Projects is open' : 'Files';
    sessionsBtn.classList.toggle('is-on', st.state.drawer === 'sessions');
    sessionsBtn.setAttribute('aria-pressed', st.state.drawer === 'sessions' ? 'true' : 'false');
    projectsBtn.classList.toggle('is-on', st.state.drawer === 'projects');
    projectsBtn.setAttribute('aria-pressed', st.state.drawer === 'projects' ? 'true' : 'false');
    const ok = st.state.backendReachable;
    connDot.className = `tb-conn-dot ${ok ? 'is-ok' : 'is-down'}`;
    connTxt.textContent = ok ? 'Connected' : 'Offline';
  }

  // Dispatched by kind (Quality Q12): each renderer runs only for the kinds
  // that carry what it reads (ui/chrome-dispatch-model.ts), in the order they
  // always ran in. A kind that does reach one but changed nothing it draws
  // rebuilds nothing: `updateChrome` only sets text and attributes in place,
  // and the other five compare a signature first (the statusline since Q12).
  const renderers: Record<ChromeRenderer, () => void> = {
    chrome: updateChrome,
    tabs: tabs.render,
    status: status.render,
    sessionsDrawer: sessionsDrawer.render,
    projectsDrawer: projectsDrawer.render,
    filesPanel: filesPanel.render,
  };
  st.subscribe((kind) => {
    for (const r of renderersFor(kind)) renderers[r]();
  });
  applyScreenLayout();
  updateChrome();
  tabs.render();
  status.render();
  sessionsDrawer.render();
  projectsDrawer.render();
  filesPanel.render();

  // The panes LAST, after the chrome above has its first content: the Files
  // panel, the drawers and the tab strip are flex siblings of the grid, so
  // until they are drawn the grid is bigger than it will be. A terminal built
  // before them measured that bigger box, attached at it, and then sent a
  // SECOND resize 55 ms later when the chrome landed (Quality P0: 190x48, then
  // back to 152x46, on every pane at every boot — part P3a). Built here, the
  // first fit is the final size and a boot sends at most one resize per pane:
  // the attach reconcile, and only when the PTY had another size. Subscribed
  // after the chrome for the same reason: a notification that changes both
  // (a drawer opens as a pane is added) lays the chrome out before a new
  // terminal measures itself. The dialog opener is injected to avoid a
  // panes ↔ launch import cycle.
  initPanes(grid, () => openLaunchDialog());
  // Every dialog, menu and overlay hands the keyboard back through
  // ui/util.ts restoreFocus; when its opener cannot take it (it was <body>, or
  // is gone), it goes to the focused pane. Injected: ui/panes.ts imports util.
  setFocusFallback(requestTerminalFocus);

  // ---- global keyboard -----------------------------------------------------

  // The Files panel and the drawers can be open with no session at all, and
  // then `requestTerminalFocus()` is a silent no-op (ui/panes.ts: no slot has
  // a view), so closing one would drop the keyboard on <body> and typing would
  // go nowhere until the next window activation — hand it to a visible control.
  function handBackKeyboard(fallback: HTMLElement): void {
    requestTerminalFocus();
    const a = document.activeElement;
    if (a === null || a === document.body) fallback.focus();
  }

  /**
   * The next EDITOR pane of a view after `from`, wrapping, or -1 when there is
   * no other one. ctrl+alt+m walks the panes in the order they are drawn, so
   * pressing it repeatedly carries the tab around the tab and back home.
   */
  /** ctrl+alt+m on a pane whose only tab is the one being moved. */
const ALONE_IN_PANE = 'This file is already alone in its pane.';

function nextEditorSlot(v: st.ViewState, from: number): number {
    for (let i = 1; i < v.slots.length; i += 1) {
      const j = (from + i) % v.slots.length;
      if (v.slots[j]?.kind === 'editor') return j;
    }
    return -1;
  }

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.altKey && !e.metaKey && !e.getModifierState('AltGraph')) {
      const k = e.key;
      const paneChord =
        k === 'ArrowLeft' ||
        k === 'ArrowRight' ||
        k === 'ArrowUp' ||
        k === 'ArrowDown' ||
        k === 'w' ||
        k === 'W' ||
        // A10b: the file-tab chords act on the FOCUSED EDITOR PANE, which is
        // just as covered by the commit view as the rest of the grid. The
        // SHIFTED pgup/pgdn is a tab-strip chord and stays available.
        ((k === 'PageUp' || k === 'PageDown') && !e.shiftKey) ||
        k === 'm' ||
        k === 'M' ||
        (k.length === 1 && k >= '1' && k <= '9');
      // Nocturne A6: while the commit view covers the pane area, these chords
      // would move focus between and swap sessions inside panes NOBODY CAN
      // SEE, or switch to a tab whose panes are just as covered (Ctrl+Alt+
      // 1..9). They are left alone until the view is closed
      // (Escape, or either back control); the chords that open something of
      // their own — the launch dialog, the shortcuts overlay — still work.
      if (paneChord && st.state.openCommit !== null) return;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') {
        e.preventDefault();
        const dir =
          k === 'ArrowLeft' ? 'left' : k === 'ArrowRight' ? 'right' : k === 'ArrowUp' ? 'up' : 'down';
        // +shift moves the focused PANE to the neighbor pane of its view
        // (swap, kind-blind since A10: a file trades places with a terminal);
        // without shift only focus moves.
        if (e.shiftKey) st.movePane(dir);
        else st.moveFocus(dir);
      } else if (k === 'w' || k === 'W') {
        // A10b: close the ACTIVE TAB of the focused editor pane; its LAST tab
        // takes the pane with it (user decision 3). A terminal pane answers
        // false and nothing happens — ending a session is a different act with
        // its own confirmation (the A3 rule).
        e.preventDefault();
        const v = st.activeView();
        // Through the B4 guard (D1): a tab whose unsaved text no other tab
        // shows asks first, and the state mutator runs only after `Discard`.
        if (v !== null) closeActiveTabGuarded(v.id, v.focused);
      } else if (k.length === 1 && k >= '1' && k <= '9') {
        e.preventDefault();
        st.setActiveViewIndex(Number(k) - 1);
      } else if ((k === 'PageUp' || k === 'PageDown') && e.shiftKey) {
        // Keyboard twin of the tab-reorder drag (shift = "move", like the
        // arrow chords). TESTED FIRST: the unshifted pair below is a different
        // chord on the same keys, and the shifted one must never fall into it.
        e.preventDefault();
        st.moveActiveViewBy(k === 'PageUp' ? -1 : 1);
      } else if (k === 'PageUp' || k === 'PageDown') {
        // A10b: previous / next FILE TAB of the focused editor pane, wrapping.
        // (`[` and `]` — the usual pair — are AltGr characters on NL/BE/DE
        // layouts, so they cannot be reached under ctrl+alt at all.) A focused
        // terminal answers false and the keystroke does nothing.
        e.preventDefault();
        st.cycleTab(k === 'PageUp' ? -1 : 1);
      } else if (k === 'm' || k === 'M') {
        // A10b, the keyboard twin of dragging a chip onto a pane: move the
        // active file tab to the NEXT editor pane of this tab, and when there
        // is no other one, into a new split beside the focused pane. Both
        // refusals come out of the one shared mapping, so the chord and the
        // drag can never explain the same "no" differently — including the
        // honest "no room" a pane's ONLY tab gets when it is asked to split
        // beside the pane it is already alone in.
        e.preventDefault();
        const v = st.activeView();
        const s = v === null ? undefined : v.slots[v.focused];
        if (v === null || s === undefined || s.kind !== 'editor') return;
        const to = nextEditorSlot(v, v.focused);
        if (to !== -1) {
          // `flashMoveTabResult`, not `flashOpenResult`: a `'full'` from
          // `moveTab` is a full STRIP (four files, B4 amendment), and it gets
          // the strip's own sentence rather than the pane-count one.
          flashMoveTabResult(st.moveTab(v.id, v.focused, s.active, to));
          return;
        }
        // A pane's only tab has nowhere to go: no other editor pane, and a
        // split beside its own pane would leave that pane empty. The drag twin
        // says the same by lighting nothing, so the chord says it in words.
        if (s.tabs.length < 2) {
          flash(ALONE_IN_PANE);
          return;
        }
        const zone = st.dropZonesFor(v, v.focused, 1)[0];
        if (zone === undefined) {
          flashOpenResult(v.slots.length >= st.MAX_PANES ? 'full' : 'no-zone');
          return;
        }
        flashOpenResult(st.moveTabToSplit(v.id, v.focused, s.active, v.focused, zone));
      } else if (k === 't' || k === 'T') {
        e.preventDefault();
        openLaunchDialog();
      } else if (k === '/') {
        e.preventDefault();
        shortcuts.toggle();
      }
      return;
    }
    if (e.key === '?' && !e.ctrlKey && !e.altKey && !e.metaKey && !isEditable(e.target)) {
      e.preventDefault();
      shortcuts.toggle();
      return;
    }
    if (e.key === 'Escape' && !fromTerminal(e.target)) {
      // Priority: overlay, then dialogs, then the commit view
      // (A6: it covers the whole pane area), then drawer/panel (only when the
      // drawer actually holds focus — Esc elsewhere belongs to whatever has
      // it).
      if (shortcuts.isOpen()) {
        e.preventDefault();
        shortcuts.close();
      } else if (isRestartConfirmOpen()) {
        // Topmost: it opens OVER the settings panel. During the preflight Esc
        // HIDES it and the restart runs on; once the handover has begun it
        // ignores Esc (nothing left to cancel, nothing left behind it).
        e.preventDefault();
        closeRestartConfirm();
      } else if (settings.isOpen()) {
        e.preventDefault();
        settings.close();
      } else if (isFolderPickerOpen()) {
        // Topmost: the folder picker can open OVER the Add a project dialog.
        e.preventDefault();
        closeFolderPicker();
      } else if (isDeleteDialogOpen()) {
        // Topmost of the two file dialogs: the confirmation can open while the
        // drop dialog is hidden mid-copy. Escape is its Cancel, exactly.
        e.preventDefault();
        deleteDialogEscape();
      } else if (isDiscardDialogOpen()) {
        // The B4 unsaved-changes question, ranked beside the delete
        // confirmation it is modelled on. Escape is `Keep editing` — the only
        // safe answer to a question about text that is not on disk yet.
        e.preventDefault();
        discardDialogEscape();
      } else if (isDropDialogOpen()) {
        e.preventDefault();
        dropDialogEscape();
      } else if (isProjectEditOpen()) {
        // D1: opened from a Projects drawer row; Escape is its Cancel.
        e.preventDefault();
        closeProjectEdit();
      } else if (isNewProjectDialogOpen()) {
        e.preventDefault();
        closeNewProjectDialog();
      } else if (isLaunchDialogOpen()) {
        e.preventDefault();
        closeLaunchDialog();
      } else if (st.state.openCommit !== null && !isEditable(e.target)) {
        // Ranked below every dialog and ABOVE the drawer/panel arms: the
        // commit view is the largest surface under the modals — it covers the
        // whole pane area — so Esc peels it before a side drawer, and it needs
        // no focus test for the same reason (there is no terminal behind it to
        // steal the key from). A field anywhere else still keeps its own Esc.
        e.preventDefault();
        st.closeCommitView();
        // The screen it covered is back; the keyboard goes with it.
        requestTerminalFocus();
      } else if (st.state.drawer !== null && focusInOrFree(projAside, sessAside)) {
        e.preventDefault();
        const wasProjects = st.state.drawer === 'projects';
        st.closeDrawer();
        // The surface that held the focus just went away; without this the
        // focus falls to <body> and typing goes nowhere until the next window
        // activation. With no session (the Files panel is up from the first
        // paint, so an empty app reaches this arm) the drawer's own toggle
        // takes the keyboard.
        handBackKeyboard(wasProjects ? projectsBtn : sessionsBtn);
      } else if (
        st.state.leftPanel !== null &&
        document.activeElement !== null &&
        filesAside.contains(document.activeElement)
      ) {
        // Narrower than the drawer rule on purpose: Esc with focus nowhere in
        // particular must not make the Files panel disappear under the user.
        e.preventDefault();
        st.toggleLeftPanel('files');
        handBackKeyboard(filesBtn);
      }
    }
  });

  // ---- reliability: a rejected token is a QUESTION, network loss is a readout
  // Any REST 401/403 after boot means the backend this page was served by is
  // gone. That is USUALLY harmless: another window (or the update flow)
  // restarted it, and the replacement is already listening on the same port
  // with a fresh token — which a reload picks up, because index.html injects
  // it. So the page asks `/health` before it panics, and only a backend that
  // stays silent for 5 s earns the takeover panel.
  let fatal = false;
  const recoverFromAuthLoss = createAuthLossRecovery({
    health: () => api.backendHealth(),
    now: () => Date.now(),
    sleep: (ms) => new Promise<void>((resolve) => window.setTimeout(resolve, ms)),
    setRestarting: (v) => st.setRestarting(v),
    showProbe: () => showReconnectTakeover(),
    reload: () => {
      // The backend this page held a token for is gone, so the browser's
      // unsaved question would offer a "stay" on a page that cannot save
      // anything any more (ui/unsaved.ts).
      disarmUnloadGuard();
      location.reload();
    },
    showPanel: () => {
      fatal = true;
      hideReconnectTakeover();
      renderRestartPanel(root);
    },
    log: (level, line) => {
      if (level === 'error') log.error(line);
      else log.warn(line);
    },
  });
  api.onAuthError(() => {
    // A restart we asked for rotates the token BY DESIGN; the update dialog
    // owns the screen until it reloads. Tearing the page down here would
    // replace an honest progress state with a scary panic panel. The recovery
    // arms the same flag, so a 401 storm produces exactly one probe.
    if (fatal || st.state.restarting) return;
    recoverFromAuthLoss();
  });

  // ---- session poll --------------------------------------------------------
  // WS events only reach attached panes; badges for sessions hidden in other
  // tabs (and attention cleared elsewhere) reconcile through this poll. The
  // poll doubles as the backend health probe: repeated network failures flip
  // the topbar dot to offline (and the statusline item to unreachable), the
  // first success clears it.
  let pollFailures = 0;
  // Ten seconds of failed polls → the panel that says WSL or the service
  // stopped, with the one `Restart` (Q17 P3, ui/offline-panel.ts).
  const offline = initOfflinePanel(modalHost, {
    blocked: () => fatal || isRestartConfirmOpen(),
    now: () => Date.now(),
  });
  const poll = (): void => {
    if (fatal || st.state.restarting) return;
    void api
      .getSessions()
      .then((list) => {
        pollFailures = 0;
        offline.ok();
        st.setBackendReachable(true);
        st.setSessions(list);
      })
      .catch((err: unknown) => {
        logCaught('session poll', err);
        // 401/403 already took the page over via onAuthError; anything else
        // is the backend gone/unreachable. Two misses to skip one-off blips.
        pollFailures++;
        offline.fail();
        if (pollFailures >= 2) st.setBackendReachable(false);
      });
  };
  window.setInterval(poll, POLL_MS);

  // ---- peek mascot click (Nocturne C1) --------------------------------------
  // The host brought this window to the front for a click on a mascot and
  // names the session it stood for: go to its tab and focus its pane, which
  // acks a BEL like any look does (a turn that ended keeps its mascot until
  // the session works again or ends — user, 2026-09-22). A session this page does not know (ended
  // meanwhile) → nothing. The commit view steps aside — it covers the pane the
  // user asked to see and holds nothing that is lost by closing it; an open
  // dialog stays open (it may hold typing).
  onFocusSession((id) => {
    if (fatal || !st.state.sessions.has(id) || st.viewOfSession(id) === undefined) return;
    log.info(`host: focus-session ${id}`);
    st.closeCommitView();
    st.focusSession(id);
    requestTerminalFocus();
    refreshPaneArea();
  });

  // ---- runtime poll (uptime · version · update check) ----------------------
  // Only while the page is visible: a backgrounded window has nobody to tell.
  const runtimePoll = (): void => {
    if (fatal || st.state.restarting) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    void api
      .getRuntime()
      .then((r) => {
        st.setRuntime(r);
        applyRuntime();
      })
      .catch((err: unknown) => {
        logCaught('runtime poll', err);
        // The session poll already owns the reachable/offline readout; a
        // missed update check is simply asked again in 30 s.
      });
  };
  window.setInterval(runtimePoll, RUNTIME_POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      poll();
      runtimePoll();
      refocusTerminal();
    }
  });

  // ---- focus after a window switch -----------------------------------------
  // The app window loses focus for real reasons: a `/login` link opens the
  // Windows browser, the user reads something, alt-tabs back — and the page
  // came back with the keyboard NOWHERE, so the CLI's own "paste the code
  // here" field silently took nothing (user report, 2026-09-08). Nothing else
  // in the app refocuses, so this is it: on regaining window focus, put the
  // keyboard back in the terminal UNLESS a surface that owns it is up (any
  // dialog, a drawer, an overlay, a field being typed in). BOTH halves of that
  // decision live in ui/keys.ts and are unit-tested: `focusOwnerOpen` reads
  // what is on screen (an open drawer counts even while its own topbar toggle
  // holds the focus — that button sits inside no drawer, so the element test
  // alone said yes), `shouldRefocusTerminal` reads where the focus sits.
  function refocusTerminal(): void {
    if (focusOwnerOpen(document)) return;
    const active = document.activeElement;
    if (shouldRefocusTerminal(active instanceof HTMLElement ? active : null)) {
      requestTerminalFocus();
    }
  }
  window.addEventListener('focus', refocusTerminal);

  // A RELOAD AND A WINDOW CLOSE ASK TOO (part B4, user decision D1). The app
  // cannot put its own card in front of either, so the browser's question is
  // the one that stands there — and only while something is really unsaved:
  // `unloadGuard` (ui/unsaved.ts) reads `state.edits` and arms nothing when it
  // is empty, because a page that always asks is a page whose question means
  // nothing.
  window.addEventListener('beforeunload', (e) => {
    unloadGuard(e);
  });
}

/**
 * The moment between "this page's token was rejected" and "the replacement
 * backend answered": a boot overlay, verbatim — same brand, same card, same
 * single spinning step row. It is not a metaphor for the boot state, it IS
 * one; the page is about to load again. Removed only if the probe fails, so the
 * panel underneath is not hidden behind it.
 */
const RECONNECT_LABEL = 'The background service restarted. Reconnecting…';
let takeover: HTMLElement | null = null;

function showReconnectTakeover(): void {
  if (takeover !== null) return;
  const overlay = el('div', 'boot-overlay');
  overlay.setAttribute('role', 'status');
  overlay.setAttribute('aria-live', 'polite');
  const panel = el('div', 'boot-panel');
  const brand = el('div', 'boot-brand');
  const tile = el('div', 'logo-tile');
  tile.setAttribute('aria-hidden', 'true');
  tile.append(el('span', 'logo-glyph', '>_'));
  brand.append(tile, el('div', 'boot-brand-name', 'Session Manager'));
  const card = el('div', 'boot-card');
  const row = el('div', 'boot-step');
  const mark = el('span', 'boot-mark is-spin');
  mark.setAttribute('aria-hidden', 'true');
  row.append(mark, el('span', 'boot-lb', RECONNECT_LABEL));
  card.append(row);
  panel.append(brand, card);
  overlay.append(panel);
  document.body.append(overlay);
  takeover = overlay;
}

function hideReconnectTakeover(): void {
  takeover?.remove();
  takeover = null;
}

/**
 * Full-page takeover after a REST 401/403 post-boot that `/health` could not
 * explain away: same panel pattern as the boot error. The app is torn down
 * deliberately — every socket and pane of this page holds a dead token, so
 * nothing behind the panel could work.
 */
function renderRestartPanel(root: HTMLDivElement): void {
  const box = el('div', 'boot-err');
  box.append(el('div', 'boot-err-hd', 'The background service restarted'));
  box.append(el('div', 'boot-err-msg', 'This page can no longer reach it. Reload to attach again.'));
  box.append(button('btn-accent', 'Reload', () => location.reload()));
  root.replaceChildren(box);
}

/**
 * Does this event target swallow typing? One rule, shared with the
 * refocus decision (ui/keys.ts) so the two can never disagree about what an
 * editable element is.
 */
function isEditable(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && isEditableTarget(t);
}

/**
 * True when the event originates inside an xterm instance — its keys are
 * sacred. The `.term-host` test itself lives in ui/keys.ts, which is the one
 * place it may live (the external-drop layer asks the same question).
 */
function fromTerminal(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && isTerminalTarget(t);
}

/** Focus is inside one of the containers, or nowhere interesting (body/null). */
function focusInOrFree(...containers: HTMLElement[]): boolean {
  const a = document.activeElement;
  return a === null || a === document.body || containers.some((c) => c.contains(a));
}
