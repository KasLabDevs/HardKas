import fs from "node:fs";
import path from "node:path";
import type { EscrowRecord } from "../routes/escrow.js";

function bigIntReplacer(_key: string, value: any): any {
  return typeof value === "bigint" ? value.toString() : value;
}

export class AtomicJournalEscrowStore extends Map<string, EscrowRecord> {
  readonly storePath: string;
  readonly lockPath: string;
  private lastMtime = 0;

  constructor(customPath?: string) {
    super();
    const rootDir = process.env.HARDKAS_ROOT || process.cwd();
    this.storePath = customPath || process.env.HARDKAS_ESCROW_STORE_PATH || path.join(rootDir, ".hardkas", "escrow-store.json");
    this.lockPath = this.storePath + ".lock";
    this.loadFromDisk();
  }

  private acquireLock(): void {
    const maxRetries = 200;
    const retryDelayMs = 15;
    for (let i = 0; i < maxRetries; i++) {
      try {
        const dir = path.dirname(this.lockPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const fd = fs.openSync(this.lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR);
        fs.writeSync(fd, `${process.pid}\n${Date.now()}\n`);
        fs.closeSync(fd);
        return;
      } catch (err: any) {
        if (err.code === "EEXIST") {
          // MB-14: fail closed on contention — never delete another holder's lock or proceed unlocked
          const start = Date.now();
          while (Date.now() - start < retryDelayMs) {}
          continue;
        }
        throw new Error(`ATOMIC_JOURNAL_LOCK_ERROR: Failed to acquire escrow journal lock at ${this.lockPath}: ${err?.message ?? String(err)}`);
      }
    }
    throw new Error(`ATOMIC_JOURNAL_LOCK_TIMEOUT: Timed out waiting for escrow journal lock at ${this.lockPath}. Refusing to write without holding the lock.`);
  }

  private releaseLock(): void {
    try {
      if (fs.existsSync(this.lockPath)) {
        fs.unlinkSync(this.lockPath);
      }
    } catch {}
  }

  loadFromDisk(): void {
    if (!fs.existsSync(this.storePath)) return;
    let raw: string;
    try {
      const stats = fs.statSync(this.storePath);
      this.lastMtime = stats.mtimeMs;
      raw = fs.readFileSync(this.storePath, "utf8");
    } catch (err: any) {
      throw new Error(`ATOMIC_JOURNAL_READ_ERROR: Cannot read escrow journal at ${this.storePath}: ${err?.message ?? String(err)}`);
    }
    if (!raw || raw.trim() === "") return;
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch (err: any) {
      // MB-14: never silently treat corrupt JSON as empty and overwrite it on next write
      throw new Error(`ATOMIC_JOURNAL_CORRUPT: Escrow journal at ${this.storePath} contains invalid JSON (${err?.message ?? String(err)}). Refusing to discard records.`);
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && item.id) {
          super.set(item.id, item);
        }
      }
    } else if (parsed && typeof parsed === "object") {
      for (const [id, item] of Object.entries(parsed)) {
        if (item && (item as any).id) {
          super.set(id, item as EscrowRecord);
        }
      }
    }
  }

  private checkReload(): void {
    if (!fs.existsSync(this.storePath)) return;
    const stats = fs.statSync(this.storePath);
    if (stats.mtimeMs > this.lastMtime) {
      this.loadFromDisk();
    }
  }

  private writeToDiskWithoutLock(): void {
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tempPath = `${this.storePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    const records = Array.from(this.values());
    const data = JSON.stringify(records, bigIntReplacer, 2);

    const fd = fs.openSync(tempPath, "w");
    try {
      fs.writeSync(fd, data, 0, "utf8");
      try {
        fs.fdatasyncSync(fd);
      } catch {
        fs.fsyncSync(fd);
      }
    } finally {
      fs.closeSync(fd);
    }

    fs.renameSync(tempPath, this.storePath);
    try {
      this.lastMtime = fs.statSync(this.storePath).mtimeMs;
    } catch {}
  }

  override get(key: string): EscrowRecord | undefined {
    this.checkReload();
    return super.get(key);
  }

  override has(key: string): boolean {
    this.checkReload();
    return super.has(key);
  }

  override set(key: string, value: EscrowRecord): this {
    this.acquireLock();
    try {
      this.loadFromDisk();
      super.set(key, value);
      this.writeToDiskWithoutLock();
    } finally {
      this.releaseLock();
    }
    return this;
  }

  override delete(key: string): boolean {
    this.acquireLock();
    let res = false;
    try {
      this.loadFromDisk();
      res = super.delete(key);
      this.writeToDiskWithoutLock();
    } finally {
      this.releaseLock();
    }
    return res;
  }

  override clear(): void {
    this.acquireLock();
    try {
      super.clear();
      this.writeToDiskWithoutLock();
    } finally {
      this.releaseLock();
    }
  }

  /** Write-ahead recording before network transmission */
  commitIntent(id: string, update: Partial<EscrowRecord>): void {
    const existing = this.get(id);
    if (!existing) return;
    const merged = { ...existing, ...update };
    this.set(id, merged);
  }
}
