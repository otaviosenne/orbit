import type { PullRequestLink, PullRequestState } from '../../shared/pull-requests';

// One GraphQL request for several pull requests of one repo, each under its own alias.
export function pullRequestQuery(repo: string, numbers: readonly number[]): string {
  const [owner, name] = repo.split('/');
  const fields: string = 'number title url state isDraft baseRefName createdAt mergedAt';
  const pulls: string = numbers.map((number: number) => `${aliasOf(number)}: pullRequest(number: ${number}) { ${fields} }`).join(' ');
  return `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${pulls} } }`;
}

function aliasOf(number: number): string {
  return `pr${number}`;
}

interface PullRequestNode {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
  readonly isDraft: boolean;
  readonly baseRefName: string;
  readonly createdAt: string;
  readonly mergedAt: string | null;
}

interface QueryAnswer {
  readonly data?: { readonly repository?: Readonly<Record<string, PullRequestNode | null>> | null };
}

// The pull requests GitHub found; a number it does not know (a typo in a command) is simply left out.
export function parsePullRequests(repo: string, json: string): PullRequestLink[] {
  const answer: QueryAnswer = JSON.parse(json) as QueryAnswer;
  const nodes: (PullRequestNode | null)[] = Object.values(answer.data?.repository ?? {});
  return nodes.filter((node: PullRequestNode | null): node is PullRequestNode => node !== null).map((node: PullRequestNode) => toLink(repo, node));
}

function toLink(repo: string, node: PullRequestNode): PullRequestLink {
  return {
    repo,
    number: node.number,
    title: node.title,
    url: node.url,
    state: stateOf(node),
    base: node.baseRefName,
    createdAt: Date.parse(node.createdAt),
    mergedAt: node.mergedAt === null ? null : Date.parse(node.mergedAt),
  };
}

function stateOf(node: PullRequestNode): PullRequestState {
  if (node.state === 'MERGED') return 'merged';
  if (node.state === 'CLOSED') return 'closed';
  return node.isDraft ? 'draft' : 'open';
}
