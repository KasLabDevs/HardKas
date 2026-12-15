import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SyncDaemon } from '../src/daemon.js';

let checkpointDir = '';
beforeAll(() => {
    checkpointDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-sync-daemon-'));
});
afterAll(() => {
    fs.rmSync(checkpointDir, { recursive: true, force: true });
});

describe('SyncDaemon', () => {
    it('should notify indexer and resume pending jobs on new blocks', async () => {
        // Mock backend: its own blue-score read, as kaspaRpcBackendPlugin has (external finding #11: the daemon used to
        // read a raw `client` no plugin exposes)
        let requested = false;
        const mockBackend: any = {
            name: 'MockBackend',
            capabilities: { externalState: true },
            blueScore: async () => {
                requested = true;
                return 10n; // a higher blue score than the checkpoint's triggers processing
            }
        };

        const mockJobs: any = {
            resumePendingJobs: vi.fn(() => console.log('resumePendingJobs called!'))
        };

        const mockIndexer: any = {
            reload: vi.fn(() => console.log('indexer reload called!'))
        };

        const daemon = SyncDaemon.open({
            backend: mockBackend,
            jobs: mockJobs,
            indexer: mockIndexer,
            pollIntervalMs: 100,
            // REMED-CLOSE · test isolation: the checkpoint lives in a temporary directory, never the repository root's .hardkas
            checkpointPath: path.join(checkpointDir, 'test-sync-' + Date.now() + '.json')
        });

        await daemon.start();
        
        // Wait a bit for the poll loop
        await new Promise(r => setTimeout(r, 500));
        
        await daemon.stop();

        expect(requested).toBe(true);
        expect(mockJobs.resumePendingJobs).toHaveBeenCalled();
        expect(mockIndexer.reload).toHaveBeenCalled();
    });
});
