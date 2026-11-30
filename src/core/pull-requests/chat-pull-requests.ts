import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { PullRequestLink } from '../../shared/pull-requests';
import { isMerged, isWaiting } from '../../shared/pull-requests';
import { decodeProjectDir } from '../project-path-decoder';
import { subagentDirectory } from '../subagent-reader';
import { OriginRepoResolver } from './origin-repo';
import type { PullRequestRef } from './pull-request-refs';
import { PullRequestScanner } from './pull-request-scanner';
import type { QualifiedRef } from './pull-request-states';
import { PullRequestStates } from './pull-request-states';

const TRANSCRIPT_SUFFIX: string = '.jsonl';

export type TranscriptLocate = (sessionId: string) => Promise<string | null>;

// The pull requests a chat opened or merged (its agents included), as GitHub sees them now, for the panel's counter.
export class ChatPullRequests {
  private readonly scanner: PullRequestScanner = new PullRequestScanner();
  private readonly origins: OriginRepoResolver = new OriginRepoResolver();

  constructor(private readonly locate: TranscriptLocate, private readonly states: PullRequestStates = new PullRequestStates()) {}

  async of(sessionId: string): Promise<PullRequestLink[]> {
    const transcript: string | null = await this.locate(sessionId);
    if (transcript === null) return [];
    const refs: PullRequestRef[] = await this.scanner.refsOf([transcript, ...(await agentTranscripts(transcript))]);
    const fallback: string | null = refs.some((ref: PullRequestRef) => ref.repo === null) ? await this.chatRepo(transcript, refs) : null;
    return sortForMenu(await this.states.linksOf(qualify(refs, fallback)));
  }

  // A bare "#570" is the chat's own repo: its folder's GitHub remote, or else the repo its other pull requests name.
  private async chatRepo(transcript: string, refs: readonly PullRequestRef[]): Promise<string | null> {
    const folder: string | null = await decodeProjectDir(basename(dirname(transcript)));
    return (folder === null ? null : await this.origins.repoOf(folder)) ?? mostNamedRepo(refs);
  }
}

async function agentTranscripts(transcript: string): Promise<string[]> {
  const directory: string = subagentDirectory(transcript);
  try {
    return (await readdir(directory)).filter((name: string) => name.endsWith(TRANSCRIPT_SUFFIX)).map((name: string) => join(directory, name));
  } catch {
    return [];
  }
}

function mostNamedRepo(refs: readonly PullRequestRef[]): string | null {
  const counts: Map<string, number> = new Map();
  for (const ref of refs) if (ref.repo !== null) counts.set(ref.repo, (counts.get(ref.repo) ?? 0) + 1);
  return [...counts.entries()].sort((a: [string, number], b: [string, number]) => b[1] - a[1])[0]?.[0] ?? null;
}

function qualify(refs: readonly PullRequestRef[], fallback: string | null): QualifiedRef[] {
  const unique: Map<string, QualifiedRef> = new Map();
  for (const ref of refs) {
    const repo: string | null = ref.repo ?? fallback;
    if (repo !== null) unique.set(`${repo}#${ref.number}`, { repo, number: ref.number });
  }
  return [...unique.values()];
}

// Still waiting first (newest opened on top), then the merges (latest on top), then the ones closed unmerged.
export function sortForMenu(pulls: readonly PullRequestLink[]): PullRequestLink[] {
  const newestFirst = (time: (pull: PullRequestLink) => number) => (a: PullRequestLink, b: PullRequestLink): number => time(b) - time(a);
  return [
    ...pulls.filter(isWaiting).sort(newestFirst((pull: PullRequestLink) => pull.createdAt)),
    ...pulls.filter(isMerged).sort(newestFirst((pull: PullRequestLink) => pull.mergedAt ?? 0)),
    ...pulls.filter((pull: PullRequestLink) => pull.state === 'closed').sort(newestFirst((pull: PullRequestLink) => pull.createdAt)),
  ];
}
