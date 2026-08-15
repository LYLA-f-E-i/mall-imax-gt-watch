import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function emptyState() {
  return {
    version: 1,
    showtimes: {},
    absentCounts: {},
    events: [],
    subscriptions: [],
    deliveries: [],
    meta: {
      hasBaseline: false,
      lastSnapshotAt: null,
      lastPollAt: null,
      lastPollOutcome: 'never',
      sourceSuspended: false,
      sourceSuspendedReason: null,
      sourceIdentity: null,
      sourceChangedAt: null,
      lastManualResumeAt: null,
      nextPollNotBefore: null,
      requestBudget: { day: null, count: 0 },
      nextIngestNotBefore: null,
      ingestBudget: { day: null, count: 0 },
      eventCooldowns: {},
    },
  };
}

function validateState(state) {
  if (!state || state.version !== 1 || typeof state.showtimes !== 'object') {
    throw new Error('State file is invalid or uses an unsupported version');
  }
  return state;
}

export class StateStore {
  #file;
  #queue = Promise.resolve();

  constructor(file) {
    this.#file = file;
  }

  async initialize() {
    await mkdir(path.dirname(this.#file), { recursive: true });
    try {
      await this.read();
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      await this.#write(emptyState());
    }
  }

  async read() {
    await this.#queue;
    const raw = await readFile(this.#file, 'utf8');
    return structuredClone(validateState(JSON.parse(raw)));
  }

  update(mutator) {
    const operation = this.#queue.then(async () => {
      const raw = await readFile(this.#file, 'utf8');
      const state = validateState(JSON.parse(raw));
      const result = await mutator(state);
      await this.#write(state);
      return result;
    });
    this.#queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async #write(state) {
    const temporary = `${this.#file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(temporary, this.#file);
  }
}
