/**
 * Projects drawer (handoff §6, left, 272px). Rows list projects by NAME —
 * the path shows only here, as faint mono metadata (everywhere else in the
 * UI a project is its name). Each row: name, `Session` (opens the launch
 * dialog pre-set to this project), the pencil (D1: the Edit project dialog —
 * name and launch preferences), `×` (armed two-step remove), the path, and a
 * meta line (`N active sessions` in green, else `no active sessions`).
 *
 * `Add project` in the header opens the New Project dialog (Phase 2a: blank-create
 * + clone, wired to the real backend). The old inline add-project form and its
 * directory-browser modal were REPLACED by that dialog — the dialog owns the
 * folder picker now (web/src/ui/newproject.ts + picker.ts).
 */
import * as st from '../state.ts';
import * as api from '../api.ts';
import { logCaught } from '../log-caught.ts';
import { el, button, ArmedSet } from './util.ts';
import { openLaunchDialog } from './launch.ts';
import { openNewProjectDialog } from './newproject.ts';
import { openProjectEdit } from './project-edit.ts';
import { pencilIcon } from './icons.ts';
import { flash } from './statusline.ts';

const armed = new ArmedSet();

interface ProjectsDrawer {
  render(): void;
}

export function initProjectsDrawer(host: HTMLElement): ProjectsDrawer {
  const root = el('section', 'drawer-view');

  const hd = el('header', 'drawer-hd');
  hd.append(el('span', 'drawer-label', 'Projects'), el('span', 'drawer-gap'));
  const addBtn = button('row-btn', 'Add project', () => openNewProjectDialog());
  addBtn.title = 'New project: create a folder or clone a repository';
  addBtn.setAttribute('aria-haspopup', 'dialog');
  const close = button('drawer-x', '×', () => st.closeDrawer());
  close.setAttribute('aria-label', 'close projects panel');
  close.title = 'Close this panel. Esc closes it too.';
  hd.append(addBtn, close);

  const body = el('div', 'drawer-body');
  root.append(hd, body);
  host.append(root);

  let lastVisible = false;
  let lastSig = '';

  async function deleteProject(id: string): Promise<void> {
    try {
      await api.deleteProject(id);
    } catch (e2) {
      if (!(e2 instanceof api.ApiError && e2.status === 404)) {
        flash(`Could not remove it: ${e2 instanceof Error ? e2.message : String(e2)}`);
        return;
      }
    }
    st.setProjects(st.state.projects.filter((p) => p.id !== id));
  }

  /** Running sessions in this project (drives the green meta line). */
  function activeCount(projectId: string): number {
    let n = 0;
    for (const s of st.state.sessions.values()) {
      if (s.projectId === projectId && s.status === 'running') n++;
    }
    return n;
  }

  function sig(): string {
    // Count prefix so the empty list still differs from the initial ''.
    return (
      `n${st.state.projects.length}|` +
      st.state.projects
        .map(
          (p) =>
            `${p.id}:${p.name}:${p.path}:${activeCount(p.id)}:${armed.isArmed(p.id) ? 'a' : ''}`,
        )
        .join('|')
    );
  }

  function render(): void {
    const visible = st.state.drawer === 'projects';
    if (!visible) {
      lastVisible = false;
      lastSig = '';
      return;
    }
    if (!lastVisible) {
      lastVisible = true;
      // Opening the panel refreshes from the server (projects may have been
      // edited from another window).
      void api
        .getProjects()
        .then(st.setProjects)
        // A read that failed leaves the list as it was.
        .catch((err: unknown) => logCaught('projects panel', err));
    }
    const s = sig();
    if (s === lastSig) return;
    lastSig = s;
    rebuildList();
  }

  function rebuildList(): void {
    const focusKey =
      document.activeElement instanceof HTMLElement
        ? document.activeElement.getAttribute('data-k')
        : null;
    const rows: HTMLElement[] = [];
    if (st.state.projects.length === 0) {
      rows.push(el('div', 'drawer-empty', 'No projects yet. Add one with Add project.'));
    }
    for (const p of st.state.projects) {
      const row = el('div', 'proj-row');
      const line = el('div', 'proj-line');
      line.append(el('span', 'proj-name', p.name), el('span', 'drawer-gap'));
      const add = button('row-btn', 'Session', () => openLaunchDialog({ projectId: p.id }));
      add.setAttribute('data-k', `pnew:${p.id}`);
      add.setAttribute('aria-label', `new session in ${p.name}`);
      add.title = 'New session here';
      // Read at click time: a save that changed only preferences keeps this
      // row (its signature has no preferences), so `p` can be stale.
      const edit = button('row-ic', '', () =>
        openProjectEdit(st.state.projects.find((x) => x.id === p.id) ?? p, edit),
      );
      edit.append(pencilIcon());
      edit.setAttribute('data-k', `pedit:${p.id}`);
      edit.setAttribute('aria-label', `Edit project ${p.name}`);
      edit.setAttribute('aria-haspopup', 'dialog');
      edit.title = 'Edit project: name and launch preferences';
      const del = button('row-x', armed.isArmed(p.id) ? 'sure?' : '×', () => {
        if (
          armed.trigger(p.id, () => {
            lastSig = '';
            render();
          })
        ) {
          void deleteProject(p.id);
        }
      });
      if (armed.isArmed(p.id)) del.dataset.armed = '1';
      del.setAttribute('data-k', `pdel:${p.id}`);
      del.setAttribute('aria-label', `remove project ${p.name}`);
      del.title = 'Remove this project. It asks first; sessions keep running.';
      line.append(add, edit, del);
      row.append(line);
      row.append(el('div', 'proj-path', p.path)); // secondary metadata: allowed here only
      const n = activeCount(p.id);
      row.append(
        el(
          'div',
          `proj-meta${n > 0 ? ' is-on' : ''}`,
          n > 0 ? `${n} active session${n > 1 ? 's' : ''}` : 'no active sessions',
        ),
      );
      rows.push(row);
    }
    body.replaceChildren(...rows);
    if (focusKey !== null) {
      body.querySelector<HTMLElement>(`[data-k="${CSS.escape(focusKey)}"]`)?.focus();
    }
  }

  return { render };
}
