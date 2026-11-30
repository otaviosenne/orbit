import type { PullRequestLink } from '../../shared/pull-requests';
import { isMerged, isWaiting } from '../../shared/pull-requests';
import { requireElement } from '../dom';
import { MERGE_ICON } from '../icons';
import { setTip } from '../tooltip';
import { PullRequestMenu } from './pull-request-menu';

// GitHub is asked at most once a minute for an open pull request (main process); the transcript is cheap to re-read.
const MIN_REFRESH_MS: number = 15_000;

// The header's merge counter: how many of the chat's pull requests are merged and how many still wait; a press lists
// them with their times. Hidden for a chat that never opened or merged one.
export class PullRequestCounter {
  private readonly button: HTMLButtonElement = requireElement('#action-pulls');
  private readonly label: HTMLSpanElement = document.createElement('span');
  private readonly menu: PullRequestMenu = new PullRequestMenu();
  private sessionId: string | null = null;
  private requestedAt: number = 0;
  private pendingFor: string | null = null;
  private pulls: readonly PullRequestLink[] = [];

  constructor() {
    this.button.insertAdjacentHTML('afterbegin', MERGE_ICON);
    this.button.append(this.label);
    this.button.addEventListener('click', (): void => {
      if (this.menu.isOpen) this.menu.close();
      else this.menu.open(this.pulls, this.button);
    });
  }

  // Called with the shown chat on every panel update; a different chat starts from no counter at all.
  follow(sessionId: string): void {
    if (sessionId !== this.sessionId) {
      this.clear();
      this.sessionId = sessionId;
    }
    if (this.pendingFor === sessionId || Date.now() - this.requestedAt < MIN_REFRESH_MS) return;
    void this.refresh(sessionId);
  }

  clear(): void {
    this.sessionId = null;
    this.requestedAt = 0;
    this.menu.close();
    this.show([]);
  }

  private async refresh(sessionId: string): Promise<void> {
    this.pendingFor = sessionId;
    this.requestedAt = Date.now();
    try {
      const pulls: PullRequestLink[] = await window.radar.getChatPullRequests(sessionId).catch((): PullRequestLink[] => [...this.pulls]);
      // The panel may have moved to another chat while this was asked.
      if (sessionId === this.sessionId) this.show(pulls);
    } finally {
      if (this.pendingFor === sessionId) this.pendingFor = null;
    }
  }

  private show(pulls: readonly PullRequestLink[]): void {
    this.pulls = pulls;
    const merged: number = pulls.filter(isMerged).length;
    const waiting: number = pulls.filter(isWaiting).length;
    this.button.hidden = merged === 0 && waiting === 0;
    this.label.textContent = counterText(merged, waiting);
    setTip(this.button, { title: "This chat's pull requests", lines: tipLines(pulls, merged, waiting) });
  }
}

export function counterText(merged: number, waiting: number): string {
  if (waiting === 0) return `${merged} merged`;
  return merged === 0 ? `${waiting} open` : `${merged} merged · ${waiting} open`;
}

function tipLines(pulls: readonly PullRequestLink[], merged: number, waiting: number): string[] {
  const intoStaging: number = pulls.filter((pull: PullRequestLink) => isMerged(pull) && pull.base === 'staging').length;
  return [
    `${merged} merged${intoStaging > 0 && intoStaging < merged ? ` (${intoStaging} into staging)` : ''}`,
    `${waiting} not merged yet`,
    'Click for each one with its time',
  ];
}
