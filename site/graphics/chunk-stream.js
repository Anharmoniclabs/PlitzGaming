// Each generated chunk owns one immutable mesh. Normal updates prefetch one CPU
// mesh after drawing. Teleports synchronously fill the visible ring before drawing.
export class ChunkStream {
  constructor({count, size, capacity, load, release}) {
    if (!Number.isInteger(count) || count < 1 || !Number.isFinite(size) || size <= 0 ||
        !Number.isInteger(capacity) || capacity < 1 || typeof load !== 'function' || typeof release !== 'function') {
      throw new RangeError('Invalid chunk stream configuration.');
    }
    this.count = count;
    this.size = size;
    this.capacity = Math.min(count, capacity);
    this.load = load;
    this.release = release;
    this.meshes = new Map();
    this.visible = [];
    this.pending = [];
    this.prefetches = 0;
    this.evictions = 0;
    this.visibleMisses = 0;
    this.bytes = 0;
    this.closed = false;
  }
  acquire(id) {
    if (!this.meshes.has(id)) {
      const mesh = this.load(id);
      this.meshes.set(id, mesh);
      this.bytes += mesh.byteLength;
    }
    return this.meshes.get(id);
  }
  evict(id) {
    const mesh = this.meshes.get(id);
    this.release(mesh);
    this.meshes.delete(id);
    this.bytes -= mesh.byteLength;
    this.evictions++;
  }
  update(distance, speed, ahead) {
    if (this.closed) throw Error('Chunk stream is closed.');
    if (!Number.isFinite(distance) || !Number.isFinite(speed) || !Number.isInteger(ahead) ||
        ahead < 0 || Math.min(this.count, ahead + 2) > this.capacity) throw new RangeError('Invalid chunk window.');
    const center = Math.floor(distance / this.size);
    // Keep one extra chunk at rest, up to three at speed (roughly 1.8 seconds of travel).
    const lookahead = 1 + Math.min(2, Math.ceil(Math.max(0, speed) * 1.8 / this.size));
    const coreSize = Math.min(this.count, ahead + 2);
    const windowSize = Math.min(this.capacity, coreSize + lookahead);
    const desired = Array.from({length:windowSize}, (_,i) => ((center - 1 + i) % this.count + this.count) % this.count);
    // Evict before allocating so the bound holds through jumps as well as steady travel.
    for (const id of this.meshes.keys()) if (!desired.includes(id)) this.evict(id);
    this.visible = desired.slice(0, coreSize);
    this.pending = desired.slice(coreSize).filter(id => !this.meshes.has(id));
    return this.visible.map(id => {
      if (!this.meshes.has(id)) this.visibleMisses++;
      return this.acquire(id);
    });
  }
  prefetchNext() {
    if (this.closed || !this.pending.length) return;
    this.acquire(this.pending[0]);
    this.pending.shift();
    this.prefetches++;
  }
  get stats() {
    return {visible:[...this.visible],resident:[...this.meshes.keys()],maxResident:this.capacity,
      bytes:this.bytes,queued:this.pending.length,prefetches:this.prefetches,visibleMisses:this.visibleMisses,evictions:this.evictions};
  }
  dispose() {
    if (this.closed) return;
    for (const id of this.meshes.keys()) this.evict(id);
    this.visible = []; this.pending = []; this.closed = true;
  }
}
