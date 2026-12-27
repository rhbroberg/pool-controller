// The pool chlorinator as a Matter dimmable plug: off is 0%, and the level is its output in 5% steps.

export type ChlorinatorState = {
    setpoint: number | null;
};

export type ChlorinatorClient = {
    getChlorinator(): Promise<ChlorinatorState | null>;
    setChlorinator(percent: number): Promise<ChlorinatorState>;
};

export type ChlorinatorMatterState = {
    on: boolean;
    level: number;
};

export const CHLORINATOR_ENDPOINT = { id: 'device-chlorinator', label: 'Pool Chlorinator' };

export function percentToMatter(percent: number | null, previous = 127): ChlorinatorMatterState {
    if (percent === null || percent <= 0) {
        return { on: false, level: previous };
    }
    return { on: true, level: Math.max(1, Math.min(254, Math.round(percent * 254 / 100))) };
}

export function matterToPercent(level: number): number {
    const percent = Math.round((level / 254) * 100 / 5) * 5;
    return Math.max(5, Math.min(100, percent));
}

/**
 * Collects Matter changes and sends only the final value, because each write takes the
 * pool controller through its Settings menu.
 */
export class ChlorinatorSync {
    private current: number | null = null;
    private lastNonzero: number | null = null;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private desired: number | undefined;
    private writing = false;
    private chain: Promise<void> = Promise.resolve();
    private closed = false;
    supported = false;
    onSettled?: () => void;

    constructor(private readonly client: ChlorinatorClient, private readonly delayMs = 1000) {}

    get value(): number | null {
        return this.desired ?? this.current;
    }

    get pending(): boolean {
        return this.desired !== undefined || this.writing;
    }

    apply(state: ChlorinatorState | null) {
        if (!state) {
            return;
        }
        this.supported = true;
        this.current = state.setpoint;
        if (typeof state.setpoint === 'number' && state.setpoint > 0) {
            this.lastNonzero = state.setpoint;
        }
    }

    async refresh() {
        try {
            this.apply(await this.client.getChlorinator());
        } catch (error) {
            console.warn(`could not read the chlorinator: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** the value to restore when Matter turns the chlorinator on */
    restoreValue(): number | undefined {
        return this.lastNonzero ?? undefined;
    }

    request(percent: number) {
        if (this.closed) {
            return;
        }
        if (!Number.isInteger(percent) || percent < 0 || percent > 100 || percent % 5 !== 0) {
            throw new Error('the chlorinator setpoint must be from 0 to 100% in 5% increments');
        }
        this.desired = percent;
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.flush();
        }, this.delayMs);
    }

    flush(): Promise<void> {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        const run = async () => {
            const percent = this.desired;
            if (percent === undefined) {
                return;
            }
            this.writing = true;
            try {
                if (percent !== this.current) {
                    this.apply(await this.client.setChlorinator(percent));
                }
            } catch (error) {
                console.error(`Matter ${CHLORINATOR_ENDPOINT.id} → pool failed: ${error instanceof Error ? error.message : String(error)}`);
                await this.refresh();
            } finally {
                this.writing = false;
                // a newer request may have arrived while this one was being written
                if (this.desired === percent && !this.timer) {
                    this.desired = undefined;
                }
                if (!this.pending) {
                    this.onSettled?.();
                }
            }
        };
        this.chain = this.chain.then(run, run);
        return this.chain;
    }

    async close() {
        if (this.timer) {
            await this.flush();
        } else {
            await this.chain;
        }
        this.closed = true;
    }
}
