/** Keeps the last `max` bytes of terminal output (as a string, bounded by UTF-16 length ≈ bytes for terminal text). */
export class RingBuffer {
  private chunks: string[] = [];
  private size = 0;
  constructor(private max = 200 * 1024) {}
  push(s: string) {
    this.chunks.push(s);
    this.size += s.length;
    while (this.size > this.max && this.chunks.length > 1) this.size -= this.chunks.shift()!.length;
    if (this.size > this.max) { // a single huge chunk
      const all = this.chunks.join('').slice(-this.max);
      this.chunks = [all]; this.size = all.length;
    }
  }
  get(): string { return this.chunks.join(''); }
  clear() { this.chunks = []; this.size = 0; }
}
