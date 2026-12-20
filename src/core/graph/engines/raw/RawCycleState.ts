export class RawCycleState {
    public readonly cycleIdx: number;
    public readonly length: number;
    public readonly state: Uint32Array;
    private lastTick: number = 0;
    private tickMod: number = 0;

    public constructor(cycleIdx: number, length: number) {
        this.cycleIdx = cycleIdx;
        this.length = length;
        this.state = new Uint32Array(Math.ceil(length / 32));
    }

    public clear() {
        this.state.fill(0);
        this.lastTick = 0;
        this.tickMod = 0;
    }

    private posFast(tick: number, offset: number): number {
        const len = this.length;
        if (tick !== this.lastTick) {
            if (tick === this.lastTick + 1) {
                let m = this.tickMod + 1;
                if (m === len) m = 0;
                this.tickMod = m;
            } else {
                this.tickMod = tick % len;
            }
            this.lastTick = tick;
        }
        let pos = this.tickMod + offset;
        if (pos >= len) pos -= len;
        return pos;
    }

    public getBit(tick: number, offset: number): boolean {
        const pos = this.posFast(tick, offset);
        return (this.state[pos >> 5] & (1 << (pos & 31))) !== 0;
    }

    public writeBit(tick: number, offset: number) {
        const pos = this.posFast(tick, offset);
        this.state[pos >> 5] |= 1 << (pos & 31);
    }

    public clearBit(tick: number, offset: number) {
        const pos = this.posFast(tick, offset);
        this.state[pos >> 5] &= ~(1 << (pos & 31));
    }

    public xorBit(tick: number, offset: number) {
        const pos = this.posFast(tick, offset);
        this.state[pos >> 5] ^= 1 << (pos & 31);
    }
}
