export type AuditEventType =
  | 'wallet.opened'
  | 'wallet.deposited'
  | 'wallet.withdrawn'
  | 'ledger.credited'
  | 'ledger.debited'
  | 'record.created'
  | 'payout.requested'
  | 'payout.approved'
  | 'payout.processing'
  | 'payout.paid'
  | 'payout.failed'
  | 'payout.retried'
  | 'payout.cancelled';

export interface AuditEvent {
  /** Position in the log, starting at 1, with no gaps. */
  readonly sequence: number;
  readonly type: AuditEventType;
  /** The wallet id, ledger account, payout id or record id the event is about. */
  readonly subject: string;
  /** Time from the clock of the store that recorded the event. */
  readonly at: Date;
  /** Amount in minor units, on events that move or describe money. */
  readonly amount?: number;
}

export type AuditEventInput = Omit<AuditEvent, 'sequence'>;

export interface AuditLog {
  /** Appends an event and assigns it the next sequence number. */
  record(input: AuditEventInput): AuditEvent;
  /** Every event recorded so far, oldest first, or only those about `subject`. Returns a new array. */
  events(subject?: string): AuditEvent[];
}

export function createAuditLog(): AuditLog {
  const recorded: AuditEvent[] = [];

  return {
    record(input) {
      const event: AuditEvent = Object.freeze({
        sequence: recorded.length + 1,
        type: input.type,
        subject: input.subject,
        at: input.at,
        ...(input.amount === undefined ? {} : { amount: input.amount }),
      });
      recorded.push(event);
      return event;
    },

    events(subject) {
      return subject === undefined
        ? [...recorded]
        : recorded.filter((event) => event.subject === subject);
    },
  };
}
