import { execFile } from 'node:child_process';
import type { PullRequestLink } from '../../shared/pull-requests';
import { parsePullRequests, pullRequestQuery } from './pull-request-query';

// Runs gh with these arguments and gives back what it printed.
export type GhRunner = (args: readonly string[]) => Promise<string>;

export interface QualifiedRef {
  readonly repo: string;
  readonly number: number;
}

// An open pull request is asked about again after this long; a merged or closed one never changes.
const OPEN_REFRESH_MS: number = 60_000;
// GitHub caps how much one GraphQL query may ask for; a chat that touched more is asked in several.
const NUMBERS_PER_QUERY: number = 50;
const GH_TIMEOUT_MS: number = 20_000;

interface Known {
  // Null when GitHub has no such pull request (a mistyped number in a command).
  readonly link: PullRequestLink | null;
  readonly askedAt: number;
}

// What GitHub says about each pull request, asked only for the ones not yet settled.
export class PullRequestStates {
  private readonly known: Map<string, Known> = new Map();

  constructor(private readonly gh: GhRunner = runGh, private readonly now: () => number = Date.now) {}

  async linksOf(refs: readonly QualifiedRef[]): Promise<PullRequestLink[]> {
    for (const [repo, numbers] of byRepo(refs.filter((ref: QualifiedRef) => this.needsAsking(ref)))) {
      for (let start: number = 0; start < numbers.length; start += NUMBERS_PER_QUERY) await this.ask(repo, numbers.slice(start, start + NUMBERS_PER_QUERY));
    }
    return refs.map((ref: QualifiedRef) => this.known.get(keyOf(ref))?.link ?? null).filter((link: PullRequestLink | null): link is PullRequestLink => link !== null);
  }

  private needsAsking(ref: QualifiedRef): boolean {
    const known: Known | undefined = this.known.get(keyOf(ref));
    if (known === undefined) return true;
    const isSettled: boolean = known.link !== null && (known.link.state === 'merged' || known.link.state === 'closed');
    return !isSettled && this.now() - known.askedAt >= OPEN_REFRESH_MS;
  }

  private async ask(repo: string, numbers: readonly number[]): Promise<void> {
    let links: PullRequestLink[];
    try {
      links = parsePullRequests(repo, await this.gh(['api', 'graphql', '-f', `query=${pullRequestQuery(repo, numbers)}`]));
    } catch {
      // Offline or signed out: what was known stays, and the next call asks again.
      return;
    }
    const askedAt: number = this.now();
    for (const number of numbers) this.known.set(keyOf({ repo, number }), { link: links.find((link: PullRequestLink) => link.number === number) ?? null, askedAt });
  }
}

function byRepo(refs: readonly QualifiedRef[]): Map<string, number[]> {
  const groups: Map<string, number[]> = new Map();
  for (const ref of refs) groups.set(ref.repo, [...(groups.get(ref.repo) ?? []), ref.number]);
  return groups;
}

function keyOf(ref: QualifiedRef): string {
  return `${ref.repo}#${ref.number}`;
}

// gh exits non-zero when one number of the query is unknown, yet still prints the others; that answer is kept.
function runGh(args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject): void => {
    execFile('gh', [...args], { timeout: GH_TIMEOUT_MS }, (error: Error | null, stdout: string): void => {
      if (stdout.trim().length > 0) resolve(stdout);
      else reject(error ?? new Error('gh printed nothing'));
    });
  });
}
