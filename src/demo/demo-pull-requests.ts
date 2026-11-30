import type { PullRequestLink } from '../shared/pull-requests';

const DEMO_REPO: string = 'acme/console';
const HOUR_MS: number = 60 * 60 * 1000;

// Made-up pull requests for the mobile chat: two merged into staging today and yesterday, one still a draft.
export function demoChatPullRequests(sessionId: unknown, now: number = Date.now()): PullRequestLink[] {
  if (sessionId !== '9d3b6e1f-4c8a-4f2e-a7d9-1c5e8b3f6a20') return [];
  return [
    pull(214, 'feat(mobile): notification preferences screen', 'draft', now - 2 * HOUR_MS, null),
    pull(211, 'fix(api): debounce push tokens on reconnect', 'merged', now - 6 * HOUR_MS, now - 3 * HOUR_MS),
    pull(207, 'feat(console): notifications table filters', 'merged', now - 30 * HOUR_MS, now - 26 * HOUR_MS),
  ];
}

function pull(number: number, title: string, state: PullRequestLink['state'], createdAt: number, mergedAt: number | null): PullRequestLink {
  return { repo: DEMO_REPO, number, title, url: `https://github.com/${DEMO_REPO}/pull/${number}`, state, base: 'staging', createdAt, mergedAt };
}
