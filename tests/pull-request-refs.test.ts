import { mkdtemp, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPullRequestCommand, refsInCommand, refsInOutput } from '../src/core/pull-requests/pull-request-refs';
import { PullRequestScanner } from '../src/core/pull-requests/pull-request-scanner';
import { parsePullRequests, pullRequestQuery } from '../src/core/pull-requests/pull-request-query';
import { PullRequestStates } from '../src/core/pull-requests/pull-request-states';
import { sortForMenu } from '../src/core/pull-requests/chat-pull-requests';
import { githubRepoOf } from '../src/core/pull-requests/origin-repo';
import type { PullRequestLink } from '../src/shared/pull-requests';

const REPO: string = 'myRostr/monorepo';

describe('pull request references', () => {
  it('knows the commands that open or merge pull requests', () => {
    expect(isPullRequestCommand('cd x && gh pr create --base staging --title "feat"')).toBe(true);
    expect(isPullRequestCommand('timeout 600 gh stack merge 172 --merge --yes')).toBe(true);
    expect(isPullRequestCommand('gh stack submit --auto')).toBe(true);
    expect(isPullRequestCommand('gh pr view 574 --json state')).toBe(false);
  });

  it('reads the target of every merge in a command, with its repo option', () => {
    expect(refsInCommand('gh pr merge 570 -R myRostr/monorepo --merge 2>&1 | tail -2; gh pr merge 569 --repo=myRostr/monorepo --merge')).toEqual([
      { repo: REPO, number: 570 },
      { repo: REPO, number: 569 },
    ]);
    expect(refsInCommand('cd monorepo; timeout 600 gh stack merge 173 --merge --yes 2>&1 | tail -3')).toEqual([{ repo: null, number: 173 }]);
    expect(refsInCommand('gh pr merge https://github.com/otaviosenne/orbit/pull/12 --squash')).toEqual([{ repo: 'otaviosenne/orbit', number: 12 }]);
    // A loop variable or a help page names no pull request.
    expect(refsInCommand('for p in 570 569; do gh pr merge $p --merge; done')).toEqual([]);
    expect(refsInCommand('gh stack merge --help')).toEqual([]);
  });

  it('reads what gh printed when it opened or merged pull requests, and nothing else the command listed', () => {
    const created: string = 'remote:      https://github.com/myRostr/monorepo/pull/new/chore/quiet\nremote:\nhttps://github.com/myRostr/monorepo/pull/403\nShell cwd was reset';
    expect(refsInOutput(created)).toEqual([{ repo: REPO, number: 403 }]);
    const stacked: string = '✓ Created PR #450 (https://github.com/myRostr/monorepo/pull/450) for feat/broadcast-message\n✓ Created PR #451 (https://github.com/myRostr/monorepo/pull/451) for feat/b';
    expect(refsInOutput(stacked).map((ref) => ref.number)).toEqual([450, 451]);
    expect(refsInOutput('✓ Merged pull request myRostr/monorepo#570 (feat: agency profile)')).toEqual([{ repo: REPO, number: 570 }]);
    expect(refsInOutput('Merging #450, #451 into staging via merge...\n✓ Merged #450, #451 into staging (095ea73)')).toEqual([
      { repo: null, number: 450 },
      { repo: null, number: 451 },
    ]);
    expect(refsInOutput('{"url":"https://github.com/myRostr/monorepo/pull/12","state":"OPEN"}')).toEqual([]);
  });
});

describe('transcript scanning', () => {
  it('pairs each command with its result and keeps reading where it stopped', async () => {
    const path: string = join(await mkdtemp(join(tmpdir(), 'orbit-prs-')), 'chat.jsonl');
    await writeFile(path, [toolUse('a', 'gh pr create --base staging'), toolResult('a', 'https://github.com/myRostr/monorepo/pull/600'), toolUse('b', 'gh pr view 9')].join('\n') + '\n');
    const scanner: PullRequestScanner = new PullRequestScanner();
    expect(await scanner.refsOf([path])).toEqual([{ repo: REPO, number: 600 }]);
    await appendFile(path, `${toolUse('c', 'gh pr merge 600 -R myRostr/monorepo --merge | tail -1')}\n${toolResult('c', '✓ Merged pull request myRostr/monorepo#601 (x)')}\n`);
    expect((await scanner.refsOf([path])).map((ref) => ref.number)).toEqual([600, 601]);
  });
});

describe('pull request states', () => {
  it('asks GitHub once for the open ones per minute and never again for the merged ones', async () => {
    const asked: string[] = [];
    let now: number = 0;
    const answer = (query: string): string => {
      asked.push(query);
      return JSON.stringify({ data: { repository: { pr1: node(1, 'MERGED'), pr2: node(2, 'OPEN'), pr3: null } } });
    };
    const states: PullRequestStates = new PullRequestStates(async (args) => answer(args.at(-1) ?? ''), () => now);
    const refs = [1, 2, 3].map((number: number) => ({ repo: REPO, number }));
    expect((await states.linksOf(refs)).map((link) => `${link.number}:${link.state}`)).toEqual(['1:merged', '2:open']);
    now = 30_000;
    await states.linksOf(refs);
    expect(asked).toHaveLength(1);
    now = 61_000;
    await states.linksOf(refs);
    expect(asked[1]).not.toContain('pullRequest(number: 1)');
    expect(asked[1]).toContain('pullRequest(number: 2)');
  });

  it('builds one aliased query per repo and reads drafts apart from open ones', () => {
    expect(pullRequestQuery(REPO, [5, 6])).toContain('repository(owner: "myRostr", name: "monorepo") { pr5: pullRequest(number: 5)');
    const links: PullRequestLink[] = parsePullRequests(REPO, JSON.stringify({ data: { repository: { pr7: { ...node(7, 'OPEN'), isDraft: true } } } }));
    expect(links[0]).toMatchObject({ number: 7, state: 'draft', base: 'staging', mergedAt: null });
  });

  it('lists the waiting ones first, then the latest merges', () => {
    const pulls: PullRequestLink[] = parsePullRequests(REPO, JSON.stringify({ data: { repository: {
      pr1: { ...node(1, 'MERGED'), mergedAt: '2026-11-20T10:00:00Z' },
      pr2: { ...node(2, 'MERGED'), mergedAt: '2026-11-25T10:00:00Z' },
      pr3: node(3, 'OPEN'),
      pr4: node(4, 'CLOSED'),
    } } }));
    expect(sortForMenu(pulls).map((pull) => pull.number)).toEqual([3, 2, 1, 4]);
  });

  it('reads the GitHub repo of an origin remote', () => {
    expect(githubRepoOf('git@github.com:myRostr/monorepo.git\n')).toBe(REPO);
    expect(githubRepoOf('https://github.com/otaviosenne/orbit')).toBe('otaviosenne/orbit');
    expect(githubRepoOf('https://gitlab.com/a/b.git')).toBeNull();
  });
});

function toolUse(id: string, command: string): string {
  return JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
}

function toolResult(id: string, text: string): string {
  return JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
}

function node(number: number, state: 'OPEN' | 'MERGED' | 'CLOSED'): Record<string, unknown> {
  return { number, title: `PR ${number}`, url: `https://github.com/${REPO}/pull/${number}`, state, isDraft: false, baseRefName: 'staging', createdAt: `2026-11-0${number}T10:00:00Z`, mergedAt: state === 'MERGED' ? '2026-11-10T10:00:00Z' : null };
}

describe('merge counter text', () => {
  it('says how many merged and how many still wait', async () => {
    const { counterText } = await import('../src/renderer/sheet/pull-request-counter');
    expect(counterText(3, 0)).toBe('3 merged');
    expect(counterText(0, 2)).toBe('2 open');
    expect(counterText(3, 1)).toBe('3 merged · 1 open');
  });

  it('gives each row where it went and when', async () => {
    const { detailLine } = await import('../src/renderer/sheet/pull-request-menu');
    const now: number = Date.parse('2026-11-30T15:00:00');
    const [merged, open] = parsePullRequests(REPO, JSON.stringify({ data: { repository: {
      pr1: { ...node(1, 'MERGED'), mergedAt: new Date('2026-11-30T14:32:00').toISOString() },
      pr2: { ...node(2, 'OPEN'), isDraft: true },
    } } }));
    expect(detailLine(merged as PullRequestLink, now)).toBe('Merged into staging · today 14:32');
    expect(detailLine(open as PullRequestLink, now)).toMatch(/^Draft into staging · opened /);
  });
});
