import type { PullRequestLink } from '../../shared/pull-requests';
import { isMerged, isWaiting } from '../../shared/pull-requests';
import { element } from '../dom';
import { formatClock } from '../format';

const GAP_PX: number = 4;
const DAY_MS: number = 24 * 60 * 60 * 1000;

// The chat's pull requests under the header's counter: the ones still waiting, then each merge with its time.
// A row opens the pull request in the browser.
export class PullRequestMenu {
  private readonly root: HTMLDivElement = element('div', 'card-menu server-menu pull-menu');

  constructor() {
    this.root.setAttribute('role', 'menu');
    document.body.append(this.root);
    document.addEventListener('pointerdown', (event: PointerEvent): void => {
      if (!this.root.contains(event.target as Node)) this.close();
    }, true);
    window.addEventListener('blur', (): void => this.close());
  }

  get isOpen(): boolean {
    return this.root.classList.contains('is-open');
  }

  open(pulls: readonly PullRequestLink[], anchor: HTMLElement): void {
    const now: number = Date.now();
    this.root.replaceChildren(
      ...section('Not merged yet', pulls.filter(isWaiting), now),
      ...section('Merged', pulls.filter(isMerged), now),
      ...section('Closed without merging', pulls.filter((pull: PullRequestLink) => pull.state === 'closed'), now),
    );
    this.root.classList.add('is-open');
    const box: DOMRect = anchor.getBoundingClientRect();
    // Kept inside the window when the button sits near its right or bottom edge.
    this.root.style.left = `${Math.max(0, Math.min(box.left, window.innerWidth - this.root.offsetWidth))}px`;
    this.root.style.top = `${Math.max(0, Math.min(box.bottom + GAP_PX, window.innerHeight - this.root.offsetHeight))}px`;
  }

  close(): void {
    this.root.classList.remove('is-open');
  }
}

function section(title: string, pulls: readonly PullRequestLink[], now: number): HTMLElement[] {
  return pulls.length === 0 ? [] : [element('div', 'pull-menu-heading', `${title} · ${pulls.length}`), ...pulls.map((pull: PullRequestLink) => row(pull, now))];
}

function row(pull: PullRequestLink, now: number): HTMLAnchorElement {
  const link: HTMLAnchorElement = element('a', `card-menu-item server-menu-item pull-menu-item is-${pull.state}`);
  link.href = pull.url;
  link.target = '_blank';
  link.rel = 'noopener';
  link.setAttribute('role', 'menuitem');
  const text: HTMLSpanElement = element('span', 'server-menu-text');
  text.append(element('span', 'server-menu-name', `#${pull.number} ${pull.title}`), element('span', 'server-menu-url', detailLine(pull, now)));
  link.append(text);
  return link;
}

// "Merged into staging · today 14:32", "Draft into staging · opened 26 Nov".
export function detailLine(pull: PullRequestLink, now: number): string {
  if (pull.state === 'merged' && pull.mergedAt !== null) return `Merged into ${pull.base} · ${moment(pull.mergedAt, now)}`;
  const kind: string = pull.state === 'draft' ? 'Draft' : pull.state === 'closed' ? 'Closed' : 'Open';
  return `${kind} into ${pull.base} · opened ${moment(pull.createdAt, now)}`;
}

function moment(timestamp: number, now: number): string {
  const day: string = new Date(timestamp).toDateString();
  if (day === new Date(now).toDateString()) return `today ${formatClock(timestamp)}`;
  if (day === new Date(now - DAY_MS).toDateString()) return `yesterday ${formatClock(timestamp)}`;
  return `${new Date(timestamp).toLocaleDateString([], { day: 'numeric', month: 'short' })} ${formatClock(timestamp)}`;
}
