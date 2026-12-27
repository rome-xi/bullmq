import { EventEmitter } from 'node:events';
import { describe, it, expect } from 'vitest';

import sandbox from '../src/classes/sandbox';
import { ParentCommand } from '../src/enums';
import { errorToJSON } from '../src/utils';

/**
 * Build a fake child + pool that mirrors ChildPool retain/release/kill.
 * A child that is not idle refuses Start with ParentCommand.Error, which is
 * the production "cannot start a not idling child process" path.
 */
function createPool(opts: {
  onStart: (child: any, emit: (msg: any) => void) => void;
}) {
  const processFile = 'fake-process-file';
  let nextPid = 1;
  const free: any[] = [];
  const released: any[] = [];
  const killed: any[] = [];

  const makeChild = () => {
    const child: any = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.processFile = processFile;
    child.pid = nextPid++;
    child.idle = true;
    child.send = () => {
      queueMicrotask(() => {
        if (!child.idle) {
          child.emit('message', {
            cmd: ParentCommand.Error,
            err: errorToJSON(
              new Error('cannot start a not idling child process'),
            ),
          });
          return;
        }
        child.idle = false;
        opts.onStart(child, msg => child.emit('message', msg));
      });
    };
    return child;
  };

  const pool: any = {
    retain: async () => {
      const existing = free.pop();
      if (existing) {
        return existing;
      }
      return makeChild();
    },
    release: (child: any) => {
      released.push(child);
      free.push(child);
    },
    kill: async (child: any, signal?: string) => {
      killed.push({ child, signal });
      child.exitCode = 1;
      child.idle = true;
    },
    free,
    released,
    killed,
  };

  return { processFile, pool };
}

describe('Sandbox child pool after job command failure (#5448)', () => {
  it('does not reuse a still-running child after a job command fails', async () => {
    let starts = 0;
    const { processFile, pool } = createPool({
      onStart: (child, emit) => {
        starts += 1;
        if (starts === 1) {
          // First job: send a parent command, then keep running (not idle).
          emit({ cmd: ParentCommand.Progress, value: 50 });
          return;
        }
        // Later jobs: complete normally.
        emit({ cmd: ParentCommand.Completed, value: 'ok' });
        child.idle = true;
      },
    });

    const processFn = sandbox(processFile, pool);

    const failingJob: any = {
      asJSONSandbox: () => ({}),
      updateProgress: async () => {
        throw new Error('updateProgress failed');
      },
    };

    await expect(processFn(failingJob)).rejects.toThrow(
      'updateProgress failed',
    );

    const succeedingJob: any = {
      asJSONSandbox: () => ({}),
    };

    // The first child is still running. Releasing it into the free pool is the
    // bug: the next retain() hands out a busy child, which refuses Start with
    // "cannot start a not idling child process".
    await expect(processFn(succeedingJob)).resolves.toBe('ok');

    expect(pool.released).toHaveLength(1);
    expect(pool.killed).toHaveLength(1);
    expect(pool.killed[0].signal).toBe('SIGTERM');
    expect(pool.released[0]).not.toBe(pool.killed[0].child);
  });

  it('releases the child when it completes successfully', async () => {
    const { processFile, pool } = createPool({
      onStart: (child, emit) => {
        emit({ cmd: ParentCommand.Completed, value: 42 });
        child.idle = true;
      },
    });

    const processFn = sandbox(processFile, pool);
    const job: any = { asJSONSandbox: () => ({}) };

    await expect(processFn(job)).resolves.toBe(42);
    expect(pool.killed).toHaveLength(0);
    expect(pool.released).toHaveLength(1);
    expect(pool.free).toHaveLength(1);
  });

  it('releases the child when the processor reports Failed', async () => {
    const { processFile, pool } = createPool({
      onStart: (child, emit) => {
        emit({
          cmd: ParentCommand.Failed,
          value: errorToJSON(new Error('processor failed')),
        });
        child.idle = true;
      },
    });

    const processFn = sandbox(processFile, pool);
    const job: any = { asJSONSandbox: () => ({}) };

    await expect(processFn(job)).rejects.toThrow('processor failed');
    expect(pool.killed).toHaveLength(0);
    expect(pool.released).toHaveLength(1);
    expect(pool.free).toHaveLength(1);
  });
});
