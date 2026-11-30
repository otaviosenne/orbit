// Where a pull request a chat opened or merged stands on GitHub now.
export type PullRequestState = 'open' | 'draft' | 'merged' | 'closed';

export interface PullRequestLink {
  // "owner/name" on GitHub.
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: PullRequestState;
  // The branch it merges into (staging, main), which says where a merge landed.
  readonly base: string;
  readonly createdAt: number;
  readonly mergedAt: number | null;
}

export function isMerged(pull: PullRequestLink): boolean {
  return pull.state === 'merged';
}

// Open or draft: still waiting for its merge.
export function isWaiting(pull: PullRequestLink): boolean {
  return pull.state === 'open' || pull.state === 'draft';
}
