import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isChildProcessRunning } from '../server/worker/ffmpegProcessor.ts';

describe('FFmpeg child-process termination', () => {
  it('keeps escalating when a signal was sent but the child has not exited', () => {
    assert.equal(isChildProcessRunning({ exitCode: null, signalCode: null, killed: true }), true);
  });

  it('stops escalation after the child exits', () => {
    assert.equal(isChildProcessRunning({ exitCode: 0, signalCode: null, killed: true }), false);
    assert.equal(isChildProcessRunning({ exitCode: null, signalCode: 'SIGTERM', killed: true }), false);
  });
});
