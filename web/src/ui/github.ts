/**
 * GitHub connection (Phase 2b) — the shared status controller, the top-bar
 * chip, and the New Project dialog's GitHub tab panel, all in one cohesive
 * module (the dialog and main.ts both consume it).
 *
 * TWO CREDENTIAL PATHS (2026-07-25, user's decision): the OAuth device flow and
 * a token the user pastes. One credential at a time; `status.source` says which
 * is live, and everything the user must do differently — above all WHERE to
 * revoke — branches on it.
 *
 * HONESTY (load-bearing):
 *   - Every state is driven by GET /api/github/status. `deviceFlowAvailable`
 *     reports whether the server has an OAuth client id (env
 *     AI_SM_GITHUB_CLIENT_ID — documented in docs/github.md, never NAMED in the UI
 *     per the 2026-07-25 copy rule). It hides the Connect BUTTON and nothing
 *     else: the paste affordance stays, because a pasted token needs no client
 *     id and that is precisely the situation it exists for.
 *   - The access token is 100% server-side. It is never displayed and never
 *     returned; the ONE inbound flow (POST /api/github/token) reads the pasted
 *     value straight out of the field into the request body, clears the field,
 *     and keeps NO copy anywhere — see submitToken() in ./github-token.ts.
 *   - Storage copy has a hard ceiling (design gate): stored on this machine in
 *     the app's data folder, readable by your own user account. Never
 *     "keychain", "encrypted", "secure" or "vault" — there is no keyring in
 *     this environment and 0600 does not hold against the Windows side of WSL.
 *   - Disconnect only drops the LOCAL credential; a device-flow grant and a
 *     personal access token are revoked on DIFFERENT GitHub screens
 *     (revokeNote), and telling the user the wrong one would leave a live
 *     credential they believe is dead.
 *   - Phase 2c wires the per-repo clone/open action + the "+ New repo" form:
 *     a real POST /api/github/clone and a create->clone chain over POST
 *     /api/github/repos. Clone is a SLOW synchronous call — an HONEST
 *     indeterminate "cloning…" spinner shows while awaiting (NEVER a fake
 *     percentage; the prototype's faked % bar is deliberately dropped). Errors
 *     (409 folder exists / 422 name taken / 502) render inline.
 *
 * Untrusted display: login, repo fullName/description/language, userCode,
 * verificationUri, and the created repo's name all render via textContent —
 * never innerHTML.
 *
 * Poll cadence: FAST (~2.5 s) ONLY while connecting OR while the dialog's
 * GitHub tab is open; otherwise PAUSED. A single status fetch on chip mount
 * (initGithub) and on tab open keeps the chip honest without hammering a
 * disconnected/closed app.
 *
 * Repo list: re-asked every time the tab becomes visible and when the window
 * regains focus while it is open (refreshRepos in ./github-state.ts) — the
 * server keeps no cache, and a repository created on github.com must show up
 * without a page reload (fix/github-repo-refresh, 2026-11-24).
 *
 * This module owns the DOM, the timers, and the api/state calls ONLY. The pure
 * presentation decisions it renders — chip view, expiry/relative-time formats,
 * language colors, cadence intervals, clone-error copy — live in
 * ./github-model.ts, which is DOM-free and unit-tested.
 *
 * SPLIT (O8, 2026-09-23): the shared status controller — its state, the poll,
 * the repo load, the clones in flight and `drop()` — moved as it stood into
 * `./github-state.ts`; this module keeps the chip and the panel and reads
 * that state through its exports.
 *
 * SPLIT (Q13, 2026-11-22): two blocks of the panel moved as they stood — the
 * paste-a-token card into `./github-token.ts`, the "+ New repo" form and its
 * create -> clone chain into `./github-newrepo.ts`. The panel places them and
 * hands each the few controls of its own they touch.
 */
import type { GithubRepo, GithubStatus, Project } from '../../../shared/protocol.ts';
import * as api from '../api.ts';
import * as st from '../state.ts';
import { log } from '../log.ts';
import { logCaught } from '../log-caught.ts';
import { el, button, armButton } from './util.ts';
import { relativeTime } from './format-model.ts';
import {
  GH_SEARCH_DEBOUNCE_MS,
  chipView,
  clonedProject,
  deviceCardCopy,
  expiryTickMs,
  fmtExpiry,
  fmtTokenExpiry,
  langColor,
  ownerDest,
  revokeNote,
  scopesNote,
  sourceLabel,
  storageNote,
} from './github-model.ts';
import {
  applyStatus,
  bumpReposVersion,
  cloneErr,
  cloning,
  credentialLost,
  drop,
  emit,
  loadRepos,
  onGithubUpdate,
  poll,
  refreshRepos,
  repoErr,
  repoState,
  repos,
  reposVersion,
  setTabOpen,
  status,
} from './github-state.ts';
import { ensureHome, homeDir } from './home-store.ts';
// Two blocks of the panel, split off by Q13: the paste-a-token card and the
// "+ New repo" form.
import { createTokenCard } from './github-token.ts';
import { createNewRepoForm } from './github-newrepo.ts';
import { openExternal } from './open-external.ts';

// The shared status controller lives in `github-state.ts` since O8; main.ts
// keeps booting it from here.
export { initGithub } from './github-state.ts';

// ---------------------------------------------------------------------------
// Top-bar chip
// ---------------------------------------------------------------------------

/**
 * A .tb-btn with a status dot + mono label reflecting GithubStatus:
 *   status unknown → faint dot + "GitHub"
 *   disconnected   → gray dot + "Connect GitHub"
 *   connecting     → amber dot + "connecting…"
 *   connected      → green dot + "@login" + a `token` / `sign-in` tag
 * The tag is V-5: the two credentials are disconnected on different GitHub
 * screens, so the chip has to say which one is live, not only that one is.
 * Clicking always opens the New Project dialog on its GitHub tab.
 */
export function createGithubChip(openTab: () => void): HTMLButtonElement {
  const chip = button('tb-gh', '', openTab);
  chip.setAttribute('aria-haspopup', 'dialog');
  // The avatar is the account's own initial — decorative next to the name the
  // chip prints in full, so it is hidden from a screen reader.
  const avatar = el('span', 'tb-gh-av');
  avatar.setAttribute('aria-hidden', 'true');
  const lb = el('span', 'tb-gh-lb');
  chip.append(avatar, lb);

  function render(): void {
    const v = chipView(status);
    avatar.textContent = v.initial; // derived from the untrusted login → textContent
    lb.textContent = v.label; // untrusted login → textContent
    chip.setAttribute('aria-label', v.aria);
    chip.title = v.aria;
  }

  render();
  onGithubUpdate(render);
  return chip;
}

// ---------------------------------------------------------------------------
// New Project dialog — GitHub tab panel
// ---------------------------------------------------------------------------

interface GithubPanel {
  /** The panel root (an .ap-panel sibling of the blank/clone panels). */
  el: HTMLElement;
  /** The dialog switched to / away from the GitHub tab. */
  setActive(active: boolean): void;
}

/** GitHub's device-flow page: what the address in the connecting card opens. */
export const GITHUB_DEVICE_URL = 'https://github.com/login/device';

interface GithubPanelOptions {
  /**
   * A repo row's "open" action fired: the repo is already a local project.
   * The host (newproject.ts) closes the dialog and reveals it in the Projects
   * drawer. Absent → "open" is inert (still shown, just no navigation).
   */
  onOpenProject?: (project: Project) => void;
}

function ghAvatar(text: string): HTMLElement {
  const a = el('div', 'gh-avatar', text);
  a.setAttribute('aria-hidden', 'true');
  return a;
}

export function createGithubPanel(opts: GithubPanelOptions = {}): GithubPanel {
  const root = el('div', 'ap-panel');
  root.hidden = true;
  let active = false;

  // --- checking (status not yet known) --------------------------------------
  const checkingCard = el('div', 'gh-card');
  const checkRow = el('div', 'gh-wait');
  const checkSpin = el('span', 'ap-spinner');
  checkSpin.setAttribute('aria-hidden', 'true');
  checkRow.append(checkSpin, el('span', '', 'Checking GitHub'));
  checkingCard.append(checkRow);

  // --- the connection stopped working on its own (V-4) -----------------------
  // Shown above the disconnected state when a LIVE connection dropped without
  // the user asking — the routine outcome of an expiring pasted token. We say
  // the three things it can be and stop: the server tells us it is gone, not
  // why, and inventing a single cause would be a lie.
  const lostCard = el(
    'div',
    'gh-lost',
    'GitHub stopped accepting the stored credential. It may have expired, been revoked, or lost access to your repositories. Connect again below.',
  );
  lostCard.setAttribute('role', 'status');
  lostCard.hidden = true;

  // --- disconnected: path 1, sign in with GitHub ------------------------------
  const disconnectedCard = el('div', 'gh-card');
  disconnectedCard.append(el('div', 'gh-title', 'Connect your GitHub account'));
  const connectBody = el('div', 'gh-body', '');
  disconnectedCard.append(connectBody);
  const connectBtn = button('btn-accent', 'Connect with GitHub', () => void onConnect());
  disconnectedCard.append(connectBtn);
  const connectErr = el('div', 'gh-msg is-err');
  connectErr.setAttribute('role', 'alert');
  connectErr.hidden = true;
  disconnectedCard.append(connectErr);
  // COPY RULE (scope doc, 2026-07-25): no config-variable names in the UI — the
  // setting's actual name lives in docs/github.md, where acting on it belongs. This
  // note REPLACES the old dormant "not set up on this server" card, which used
  // to take over the whole panel and would now hide the one path that still
  // works on a server without an OAuth App.
  const noDeviceNote = el('div', 'gh-body', '');
  noDeviceNote.hidden = true;
  disconnectedCard.append(noDeviceNote);
  // Honest about the grant's reach WITHOUT naming the OAuth scope (copy rule):
  // "read and write every repository on the account" is what it means to a
  // person — and it is the comparison that makes the recommendation below land.
  const deviceFine = el('div', 'gh-fine', '');
  disconnectedCard.append(deviceFine);

  // --- disconnected: path 2, paste a token: `github-token.ts` (Q13) ----------
  const token = createTokenCard({
    connectBtn,
    isActive: () => active,
    focusSearch: () => searchInput.focus(),
  });

  // --- connecting ------------------------------------------------------------
  const connectingCard = el('div', 'gh-card');
  const waitRow = el('div', 'gh-wait');
  const waitSpin = el('span', 'ap-spinner');
  waitSpin.setAttribute('aria-hidden', 'true');
  waitRow.append(waitSpin, el('span', '', 'Waiting for you to approve'));
  connectingCard.append(waitRow);
  const instruct = el('div', 'gh-instruct');
  // The address is a BUTTON (the host drops an `<a href>`): a click opens the
  // user's own browser on GitHub's fixed device page through the one
  // sanctioned door, and puts the code on the clipboard so it only needs a
  // paste there. The page opened is the APP's constant, never the server's
  // `verificationUri` text — that is only shown.
  const uriSpan = button('gh-uri', '', () => {
    const code = codeEl.textContent ?? '';
    if (code !== '' && code !== '—')
      // The button promises the copy. Never the code itself in the line.
      void navigator.clipboard
        ?.writeText(code)
        .catch(() => log.warn('github: the browser refused to copy the sign-in code'));
    openExternal(GITHUB_DEVICE_URL);
  }); // verificationUri (untrusted → textContent)
  uriSpan.title = 'Open in your browser — the code is copied for you';
  instruct.append(document.createTextNode('Open '), uriSpan, document.createTextNode(' and enter this code:'));
  connectingCard.append(instruct);
  const codeEl = el('div', 'gh-code'); // userCode (untrusted → textContent)
  connectingCard.append(codeEl);
  const expiryEl = el('div', 'gh-expiry');
  connectingCard.append(expiryEl);
  const cancelBtn = button('gh-mini', 'Cancel', () => void drop());
  connectingCard.append(cancelBtn);

  // --- connected -------------------------------------------------------------
  const connectedWrap = el('div', 'gh-connected');
  const meRow = el('div', 'gh-me');
  const meAvatar = ghAvatar('?');
  const meCol = el('div', 'gh-me-col');
  const meName = el('span', 'gh-me-name', '');
  const meSub = el('span', 'gh-me-sub', 'Connected');
  meCol.append(meName, meSub);
  const disconnectBtn = button('gh-mini', 'Disconnect');
  armButton(disconnectBtn, 'Confirm disconnect', () => void drop());
  meRow.append(meAvatar, meCol, disconnectBtn);
  connectedWrap.append(meRow);
  // V-2: a token can be for the WRONG account, and nothing else in the app would
  // say so — clones and newly created repositories would just quietly land
  // there. Shown for a pasted token only; with the device flow the user signed
  // in themselves and already knows whose account it is.
  const verifyNote = el(
    'div',
    'gh-verify',
    'Check this is the account you meant — clones and new repositories land in it.',
  );
  verifyNote.hidden = true;
  connectedWrap.append(verifyNote);
  // What this credential actually is: where it is kept, when it expires, and
  // (classic tokens only) what GitHub says it can do. Every line renders only
  // when the server actually reported it.
  const factsEl = el('div', 'gh-facts');
  connectedWrap.append(factsEl);
  // REQUIRED honest note — the backend can't self-revoke either credential, and
  // they are revoked on DIFFERENT GitHub screens (revokeNote, design gate IV-3).
  const revokeEl = el('div', 'gh-revoke-note', '');
  connectedWrap.append(revokeEl);
  // search + "+ New repo" (Phase 2c) share one row
  const actionsRow = el('div', 'gh-actions');
  const searchInput = el('input', 'gh-search');
  searchInput.placeholder = 'Search repositories';
  searchInput.spellcheck = false;
  searchInput.autocomplete = 'off';
  searchInput.setAttribute('aria-label', 'search repositories');
  // The "+ New repo" button and its inline form: `github-newrepo.ts` (Q13).
  const newRepo = createNewRepoForm(searchInput);
  actionsRow.append(searchInput, newRepo.button);
  connectedWrap.append(actionsRow);
  connectedWrap.append(newRepo.form);

  const reposEl = el('div', 'gh-repos');
  reposEl.setAttribute('aria-live', 'polite');
  connectedWrap.append(reposEl);

  root.append(checkingCard, lostCard, disconnectedCard, token.card, connectingCard, connectedWrap);

  // ---- handlers -------------------------------------------------------------
  async function onConnect(): Promise<void> {
    connectBtn.disabled = true;
    connectErr.hidden = true;
    try {
      const d = await api.githubDevice();
      // Optimistic: the server sets connecting synchronously, so show the code
      // immediately, then confirm via poll.
      applyStatus({
        deviceFlowAvailable: true,
        state: 'connecting',
        userCode: d.userCode,
        verificationUri: d.verificationUri,
        expiresAt: d.expiresAt,
      });
      void poll();
    } catch (e) {
      logCaught('github: sign-in', e);
      if (e instanceof api.ApiError && e.status === 409) {
        void poll(); // reveals deviceFlowAvailable:false → the button goes away
        connectErr.textContent =
          'Signing in with GitHub is not set up on this server — see the project README. You can still paste a token below.';
      } else {
        connectErr.textContent = e instanceof Error ? e.message : String(e);
      }
      connectErr.hidden = false;
    } finally {
      connectBtn.disabled = false;
    }
  }
  // ---- render ---------------------------------------------------------------
  let lastReposVersion = -1;

  function renderExpiry(): void {
    expiryEl.textContent = fmtExpiry(status?.expiresAt, Date.now());
  }

  /**
   * The connected credential's facts, one mono line each, and ONLY the ones the
   * server actually reported. Absent `scopes` says nothing at all about
   * permissions — for a fine-grained token GitHub does not report them, and
   * rendering that absence as "no permissions" would be the opposite of true
   * (design gate V-1).
   */
  function renderFacts(s: GithubStatus): void {
    const lines: HTMLElement[] = [];
    const storage = storageNote(s.persisted);
    if (storage !== '') lines.push(el('div', 'gh-fact', storage));
    const exp = fmtTokenExpiry(s.expiresAt, Date.now());
    if (exp !== null) lines.push(el('div', `gh-fact${exp.warn ? ' is-warn' : ''}`, exp.text));
    const scopes = scopesNote(s.scopes); // untrusted strings → textContent (el)
    if (scopes !== null) lines.push(el('div', 'gh-fact', scopes));
    factsEl.replaceChildren(...lines);
    factsEl.hidden = lines.length === 0;
  }

  function render(): void {
    const s = status;
    checkingCard.hidden = s !== null;
    const disconnected = s !== null && s.state === 'disconnected';
    lostCard.hidden = !(disconnected && credentialLost);
    disconnectedCard.hidden = !disconnected;
    token.card.hidden = !disconnected; // the paste path is offered whenever it applies
    connectingCard.hidden = !(s !== null && s.state === 'connecting');
    connectedWrap.hidden = !(s !== null && s.state === 'connected');

    if (disconnected) {
      // deviceFlowAvailable hides the BUTTON, never the card and never the
      // paste path — a server with no OAuth App is exactly who needs the latter.
      const copy = deviceCardCopy(s.deviceFlowAvailable);
      connectBody.textContent = copy.body;
      connectBtn.hidden = !s.deviceFlowAvailable;
      deviceFine.textContent = copy.fine;
      deviceFine.hidden = copy.fine === '';
      noDeviceNote.textContent = copy.note;
      noDeviceNote.hidden = copy.note === '';
      token.title.textContent = copy.tokenTitle;
      token.syncRemember();
    }
    if (s !== null && s.state === 'connecting') {
      uriSpan.textContent = s.verificationUri ?? 'github.com/login/device';
      codeEl.textContent = s.userCode ?? '—';
      renderExpiry();
    }
    if (s !== null && s.state === 'connected') {
      meName.textContent = `@${s.login ?? ''}`;
      meAvatar.textContent = (s.login ?? '?').slice(0, 1).toUpperCase() || '?';
      const how = sourceLabel(s.source);
      meSub.textContent = how === '' ? 'Connected' : `Connected, ${how}`;
      verifyNote.hidden = s.source !== 'pat';
      renderFacts(s);
      revokeEl.textContent = revokeNote(s.source);
      // Rebuild the list ONLY when it actually changed — keeps the search box's
      // focus and the disconnect button's armed state across status polls.
      if (reposVersion !== lastReposVersion) {
        lastReposVersion = reposVersion;
        renderRepos();
      }
    }
    syncExpiryTimer();
    // The first status landed while the tab was open with nothing to focus yet.
    if (awaitingFocus && active && s !== null) focusFirst();
  }

  function renderRepos(): void {
    if (repoState === 'loading' && repos.length === 0) {
      reposEl.replaceChildren(el('div', 'gh-msg', 'Loading your repositories'));
      return;
    }
    if (repoState === 'error') {
      reposEl.replaceChildren(
        el('div', 'gh-msg is-err', `Could not load your repositories: ${repoErr}`),
      );
      return;
    }
    if (repos.length === 0) {
      reposEl.replaceChildren(el('div', 'gh-msg', 'No repositories match'));
      return;
    }
    reposEl.replaceChildren(...repos.map(repoCard)); // one DOM swap, as a fragment was
  }

  /**
   * One repository as a ROW (Nocturne A7, v3): name and visibility on the
   * first line, the quiet facts under it, the action pinned right. No card —
   * the list is a ledger separated by hairlines.
   */
  function repoCard(r: GithubRepo): HTMLElement {
    const row = el('div', 'gh-repo');
    const main = el('div', 'gh-repo-main');
    const top = el('div', 'gh-repo-top');
    top.append(el('span', 'gh-repo-name', r.fullName)); // untrusted → textContent
    top.append(el('span', 'gh-badge', r.private ? 'Private' : 'Public'));
    main.append(top);

    if (r.description !== undefined && r.description !== '') {
      main.append(el('div', 'gh-repo-desc', r.description)); // untrusted → textContent
    }

    const meta = el('div', 'gh-repo-meta');
    let hasLang = false;
    if (r.language !== undefined && r.language !== '') {
      const color = langColor(r.language);
      if (color !== undefined) {
        const d = el('span', 'gh-lang-dot');
        d.style.background = color; // Linguist DATA color, not a palette token
        d.setAttribute('aria-hidden', 'true');
        meta.append(d);
      }
      hasLang = true;
    }
    // The language and the push time share ONE text span: the comma stays
    // attached to the word it follows — two spans put the flex gap before it
    // ("Python , Updated …"). A2 copy rules: never a separator in its own slot.
    const pushed = relativeTime(r.pushedAt ?? '', Date.now());
    const facts = [hasLang ? r.language : '', pushed !== '' ? `Updated ${pushed}` : '']
      .filter((part) => part !== '')
      .join(', ');
    if (facts !== '') meta.append(el('span', '', facts)); // untrusted language → textContent
    if (meta.childElementCount > 0) main.append(meta);

    // The row's status line: the honest indeterminate "Cloning" indicator or an
    // inline clone error, under the facts it belongs to.
    const statusSlot = el('div', 'gh-repo-status');
    statusSlot.hidden = true;
    main.append(statusSlot);

    // Phase 2c: per-repo clone/open action, pinned right of the whole row.
    const actionSlot = el('span', 'gh-repo-actslot');
    row.append(main, actionSlot);

    let rowErr = '';

    /** Repaint the action + status area from current state (cloning set + projects). */
    function paint(): void {
      const inFlightClone = cloning.has(r.fullName);
      const project = clonedProject(r, homeDir(), st.state.projects);
      actionSlot.replaceChildren();
      statusSlot.replaceChildren();
      statusSlot.hidden = true;

      if (inFlightClone) {
        const b = button('gh-repo-act is-clone', 'Clone');
        b.disabled = true;
        actionSlot.append(b);
        const busy = el('div', 'ap-busy');
        const spin = el('span', 'ap-spinner');
        spin.setAttribute('aria-hidden', 'true');
        busy.append(spin, el('span', '', 'Cloning'));
        statusSlot.append(busy);
        statusSlot.hidden = false;
        return;
      }

      if (project !== null) {
        const b = button('gh-repo-act', 'Open', () => opts.onOpenProject?.(project));
        b.setAttribute('aria-label', `open ${r.name} — reveal it in the Projects drawer`);
        b.title = 'already cloned — open in the Projects drawer';
        actionSlot.append(b);
      } else {
        const b = button('gh-repo-act is-clone', 'Clone', () => void startClone());
        b.setAttribute('aria-label', `clone ${r.fullName} into your projects folder`);
        b.title = 'clone into your projects folder, grouped by owner, and register it as a project';
        actionSlot.append(b);
      }

      if (rowErr !== '') {
        statusSlot.append(el('div', 'gh-repo-err', rowErr));
        statusSlot.hidden = false;
      }
    }

    async function startClone(): Promise<void> {
      if (cloning.has(r.fullName)) return;
      rowErr = '';
      const home = await ensureHome(api.fsList);
      if (home === null) {
        rowErr = 'couldn’t resolve your home directory — try again';
        paint();
        return;
      }
      cloning.add(r.fullName);
      paint();
      try {
        const project = await api.githubClone({
          cloneUrl: r.cloneUrl,
          // OWNER-QUALIFIED (settled 2026-07-25): <home>/projects/<owner>/<repo>,
          // so two same-basename repos from different owners can both be cloned.
          dest: ownerDest(home, r.owner, r.name),
          name: r.name,
        });
        st.setProjects([...st.state.projects, project]); // drawer + open-state update
        cloning.delete(r.fullName);
        paint(); // flips this row to "open"
        actionSlot.querySelector('button')?.focus(); // keep focus reachable
      } catch (e) {
        logCaught('github: clone', e);
        cloning.delete(r.fullName);
        rowErr = cloneErr(e);
        paint();
      }
    }

    paint();
    return row;
  }

  // ---- expiry ticker (1 s while active + connecting) ------------------------
  let expTimer: number | null = null;
  function syncExpiryTimer(): void {
    const ms = expiryTickMs(active, status);
    if (ms !== null) {
      if (expTimer === null) expTimer = window.setInterval(renderExpiry, ms);
    } else if (expTimer !== null) {
      clearInterval(expTimer);
      expTimer = null;
    }
  }

  // ---- debounced repo search ------------------------------------------------
  let searchTimer: number | null = null;
  searchInput.addEventListener('input', () => {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = window.setTimeout(
      () => void loadRepos(searchInput.value.trim()),
      GH_SEARCH_DEBOUNCE_MS,
    );
  });

  /**
   * True while the tab is open but the first status has not landed, so the
   * panel still shows "checking GitHub…" and has nothing focusable. Without
   * this, a cold open left focus on <body> — behind the scrim — until the user
   * pressed Tab; render() now claims it the moment there IS a control.
   */
  let awaitingFocus = false;

  function focusFirst(): void {
    const s = status;
    if (s === null) {
      awaitingFocus = true; // still checking: take focus as soon as we can
      return;
    }
    awaitingFocus = false;
    if (s.state === 'disconnected') {
      // Whichever path this server can actually offer first.
      if (s.deviceFlowAvailable) connectBtn.focus();
      else token.input.focus();
    } else if (s.state === 'connecting') cancelBtn.focus();
    else if (s.state === 'connected') searchInput.focus();
  }

  function setActive(a: boolean): void {
    active = a;
    setTabOpen(a);
    if (a) {
      if (status?.state === 'connected') {
        // Every time the list becomes visible it asks GitHub again: a repository
        // created on github.com since the last answer must show up on reopen.
        void refreshRepos(searchInput.value.trim());
        // Resolve $HOME so path-based already-cloned detection + the clone
        // destination are ready; rebuild the list once it lands (name-based
        // detection already works without it).
        if (homeDir() === null) {
          void ensureHome(api.fsList).then(() => {
            if (active && status?.state === 'connected' && homeDir() !== null) {
              bumpReposVersion();
              emit();
            }
          });
        }
      }
      render();
      focusFirst();
    } else {
      // Leaving the tab drops anything typed but not submitted: a pasted
      // credential never sits in a hidden field waiting for the next open
      // (II-3 — the field is the only place it ever lives client-side).
      token.forget();
      awaitingFocus = false;
      syncExpiryTimer();
    }
  }

  // Back from the browser with the list still open — the likeliest moment a
  // repository was just created there — counts as the list becoming visible.
  window.addEventListener('focus', () => {
    if (active && status?.state === 'connected') void refreshRepos(searchInput.value.trim());
  });

  token.syncRemember();
  onGithubUpdate(render);
  return { el: root, setActive };
}
