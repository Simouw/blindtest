import { randomBytes } from 'node:crypto';

/**
 * In-memory import jobs for large playlists. A job is a short-lived capability:
 * the random id is returned only to the requesting client and the owner key
 * (the client IP) must match on read. No playlist data is exposed by the job
 * until it completes.
 */
export class ImportJobStore {
  constructor({ ttlMs = 10 * 60 * 1000, maxJobs = 50, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.maxJobs = maxJobs;
    this.now = now;
    this.jobs = new Map();
  }

  create(ownerKey) {
    this.cleanup();
    if (this.jobs.size >= this.maxJobs) {
      const oldest = [...this.jobs.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
      if (oldest) this.jobs.delete(oldest.id);
    }
    const job = {
      id: `impjob_${randomBytes(18).toString('base64url')}`,
      ownerKey,
      status: 'running',
      progress: { processed: 0, total: 0, sourceTotal: 0, playable: 0, unavailable: 0 },
      result: null,
      error: null,
      createdAt: this.now(),
      updatedAt: this.now()
    };
    this.jobs.set(job.id, job);
    return job;
  }

  update(job, progress) {
    if (!job || job.status !== 'running') return;
    job.progress = { ...job.progress, ...progress };
    job.updatedAt = this.now();
  }

  complete(job, result) {
    if (!job) return;
    job.status = 'done';
    job.result = result;
    job.progress = {
      ...job.progress,
      playable: result?.summary?.playable ?? job.progress.playable
    };
    job.updatedAt = this.now();
  }

  fail(job, error) {
    if (!job) return;
    job.status = 'error';
    job.error = error;
    job.updatedAt = this.now();
  }

  get(id, ownerKey = null) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.expiresAt && job.expiresAt <= this.now()) { this.jobs.delete(id); return null; }
    if (ownerKey && job.ownerKey !== ownerKey) return null;
    if (job.status !== 'running' && this.now() - job.updatedAt > this.ttlMs) {
      this.jobs.delete(id);
      return null;
    }
    return {
      id: job.id,
      status: job.status,
      progress: job.progress,
      result: job.result,
      error: job.error
    };
  }

  cleanup() {
    const now = this.now();
    for (const [id, job] of this.jobs.entries()) {
      const age = now - job.updatedAt;
      const maxAge = job.status === 'running' ? this.ttlMs * 3 : this.ttlMs;
      if (age > maxAge) this.jobs.delete(id);
    }
  }
}
