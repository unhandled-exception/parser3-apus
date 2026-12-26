import { INLINE_MAX_REQUESTS_PER_MINUTE } from '@parser3-apus/llm-contract';

const RATE_WINDOW_MS = 60_000;

export class InlineRateLimiter {
  private timestamps: number[] = [];

  constructor(
    private readonly maxRequests = INLINE_MAX_REQUESTS_PER_MINUTE,
    private readonly windowMs = RATE_WINDOW_MS,
  ) {}

  private prune(now: number): void {
    const threshold = now - this.windowMs;
    while (this.timestamps.length > 0 && this.timestamps[0]! <= threshold) {
      this.timestamps.shift();
    }
  }

  canRequest(now: number): boolean {
    this.prune(now);
    return this.timestamps.length < this.maxRequests;
  }

  record(now: number): void {
    this.prune(now);
    this.timestamps.push(now);
  }

  reset(): void {
    this.timestamps = [];
  }
}
