import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// "git@github.com:owner/name.git" or "https://github.com/owner/name(.git)".
const GITHUB_REMOTE: RegExp = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

export function githubRepoOf(remoteUrl: string): string | null {
  return GITHUB_REMOTE.exec(remoteUrl.trim())?.[1] ?? null;
}

// The GitHub repo a chat's bare "#570" belongs to: its folder's origin remote, asked once per folder.
export class OriginRepoResolver {
  private readonly cache: Map<string, Promise<string | null>> = new Map();

  repoOf(root: string): Promise<string | null> {
    const cached: Promise<string | null> | undefined = this.cache.get(root);
    if (cached !== undefined) return cached;
    const resolved: Promise<string | null> = originUrl(root).then((url: string | null) => (url === null ? null : githubRepoOf(url)));
    this.cache.set(root, resolved);
    return resolved;
  }
}

async function originUrl(root: string): Promise<string | null> {
  try {
    return (await run('git', ['-C', root, 'remote', 'get-url', 'origin'])).stdout;
  } catch {
    return null;
  }
}
