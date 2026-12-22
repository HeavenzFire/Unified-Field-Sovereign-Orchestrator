// Simulated cloud relay link on top of Outbox.
// Link up: send() delivers immediately. Link down: send() queues in the
// outbox. reconnect() brings the link up and flushes in order, returning
// a sync report. Delivery defaults to collecting into `inbox` (the peer);
// pass onDeliver(item) to simulate a real peer / failures.
import { Outbox } from "./outbox.mjs";

export class Relay {
  #online;
  #onDeliver;

  constructor({ outbox = new Outbox(), online = true, onDeliver = null } = {}) {
    this.outbox = outbox;
    this.inbox = []; // items delivered to the simulated peer, in order
    this.#online = Boolean(online);
    this.#onDeliver = onDeliver ?? ((item) => { this.inbox.push(item); });
  }

  get online() { return this.#online; }
  get queued() { return this.outbox.size; }

  setOnline(up) { this.#online = Boolean(up); return this.#online; }
  toggle() { return this.setOnline(!this.#online); }
  disconnect() { return this.setOnline(false); }

  // -> { status: "delivered" | "queued" | "duplicate" | "conflict", id, ... }
  async send(item) {
    const check = this.outbox.check(item); // validates id, classifies
    if (check.status === "duplicate") return { status: "duplicate", id: check.id };
    if (check.status === "conflict") {
      this.outbox.enqueue(item); // records the conflict, does not queue
      return { status: "conflict", id: check.id };
    }
    if (!this.#online) return this.outbox.enqueue(item); // { status:"queued", position }
    try {
      await this.#onDeliver({ id: check.id, kind: check.kind, payload: check.payload });
    } catch {
      // Link claimed up but delivery failed: queue it rather than lose it.
      return { ...this.outbox.enqueue(item), queuedAfterError: true };
    }
    this.outbox.markApplied(item);
    return { status: "delivered", id: check.id };
  }

  // Bring the link up and flush the outbox in order.
  // -> { online, delivered, skipped, conflicts, remaining, error }
  async reconnect() {
    this.setOnline(true);
    const report = await this.outbox.flush(this.#onDeliver);
    return { online: this.#online, ...report };
  }

  // Flush without changing link state; no-op report while down.
  async sync() {
    if (!this.#online) {
      return { online: false, delivered: 0, skipped: 0, conflicts: 0, remaining: this.queued, error: null };
    }
    return this.reconnect();
  }
}
