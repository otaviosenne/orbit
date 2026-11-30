// A pull request a chat's command or its output named; repo is null for a bare number, which belongs to the chat's repo.
export interface PullRequestRef {
  readonly repo: string | null;
  readonly number: number;
}

// Commands that open or merge pull requests; their text and output say which ones the chat worked on.
const PULL_REQUEST_COMMAND: RegExp = /\bgh\s+(?:pr\s+(?:create|merge)|stack\s+(?:submit|merge))\b/;
// The arguments of each merge, up to the next shell separator, e.g. "570 -R myRostr/monorepo --merge".
const MERGE_ARGUMENTS: RegExp = /\bgh\s+(?:pr|stack)\s+merge\b([^;&|\n]*)/g;
const REPO_OPTION: RegExp = /(?:^|\s)(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/;
const NUMBER_ARGUMENT: RegExp = /(?:^|\s)#?(\d+)(?=\s|$)/;
const PULL_URL: RegExp = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;
// Only the lines that report an opening or a merge count: the same command often also lists other pull requests.
// gh pr create prints the new URL on its own line.
const CREATED_LINE: RegExp = /^\s*https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\s*$/;
// "✓ Created PR #172 (https://…/pull/172) for feat/x", as gh stack submit prints it.
const STACK_PR_LINE: RegExp = /\bPR #\d+ \(https:\/\/github\.com\//;
// "✓ Merged pull request myRostr/monorepo#570 (…)", as gh pr merge prints it.
const MERGED_PULL_REQUEST: RegExp = /Merged pull request ([\w.-]+\/[\w.-]+)#(\d+)/g;
// "✓ Merged #450, #451 into staging", as gh stack merge prints it.
const STACK_MERGED: RegExp = /Merged ((?:#\d+(?:, )?)+) into/g;
const HASH_NUMBER: RegExp = /#(\d+)/g;

export function isPullRequestCommand(command: string): boolean {
  return PULL_REQUEST_COMMAND.test(command);
}

// The pull requests a merge command names itself, so a merge piped through `tail` still counts.
export function refsInCommand(command: string): PullRequestRef[] {
  const refs: PullRequestRef[] = [];
  for (const match of command.matchAll(MERGE_ARGUMENTS)) {
    const target: PullRequestRef | null = mergeTarget(match[1] ?? '');
    if (target !== null) refs.push(target);
  }
  return refs;
}

function mergeTarget(args: string): PullRequestRef | null {
  const url: PullRequestRef | undefined = urlRefs(args)[0];
  if (url !== undefined) return url;
  const number: string | undefined = NUMBER_ARGUMENT.exec(args)?.[1];
  return number === undefined ? null : { repo: REPO_OPTION.exec(args)?.[1] ?? null, number: Number(number) };
}

// The pull requests an opening or merging command reported as opened or merged.
export function refsInOutput(text: string): PullRequestRef[] {
  return text.split('\n').flatMap((line: string): PullRequestRef[] => [...openedRefs(line), ...mergedRefs(line), ...stackMergedRefs(line)]);
}

function openedRefs(line: string): PullRequestRef[] {
  return CREATED_LINE.test(line) || STACK_PR_LINE.test(line) ? urlRefs(line) : [];
}

function urlRefs(text: string): PullRequestRef[] {
  return [...text.matchAll(PULL_URL)].map((match: RegExpMatchArray): PullRequestRef => ({ repo: match[1] ?? null, number: Number(match[2]) }));
}

function mergedRefs(line: string): PullRequestRef[] {
  return [...line.matchAll(MERGED_PULL_REQUEST)].map((match: RegExpMatchArray): PullRequestRef => ({ repo: match[1] ?? null, number: Number(match[2]) }));
}

function stackMergedRefs(text: string): PullRequestRef[] {
  return [...text.matchAll(STACK_MERGED)].flatMap((match: RegExpMatchArray): PullRequestRef[] =>
    [...(match[1] ?? '').matchAll(HASH_NUMBER)].map((number: RegExpMatchArray): PullRequestRef => ({ repo: null, number: Number(number[1]) })));
}

export function refKey(ref: PullRequestRef): string {
  return `${ref.repo ?? ''}#${ref.number}`;
}
