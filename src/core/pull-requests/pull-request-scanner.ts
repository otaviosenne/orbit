import { fileSize, readCompleteLinesFrom } from '../file-reader';
import type { RangeText } from '../file-reader';
import { parseRecords } from '../jsonl';
import type { LineFilter } from '../jsonl';
import type { ContentBlock, TranscriptRecord } from '../transcript-record';
import { blockText, contentBlocks } from '../devices/tool-calls';
import type { PullRequestRef } from './pull-request-refs';
import { isPullRequestCommand, refKey, refsInCommand, refsInOutput } from './pull-request-refs';

// A command's line names gh; its result's line holds what gh printed (a URL or "Merged …").
const MARKERS: readonly string[] = ['gh pr ', 'gh stack ', '/pull/', 'Merged '];
const BASH_TOOL: string = 'Bash';
// A first read of a 150 MB transcript in one go holds Orbit's main process for seconds; chunks let IPC in between.
const CHUNK_BYTES: number = 8 * 1024 * 1024;

const mayNamePullRequests: LineFilter = (line: string): boolean => MARKERS.some((marker: string) => line.includes(marker));

interface FileScan {
  offset: number;
  // Commands that open or merge pull requests whose result has not been read yet.
  readonly waiting: Set<string>;
  readonly refs: Map<string, PullRequestRef>;
}

// The pull requests each transcript opened or merged, read from where the last call stopped: a chat's file grows to
// tens of MB, and pull requests are opened early in it as often as late.
export class PullRequestScanner {
  private readonly scans: Map<string, FileScan> = new Map();

  async refsOf(paths: readonly string[]): Promise<PullRequestRef[]> {
    const found: Map<string, PullRequestRef> = new Map();
    for (const path of paths) for (const [key, ref] of await this.scan(path)) found.set(key, ref);
    return [...found.values()];
  }

  private async scan(path: string): Promise<ReadonlyMap<string, PullRequestRef>> {
    const scan: FileScan = await this.current(path);
    try {
      let chunkBytes: number = CHUNK_BYTES;
      for (;;) {
        const range: RangeText = await readCompleteLinesFrom(path, scan.offset, chunkBytes);
        // No whole line fit: a line bigger than the chunk (a pasted image), so the next read takes more.
        if (range.consumedBytes === 0) {
          if ((await fileSize(path)) - scan.offset <= chunkBytes) break;
          chunkBytes *= 2;
          continue;
        }
        scan.offset += range.consumedBytes;
        chunkBytes = CHUNK_BYTES;
        for (const record of parseRecords(range.text, mayNamePullRequests)) collect(scan, record);
        await yieldToOthers();
      }
    } catch {
      // The file went away (an agent's transcript cleaned up): what was read stays.
    }
    return scan.refs;
  }

  // A file that shrank was rewritten, so it is read again from its start.
  private async current(path: string): Promise<FileScan> {
    const known: FileScan | undefined = this.scans.get(path);
    const size: number = await fileSize(path).catch((): number => 0);
    if (known !== undefined && size >= known.offset) return known;
    const fresh: FileScan = { offset: 0, waiting: new Set(), refs: new Map() };
    this.scans.set(path, fresh);
    return fresh;
  }
}

function collect(scan: FileScan, record: TranscriptRecord): void {
  for (const block of contentBlocks(record)) {
    if (block.type === 'tool_use') collectCommand(scan, block);
    else if (block.type === 'tool_result' && block.tool_use_id !== undefined && scan.waiting.delete(block.tool_use_id)) {
      add(scan, refsInOutput(blockText(block.content)));
    }
  }
}

function collectCommand(scan: FileScan, block: ContentBlock): void {
  const command: unknown = block.input?.['command'];
  if (block.name !== BASH_TOOL || typeof command !== 'string' || block.id === undefined || !isPullRequestCommand(command)) return;
  scan.waiting.add(block.id);
  add(scan, refsInCommand(command));
}

function add(scan: FileScan, refs: readonly PullRequestRef[]): void {
  for (const ref of refs) scan.refs.set(refKey(ref), ref);
}

function yieldToOthers(): Promise<void> {
  return new Promise((resolve): void => {
    setImmediate(resolve);
  });
}
