// Leases with injected clock: create / renew / release / expire / reaper.
// One active lease per resource; only the holder may renew or release.
import { randomBytes } from 'node:crypto';

export function createLeaseManager({ now = () => Date.now() } = {}) {
  const leases = new Map(); // id -> lease
  const active = (lease, at = now()) => lease && at < lease.expires_at;
  const copy = (lease) => (lease ? { ...lease } : null);

  function create({ id, holder, resource, ttlMs } = {}) {
    if (!holder || !resource) throw new TypeError('holder and resource required');
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new TypeError('ttlMs must be > 0');
    const at = now();
    for (const lease of leases.values()) {
      if (lease.resource === resource && active(lease, at)) {
        return { ok: false, reason: 'held', held_by: lease.holder, expires_at: lease.expires_at };
      }
    }
    const lease = {
      id: id ?? randomBytes(16).toString('hex'),
      holder, resource, created_at: at, renewed_at: at, expires_at: at + ttlMs,
    };
    if (leases.has(lease.id) && active(leases.get(lease.id), at)) {
      return { ok: false, reason: 'id_in_use' };
    }
    leases.set(lease.id, lease);
    return { ok: true, lease: copy(lease) };
  }

  function renew({ id, holder, ttlMs } = {}) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new TypeError('ttlMs must be > 0');
    const lease = leases.get(id);
    if (!lease) return { ok: false, reason: 'not_found' };
    if (!active(lease)) return { ok: false, reason: 'expired' };
    if (lease.holder !== holder) return { ok: false, reason: 'not_holder' };
    lease.renewed_at = now();
    lease.expires_at = lease.renewed_at + ttlMs;
    return { ok: true, lease: copy(lease) };
  }

  function release({ id, holder } = {}) {
    const lease = leases.get(id);
    if (!lease) return { ok: false, reason: 'not_found' };
    if (lease.holder !== holder) return { ok: false, reason: 'not_holder' };
    leases.delete(id);
    return { ok: true, released: copy(lease) };
  }

  // Reaper: remove every expired lease, return what was removed.
  function reap() {
    const at = now();
    const removed = [];
    for (const [id, lease] of leases) {
      if (!active(lease, at)) { leases.delete(id); removed.push(copy(lease)); }
    }
    return removed;
  }

  return {
    create, renew, release, reap, reapExpired: reap,
    get: (id) => copy(leases.get(id)),
    isActive: (id) => active(leases.get(id)),
    list: () => [...leases.values()].map(copy),
  };
}
